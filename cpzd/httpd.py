"""Servidor HTTP/1.1 + WebSocket mínimo, só com a biblioteca padrão do Python.

Chega para o BlackLight: ficheiros estáticos (com gzip, ETag e keep-alive),
pedidos JSON, uploads em stream (PUT), downloads em stream e WebSocket (RFC 6455).
"""
from __future__ import annotations

import asyncio
import base64
import email.utils
import gzip
import hashlib
import logging
import mimetypes

import struct
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

log = logging.getLogger("cpzd.http")
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_HEADER = 16 * 1024
REASONS = {200: "OK", 204: "No Content", 206: "Partial Content", 304: "Not Modified", 400: "Bad Request",
           401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed",
           413: "Payload Too Large", 500: "Internal Server Error", 501: "Not Implemented", 503: "Service Unavailable"}
COMPRESSIBLE = (".js", ".css", ".html", ".json", ".svg", ".webmanifest", ".txt")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("text/javascript", ".js")


class Request:
    def __init__(self, method, target, version, headers, reader, writer):
        self.method = method
        parts = urlsplit(target)
        self.path = unquote(parts.path)
        self.query = {k: v[0] for k, v in parse_qs(parts.query, keep_blank_values=True).items()}
        self.version = version
        self.headers = headers
        self.reader = reader
        self.writer = writer
        self.length = int(headers.get("content-length", "0") or 0)

    def header(self, name, default=""):
        return self.headers.get(name.lower(), default)


class Response:
    def __init__(self, status=200, body=b"", ctype="text/plain; charset=utf-8", headers=None, compress=False):
        self.status = status
        self.body = body.encode() if isinstance(body, str) else body
        self.headers = {"Content-Type": ctype, **(headers or {})}
        self.compress = compress


def json_response(obj, status=200, headers=None):
    import json
    return Response(status, json.dumps(obj, ensure_ascii=False), "application/json; charset=utf-8", headers)


class FileResponse:
    """Resposta que envia um ficheiro em stream (para downloads grandes)."""

    def __init__(self, path: Path, headers=None):
        self.path = path
        self.headers = headers or {}


class Handled:
    """O handler tratou da ligação (ex.: WebSocket); não enviar resposta."""


# ───────────────────────── WebSocket ─────────────────────────

class WebSocket:
    SEND_TIMEOUT = 8.0     # segundos até desistir de um cliente que não recebe

    def __init__(self, reader, writer):
        self.reader = reader
        self.writer = writer
        self.closed = False
        self._lock = asyncio.Lock()

    async def _send(self, opcode: int, payload: bytes):
        if self.closed:
            return
        n = len(payload)
        if n < 126:
            head = struct.pack("!BB", 0x80 | opcode, n)
        elif n < 65536:
            head = struct.pack("!BBH", 0x80 | opcode, 126, n)
        else:
            head = struct.pack("!BBQ", 0x80 | opcode, 127, n)
        try:
            # Nunca esperar para sempre por um cliente parado (telemóvel em repouso, Wi-Fi fraco):
            # se o envio demorar, a ligação é cortada e o resto do BlackLight segue sem ficar preso.
            async with self._lock:
                self.writer.write(head + payload)
                await asyncio.wait_for(self.writer.drain(), self.SEND_TIMEOUT)
        except (ConnectionError, RuntimeError):
            self.closed = True
        except asyncio.TimeoutError:
            self.closed = True
            try:
                self.writer.transport.abort()
            except Exception:
                pass

    async def send_str(self, s: str):
        await self._send(0x1, s.encode())

    async def send_bytes(self, b: bytes):
        await self._send(0x2, b)

    async def ping(self):
        await self._send(0x9, b"")

    async def close(self):
        if not self.closed:
            await self._send(0x8, struct.pack("!H", 1000))
            self.closed = True
            try:
                self.writer.close()
            except Exception:
                pass

    async def receive(self):
        """Devolve (opcode, payload) de uma mensagem completa, ou None se fechou."""
        buf = b""
        first_op = None
        while True:
            try:
                h = await self.reader.readexactly(2)
            except (asyncio.IncompleteReadError, ConnectionError):
                self.closed = True
                return None
            fin, op = h[0] & 0x80, h[0] & 0x0F
            masked, n = h[1] & 0x80, h[1] & 0x7F
            if n == 126:
                n = struct.unpack("!H", await self.reader.readexactly(2))[0]
            elif n == 127:
                n = struct.unpack("!Q", await self.reader.readexactly(8))[0]
            if n > 8 * 1024 * 1024:
                await self.close()
                return None
            mask = await self.reader.readexactly(4) if masked else b""
            data = await self.reader.readexactly(n) if n else b""
            if masked:
                data = bytes(b ^ mask[i % 4] for i, b in enumerate(data)) if n < 64 else _unmask(data, mask)
            if op == 0x8:
                await self.close()
                return None
            if op == 0x9:
                await self._send(0xA, data)
                continue
            if op == 0xA:
                continue
            if op != 0:
                first_op = op
            buf += data
            if fin:
                return first_op, buf


def _unmask(data: bytes, mask: bytes) -> bytes:
    n = len(data)
    m = int.from_bytes((mask * (n // 4 + 1))[:n], "big")
    return (int.from_bytes(data, "big") ^ m).to_bytes(n, "big")


def websocket_accept(req: Request) -> bytes | None:
    key = req.header("sec-websocket-key")
    if req.header("upgrade").lower() != "websocket" or not key:
        return None
    acc = base64.b64encode(hashlib.sha1((key + WS_GUID).encode()).digest()).decode()
    return ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {acc}\r\n\r\n").encode()


# ───────────────────────── estáticos ─────────────────────────

class StaticFiles:
    def __init__(self, root: Path, no_cache=("index.html", "sw.js", "manifest.webmanifest")):
        self.root = root.resolve()
        self.no_cache = no_cache
        self._gz: dict[str, tuple[str, bytes]] = {}

    def response(self, req: Request, rel: str):
        p = (self.root / rel.lstrip("/")).resolve()
        if self.root not in p.parents and p != self.root:
            return None
        if p.is_dir():
            p = p / "index.html"
        if not p.is_file():
            return None
        st = p.stat()
        etag = f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
        headers = {"ETag": etag, "Cache-Control": "no-cache" if p.name in self.no_cache else "public, max-age=60"}
        if req.header("if-none-match") == etag:
            return Response(304, b"", headers=headers)
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith(("javascript", "json", "svg+xml")):
            ctype += "; charset=utf-8"
        if p.suffix in COMPRESSIBLE and "gzip" in req.header("accept-encoding"):
            cached = self._gz.get(str(p))
            if not cached or cached[0] != etag:
                cached = (etag, gzip.compress(p.read_bytes(), 6))
                self._gz[str(p)] = cached
            return Response(200, cached[1], ctype, {**headers, "Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
        return Response(200, p.read_bytes(), ctype, headers)


# ───────────────────────── ligação ─────────────────────────

async def _read_head(reader):
    data = await reader.readuntil(b"\r\n\r\n")
    if len(data) > MAX_HEADER:
        raise ValueError("cabeçalho grande demais")
    lines = data.decode("latin-1").split("\r\n")
    method, target, version = lines[0].split(" ", 2)
    headers = {}
    for line in lines[1:]:
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = v.strip()
    return method, target, version, headers


async def _write_response(writer, req: Request, resp, keep_alive: bool):
    if isinstance(resp, FileResponse):
        size = resp.path.stat().st_size
        head = {"Content-Type": mimetypes.guess_type(resp.path.name)[0] or "application/octet-stream",
                "Content-Length": str(size), **resp.headers}
        writer.write(_head_bytes(200, head, keep_alive))
        with open(resp.path, "rb") as f:
            while chunk := f.read(256 * 1024):
                writer.write(chunk)
                await writer.drain()
        return
    body = resp.body
    headers = dict(resp.headers)
    if resp.compress and len(body) > 1024 and "gzip" in req.header("accept-encoding") and "Content-Encoding" not in headers:
        body = gzip.compress(body, 6)
        headers["Content-Encoding"] = "gzip"
        headers["Vary"] = "Accept-Encoding"
    if resp.status != 304:
        headers["Content-Length"] = str(len(body))
    writer.write(_head_bytes(resp.status, headers, keep_alive))
    if req.method != "HEAD" and resp.status != 304:
        writer.write(body)
    await writer.drain()


def _head_bytes(status, headers, keep_alive):
    lines = [f"HTTP/1.1 {status} {REASONS.get(status, 'OK')}",
             f"Date: {email.utils.formatdate(usegmt=True)}",
             "Server: cpzd", "X-Content-Type-Options: nosniff",
             f"Connection: {'keep-alive' if keep_alive else 'close'}"]
    lines += [f"{k}: {v}" for k, v in headers.items()]
    return ("\r\n".join(lines) + "\r\n\r\n").encode("latin-1", "replace")


async def serve(handler, host: str, port: int):
    async def on_conn(reader, writer):
        try:
            while True:
                try:
                    method, target, version, headers = await asyncio.wait_for(_read_head(reader), 75)
                except (asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError, ValueError):
                    break
                req = Request(method, target, version, headers, reader, writer)
                keep = version == "HTTP/1.1" and headers.get("connection", "").lower() != "close"
                try:
                    resp = await handler(req)
                except Exception as e:
                    log.exception("erro a tratar %s %s", method, target)
                    resp = Response(500, f"erro interno: {e}")
                if resp is Handled or isinstance(resp, Handled):
                    return
                # descarta corpo não lido (ex.: pedido recusado antes de ler o upload)
                if req.length and not getattr(req, "_body_read", False):
                    keep = False
                await _write_response(writer, req, resp, keep)
                if not keep:
                    break
        except (ConnectionError, asyncio.CancelledError):
            pass
        finally:
            try:
                writer.close()
            except Exception:
                pass

    srv = await asyncio.start_server(on_conn, host, port, limit=MAX_HEADER * 2, reuse_address=True)
    return srv


def mark_body_read(req: Request):
    req._body_read = True


__all__ = ["Request", "Response", "FileResponse", "Handled", "WebSocket", "StaticFiles", "serve",
           "json_response", "websocket_accept", "mark_body_read"]

