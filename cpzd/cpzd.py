#!/usr/bin/env python3
"""cpzd — servidor do BlackLight para o M5Stack CardputerZero.

Serve a PWA e uma API WebSocket (RPC em JSON) na rede local:
sistema, loja oficial (registry), apps (dpkg/APPLaunch), ecrã remoto,
teclado remoto, ficheiros, logs, Wi-Fi e energia.

Modo de desenvolvimento (fora do CPZ): --dev, tudo simulado.
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import logging
import math
import os
import pwd
import random
import re
import secrets
import shutil
import socket
import struct
import time
import zlib
from pathlib import Path

import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parent))
from httpd import (FileResponse, Handled, Response, StaticFiles, WebSocket, json_response,  # noqa: E402
                   mark_body_read, serve, websocket_accept)

VERSION = "0.5.0"
KBD_DEV = "/dev/input/cardputer-zero-internal"
REGISTRY_URL = "https://cardputerzero.github.io/generated/registry.json"
HELPER = str(Path(__file__).resolve().parent / "cpzd-helper")
APPLAUNCH_DIR = Path("/usr/share/APPLaunch/applications")
DL_DIR = Path("/var/tmp/cpzd")
PKG_RE = re.compile(r"^[a-z0-9][a-z0-9+.\-]{0,80}$")

log = logging.getLogger("cpzd")


# ───────────────────────── utilidades ─────────────────────────

def read(path, default=None):
    try:
        return Path(path).read_text().strip()
    except Exception:
        return default


async def run(*cmd, timeout=60, sudo=False, env=None):
    """Corre um comando sem shell. Devolve (código, stdout, stderr).

    Com sudo=True corre o cpzd-helper como root através do sudo normal do
    sistema: sem regras sudoers próprias, com a palavra-passe do utilizador
    quando o sistema a pede (ver Sudo)."""
    stdin_data = None
    if sudo:
        cmd, stdin_data = SUDO.wrap(cmd)
        env = {**(env or {}), "LC_ALL": "C"}
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdin=asyncio.subprocess.PIPE if stdin_data else asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            env={**os.environ, **env} if env else None)
    except FileNotFoundError:
        return 127, "", f"comando não encontrado: {cmd[0]}"
    try:
        out, err = await asyncio.wait_for(proc.communicate(stdin_data), timeout)
    except asyncio.TimeoutError:
        proc.kill()
        return 124, "", "tempo esgotado"
    return proc.returncode, out.decode(errors="replace"), err.decode(errors="replace")


class Sudo:
    """Acesso root só quando é preciso, como qualquer programa do sistema.

    Se o utilizador já tem sudo sem palavra-passe, usa-o. Senão, o browser
    pede a palavra-passe do utilizador do CPZ; fica apenas em memória durante
    TTL segundos (nunca é gravada) e é passada ao sudo pelo stdin."""
    TTL = 600

    def __init__(self):
        self.dev = False
        self.nopasswd = None
        self.pw = None
        self.until = 0.0

    def wrap(self, cmd):
        if self.nopasswd or not self.pw:
            return ("sudo", "-n", HELPER) + tuple(cmd), None
        return ("sudo", "-S", "-k", "-p", "", HELPER) + tuple(cmd), (self.pw + "\n").encode()

    async def _try(self, pw):
        args = ("sudo", "-S", "-k", "-p", "", HELPER, "check") if pw else ("sudo", "-n", HELPER, "check")
        proc = await asyncio.create_subprocess_exec(
            *args, stdin=asyncio.subprocess.PIPE if pw else asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE, env={**os.environ, "LC_ALL": "C"})
        try:
            _, err = await asyncio.wait_for(proc.communicate((pw + "\n").encode() if pw else None), 20)
        except asyncio.TimeoutError:
            proc.kill()
            return False
        return proc.returncode == 0

    async def ensure(self, given=None):
        """Garante que a próxima operação root vai funcionar; senão pede a palavra-passe."""
        if self.dev:
            if given is None and not (self.pw and time.time() < self.until):
                raise RpcError("need_password")
            if given is not None and given != "dev":
                raise RpcError("bad_password")
            self.pw, self.until = "dev", time.time() + self.TTL
            return
        if self.nopasswd is None:
            self.nopasswd = await self._try(None)
        if self.nopasswd:
            return
        if given:
            if not await self._try(given):
                self.pw = None
                raise RpcError("bad_password")
            self.pw, self.until = given, time.time() + self.TTL
            return
        if self.pw and time.time() < self.until:
            self.until = time.time() + self.TTL
            return
        self.pw = None
        raise RpcError("need_password")


SUDO = Sudo()


class RpcError(Exception):
    pass


# ───────────────────────── sistema ─────────────────────────

class System:
    def __init__(self, dev: bool):
        self.dev = dev
        self._cpu_prev = None
        self._wifi_cache = (0.0, None)

    def _cpu(self):
        line = read("/proc/stat", "cpu 0 0 0 0").splitlines()[0].split()[1:]
        vals = [int(x) for x in line]
        idle = vals[3] + (vals[4] if len(vals) > 4 else 0)
        total = sum(vals)
        pct = None
        if self._cpu_prev:
            dt = total - self._cpu_prev[0]
            di = idle - self._cpu_prev[1]
            pct = round(100 * (1 - di / dt), 1) if dt > 0 else 0.0
        self._cpu_prev = (total, idle)
        return pct

    @staticmethod
    def _battery():
        base = Path("/sys/class/power_supply")
        if base.exists():
            for d in sorted(base.iterdir()):
                if read(d / "type") == "Battery":
                    cap = read(d / "capacity")
                    volt = read(d / "voltage_now")
                    return {
                        "percent": int(cap) if cap and cap.isdigit() else None,
                        "status": read(d / "status", "Unknown"),
                        "voltage": round(int(volt) / 1e6, 2) if volt and volt.lstrip("-").isdigit() else None,
                    }
        return None

    @staticmethod
    def _ip():
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
        except Exception:
            return None
        finally:
            s.close()

    async def _wifi(self):
        t, cached = self._wifi_cache
        if time.time() - t < 10 and cached is not None:
            return cached
        info = {"ssid": None, "signal": None}
        if shutil.which("nmcli"):
            code, out, _ = await run("nmcli", "-t", "-f", "ACTIVE,SSID,SIGNAL", "dev", "wifi", timeout=8)
            if code == 0:
                for line in out.splitlines():
                    parts = split_nmcli(line)
                    if len(parts) >= 3 and parts[0] == "yes":
                        info = {"ssid": parts[1], "signal": int(parts[2]) if parts[2].isdigit() else None}
                        break
        self._wifi_cache = (time.time(), info)
        return info

    async def info(self):
        if self.dev:
            return self._dev_info()
        mem = {}
        for line in read("/proc/meminfo", "").splitlines():
            k, _, v = line.partition(":")
            mem[k] = int(v.strip().split()[0]) * 1024 if v.strip() else 0
        du = shutil.disk_usage("/")
        temp = read("/sys/class/thermal/thermal_zone0/temp")
        osr = {}
        for line in read("/etc/os-release", "").splitlines():
            k, _, v = line.partition("=")
            osr[k] = v.strip('"')
        return {
            "hostname": socket.gethostname(),
            "user": pwd.getpwuid(os.getuid()).pw_name,
            "os": osr.get("PRETTY_NAME", "Linux"),
            "kernel": os.uname().release,
            "arch": os.uname().machine,
            "uptime": int(float(read("/proc/uptime", "0").split()[0])),
            "cpu": self._cpu(),
            "load": os.getloadavg()[0],
            "temp": round(int(temp) / 1000, 1) if temp and temp.lstrip("-").isdigit() else None,
            "mem": {"total": mem.get("MemTotal", 0), "available": mem.get("MemAvailable", 0)},
            "disk": {"total": du.total, "free": du.free},
            "battery": self._battery(),
            "ip": self._ip(),
            "wifi": await self._wifi(),
            "cpzd": VERSION,
        }

    def _dev_info(self):
        t = time.time()
        return {
            "hostname": "CardputerZ", "user": "namelesszero", "os": "Debian GNU/Linux 13 (trixie)",
            "kernel": "6.12.47+rpt-rpi-v8", "arch": "aarch64",
            "uptime": int(t % 100000), "cpu": round(8 + 6 * math.sin(t / 7) + random.random() * 4, 1),
            "load": 0.31, "temp": round(46 + 3 * math.sin(t / 20), 1),
            "mem": {"total": 427_000_000, "available": 251_000_000},
            "disk": {"total": 29_000_000_000, "free": 21_400_000_000},
            "battery": {"percent": 78, "status": "Discharging", "voltage": 3.94},
            "ip": "192.168.1.228", "wifi": {"ssid": "MEO-Casa", "signal": 72}, "cpzd": VERSION,
        }


def split_nmcli(line: str):
    """Divide uma linha 'nmcli -t' respeitando os ':' escapados."""
    parts, cur, esc = [], [], False
    for ch in line:
        if esc:
            cur.append(ch)
            esc = False
        elif ch == "\\":
            esc = True
        elif ch == ":":
            parts.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
    parts.append("".join(cur))
    return parts


# ───────────────────────── loja (registry oficial) ─────────────────────────

UA = {"User-Agent": f"BlackLight/{VERSION} (CardputerZero)"}


def http_get(url, timeout=30):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
        return r.read()


class Registry:
    def __init__(self, cache_dir: Path, dev_file: Path | None):
        self.cache = cache_dir / "registry.json"
        self.dev_file = dev_file
        self.data: bytes = b""
        self.etag = ""
        self.fetched_at = 0.0
        self.by_pkg: dict[str, dict] = {}
        self._lock = asyncio.Lock()

    def _load_bytes(self, raw: bytes, when: float):
        obj = json.loads(raw)
        self.data = raw
        self.etag = '"' + hashlib.sha1(raw).hexdigest()[:16] + '"'
        self.fetched_at = when
        self.by_pkg = {a["download"]["package"]: a for a in obj.get("apps", []) if a.get("download")}

    def load_cached(self):
        src = self.dev_file or self.cache
        if src and src.exists():
            try:
                self._load_bytes(src.read_bytes(), src.stat().st_mtime)
            except Exception as e:
                log.warning("cache do registry inválida: %s", e)

    async def refresh(self, force=False):
        if self.dev_file:
            self.load_cached()
            return True
        async with self._lock:
            if not force and self.data and time.time() - self.fetched_at < 6 * 3600:
                return True
            try:
                raw = await asyncio.get_running_loop().run_in_executor(None, http_get, REGISTRY_URL)
                self._load_bytes(raw, time.time())
                self.cache.parent.mkdir(parents=True, exist_ok=True)
                self.cache.write_bytes(raw)
                log.info("registry atualizado: %d apps", len(self.by_pkg))
                return True
            except Exception as e:
                log.warning("falha a obter o registry: %s", e)
                return False



class Stats:
    """Contagens de downloads das apps da loja, lidas dos GitHub Releases.

    Cada app da loja é um .deb publicado como asset de um release do GitHub
    (no fork do autor ou no repositório oficial). O GitHub conta os downloads
    de cada asset; somamos esses números por pacote. A API sem token permite
    60 pedidos/hora por IP, por isso atualizamos aos poucos (no máximo
    BUDGET pedidos por ronda) e guardamos tudo em cache. Uma fotografia por
    dia permite calcular o que está "em alta" (downloads nos últimos 7 dias).
    """
    BUDGET = 25          # pedidos por ronda (de hora a hora)
    MAX_AGE = 3000       # um release só é relido passado este tempo (~1 h)
    KEEP_DAYS = 35

    def __init__(self, cache_dir: Path, registry, dev=False):
        self.file = cache_dir / "stats.json"
        self.reg = registry
        self.dev = dev
        self.counts: dict[str, int] = {}      # nome do asset -> downloads
        self.fetched: dict[str, float] = {}   # "owner/repo@tag" -> quando
        self.history: dict[str, dict] = {}    # "AAAA-MM-DD" -> {pkg: total}
        self.remaining = None
        self._lock = asyncio.Lock()
        try:
            d = json.loads(self.file.read_text())
            self.counts, self.fetched, self.history = d.get("counts", {}), d.get("fetched", {}), d.get("history", {})
        except Exception:
            pass

    def _save(self):
        try:
            self.file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.file.with_suffix(".tmp")
            tmp.write_text(json.dumps({"counts": self.counts, "fetched": self.fetched, "history": self.history}))
            tmp.replace(self.file)
        except Exception as e:
            log.warning("não foi possível guardar as estatísticas: %s", e)

    def _sources(self):
        """{"owner/repo@tag": {nome_do_asset: pkg}} a partir do registry."""
        out: dict[str, dict] = {}
        for pkg, a in self.reg.by_pkg.items():
            m = re.match(r"https://github\.com/([^/]+/[^/]+)/releases/download/([^/]+)/([^/?#]+)", (a.get("download") or {}).get("url", ""))
            if m:
                out.setdefault(f"{m[1]}@{urllib.parse.unquote(m[2])}", {})[urllib.parse.unquote(m[3])] = pkg
        return out

    def _api(self, path):
        req = urllib.request.Request("https://api.github.com" + path, headers={
            **UA, "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                rem = r.headers.get("X-RateLimit-Remaining")
                self.remaining = int(rem) if rem and rem.isdigit() else self.remaining
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            rem = e.headers.get("X-RateLimit-Remaining") if e.headers else None
            if rem is not None and rem.isdigit():
                self.remaining = int(rem)
            if e.code == 404:
                return None
            raise

    def _fetch_release(self, key, budget):
        repo, tag = key.split("@", 1)
        rel = self._api(f"/repos/{repo}/releases/tags/{urllib.parse.quote(tag, safe='')}")
        used = 1
        if not rel:
            return used
        assets = rel.get("assets") or []
        if len(assets) >= 100:          # releases grandes: paginar a lista de assets
            assets, page = [], 1
            while used < budget:
                chunk = self._api(f"/repos/{repo}/releases/{rel['id']}/assets?per_page=100&page={page}") or []
                used += 1
                assets += chunk
                if len(chunk) < 100:
                    break
                page += 1
        for x in assets:
            self.counts[f"{key}/{x.get('name')}"] = int(x.get("download_count") or 0)
        return used

    def _round(self):
        srcs = self._sources()
        now = time.time()
        due = sorted((k for k in srcs if now - self.fetched.get(k, 0) > self.MAX_AGE), key=lambda k: self.fetched.get(k, 0))
        used = 0
        for key in due:
            if used >= self.BUDGET or (self.remaining is not None and self.remaining < 8):
                break
            try:
                used += self._fetch_release(key, self.BUDGET - used)
                self.fetched[key] = time.time()
            except urllib.error.HTTPError as e:
                if e.code in (403, 429):
                    log.info("limite da API do GitHub atingido; continuo mais tarde")
                    break
                self.fetched[key] = time.time()   # erro neste release: tenta outra vez noutra altura
                used += 1
            except Exception as e:
                log.info("estatísticas: %s", e)
                break
        if used:
            log.info("estatísticas: %d pedidos, %d/%d releases lidos", used, sum(1 for k in srcs if k in self.fetched), len(srcs))
        return used

    def totals(self):
        if self.dev:
            return self._dev_totals()
        out = {}
        for key, names in self._sources().items():
            for name, pkg in names.items():
                n = self.counts.get(f"{key}/{name}")
                if n is not None:
                    out[pkg] = out.get(pkg, 0) + n
        return out

    def _snapshot(self, tot):
        today = time.strftime("%Y-%m-%d")
        self.history[today] = tot
        for d in sorted(self.history)[:-self.KEEP_DAYS]:
            del self.history[d]

    def _dev_totals(self):
        out = {}
        for pkg in self.reg.by_pkg:
            hv = int(hashlib.sha1(pkg.encode()).hexdigest()[:8], 16)
            out[pkg] = (hv % 900) + (hv % 7) * 40 + (1600 if pkg in ("urc", "zerodesk", "pwnagotchi") else 0)
        return out

    async def loop(self):
        if self.dev:
            return
        await asyncio.sleep(20)
        while True:
            async with self._lock:
                try:
                    if self.reg.by_pkg:
                        await asyncio.get_running_loop().run_in_executor(None, self._round)
                        self._snapshot(self.totals())
                        self._save()
                except Exception as e:
                    log.warning("estatísticas: %s", e)
            await asyncio.sleep(3600)

    def summary(self):
        """{pkg: [total, últimos7dias|None]} e a cobertura (quantos releases já lidos)."""
        tot = self.totals()
        week = {}
        if self.dev:
            for pkg, n in tot.items():
                hv = int(hashlib.sha1((pkg + "w").encode()).hexdigest()[:6], 16)
                week[pkg] = (hv % 60) + (90 if pkg in ("urc", "blacklight") else 0)
        else:
            # referência: a fotografia mais recente com pelo menos 7 dias,
            # ou, enquanto não houver, a mais antiga que não seja de hoje
            today = time.strftime("%Y-%m-%d")
            week_ago = time.strftime("%Y-%m-%d", time.localtime(time.time() - 7 * 86400))
            old = [d for d in sorted(self.history) if d < today]
            ref_day = ([d for d in old if d <= week_ago] or old[:1] or [None])[-1]
            if ref_day:
                ref = self.history[ref_day]
                for pkg, n in tot.items():
                    if pkg in ref:
                        week[pkg] = max(0, n - ref[pkg])
        srcs = self._sources()
        return {
            "apps": {pkg: [n, week.get(pkg)] for pkg, n in tot.items()},
            "coverage": [len(srcs) if self.dev else sum(1 for k in srcs if k in self.fetched), len(srcs)],
            "days": 7 if self.dev else len(self.history),
        }

class Apps:
    def __init__(self, dev: bool, registry: Registry, hub: "Hub"):
        self.dev = dev
        self.reg = registry
        self.hub = hub
        self.job_lock = asyncio.Lock()
        self.dev_installed: dict[str, str] = {}

    async def installed(self):
        if self.dev:
            if not self.dev_installed:
                for pkg in list(self.reg.by_pkg)[:6]:
                    self.dev_installed[pkg] = self.reg.by_pkg[pkg]["version"]
                first = next(iter(self.dev_installed), None)
                if first:
                    self.dev_installed[first] = "0.0.1-old"
            return [{"package": p, "version": v, "name": self.reg.by_pkg.get(p, {}).get("title", p), "size": 1200}
                    for p, v in self.dev_installed.items()]
        code, out, _ = await run("dpkg-query", "-W", "-f",
                                 "${Package}\t${Version}\t${Section}\t${Installed-Size}\t${db:Status-Abbrev}\n")
        res = []
        for line in out.splitlines():
            p = line.split("\t")
            if len(p) >= 5 and p[4].startswith("ii") and (p[2] == "APPLaunch" or p[0] in self.reg.by_pkg):
                res.append({"package": p[0], "version": p[1], "name": self._desktop_name(p[0]),
                            "size": int(p[3]) if p[3].isdigit() else 0})
        return res

    @staticmethod
    def _desktop_name(pkg):
        txt = read(APPLAUNCH_DIR / f"{pkg}.desktop", "")
        for line in txt.splitlines():
            if line.startswith("Name="):
                return line[5:]
        return pkg

    async def _newer(self, a: str, b: str) -> bool:
        """a > b segundo o dpkg."""
        if not a or not b or a == b:
            return False
        if self.dev:
            return a != b
        code, _, _ = await run("dpkg", "--compare-versions", a, "gt", b, timeout=5)
        return code == 0

    async def list(self):
        items = await self.installed()
        for it in items:
            reg = self.reg.by_pkg.get(it["package"])
            it["in_store"] = bool(reg)
            it["latest"] = reg["version"] if reg else None
            it["update"] = await self._newer(reg["version"], it["version"]) if reg else False
        return items

    def _check_pkg(self, pkg):
        if not isinstance(pkg, str) or not PKG_RE.match(pkg):
            raise RpcError("nome de pacote inválido")

    async def install(self, pkg: str):
        self._check_pkg(pkg)
        app = self.reg.by_pkg.get(pkg)
        if not app:
            raise RpcError("app não encontrada na loja")
        if self.job_lock.locked():
            await self._progress(pkg, "queued", 0, "Em fila…")
        async with self.job_lock:
            try:
                if self.dev:
                    await self._dev_install(pkg, app)
                else:
                    await self._real_install(pkg, app)
            except RpcError as e:
                await self._progress(pkg, "error", 0, str(e))
                raise
            except Exception as e:
                await self._progress(pkg, "error", 0, f"erro: {e}")
                raise RpcError(str(e))
        return True

    async def _progress(self, pkg, stage, pct, msg=""):
        await self.hub.broadcast("apps.progress", {"package": pkg, "stage": stage, "pct": pct, "msg": msg})

    async def _real_install(self, pkg, app):
        dl = app["download"]
        url, sha = dl.get("url"), (dl.get("sha256") or "").lower()
        if not url:
            raise RpcError("a loja não indica onde descarregar esta app")
        DL_DIR.mkdir(parents=True, exist_ok=True)
        os.chmod(DL_DIR, 0o755)
        dest = DL_DIR / f"{pkg}.deb"
        total = int(dl.get("size") or 0)
        await self._progress(pkg, "download", 0, "A descarregar…")
        loop = asyncio.get_running_loop()

        def fetch():
            h = hashlib.sha256()
            got, last = 0, 0.0
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r, open(dest, "wb") as f:
                size = int(r.headers.get("Content-Length") or total or 0)
                while chunk := r.read(64 * 1024):
                    f.write(chunk)
                    h.update(chunk)
                    got += len(chunk)
                    if time.time() - last > 0.25:
                        last = time.time()
                        pct = int(got * 100 / size) if size else 0
                        asyncio.run_coroutine_threadsafe(self._progress(pkg, "download", pct, f"{got // 1024} KB"), loop)
            return h.hexdigest()

        digest = await loop.run_in_executor(None, fetch)
        os.chmod(dest, 0o644)
        await self._progress(pkg, "verify", 100, "A verificar…")
        if sha and digest != sha:
            dest.unlink(missing_ok=True)
            raise RpcError("o ficheiro descarregado não bate certo (sha256)")
        await self._progress(pkg, "install", 100, "A instalar…")
        code, out, err = await run("install", str(dest), sudo=True, timeout=600)
        dest.unlink(missing_ok=True)
        if code != 0:
            raise RpcError((err or out).strip().splitlines()[-1] if (err or out).strip() else f"dpkg falhou ({code})")
        await self._progress(pkg, "done", 100, "Instalada")
        try:
            await restart_launcher()
        except Exception as e:
            log.info("launcher não reiniciado: %s", e)

    async def _dev_install(self, pkg, app):
        for i in range(0, 101, 7):
            await self._progress(pkg, "download", i, f"{i * 30} KB")
            await asyncio.sleep(0.08)
        await self._progress(pkg, "verify", 100, "A verificar…")
        await asyncio.sleep(0.3)
        await self._progress(pkg, "install", 100, "A instalar…")
        await asyncio.sleep(0.6)
        self.dev_installed[pkg] = app["version"]
        await self._progress(pkg, "done", 100, "Instalada")

    async def remove(self, pkg: str):
        self._check_pkg(pkg)
        async with self.job_lock:
            await self._progress(pkg, "remove", 50, "A remover…")
            if self.dev:
                await asyncio.sleep(0.5)
                self.dev_installed.pop(pkg, None)
            else:
                code, out, err = await run("remove", pkg, sudo=True, timeout=300)
                if code != 0:
                    msg = (err or out).strip().splitlines()[-1] if (err or out).strip() else "falhou"
                    await self._progress(pkg, "error", 0, msg)
                    raise RpcError(msg)
            if not self.dev:
                try:
                    await restart_launcher()
                except Exception as e:
                    log.info("launcher não reiniciado: %s", e)
            await self._progress(pkg, "removed", 100, "Removida")
        return True


# ───────────────────────── ecrã e teclado ─────────────────────────

class Screen:
    """Lê o /dev/fb0 (RGB565) e envia frames comprimidos só quando mudam."""

    def __init__(self, dev: bool, dev_shots: list[Path]):
        self.dev = dev
        self.dev_shots = dev_shots
        self.w, self.h, self.stride, self.bpp = 320, 170, 640, 16
        if not dev:
            vs = read("/sys/class/graphics/fb0/virtual_size", "320,170").split(",")
            self.w, self.h = int(vs[0]), int(vs[1])
            self.bpp = int(read("/sys/class/graphics/fb0/bits_per_pixel", "16"))
            self.stride = int(read("/sys/class/graphics/fb0/stride", str(self.w * self.bpp // 8)))
        self._dev_frames = None

    def grab(self) -> bytes:
        row = self.w * 2
        if self.dev:
            return self._dev_grab()
        with open("/dev/fb0", "rb") as f:
            raw = f.read(self.stride * self.h)
        if self.stride == row:
            return raw[: row * self.h]
        return b"".join(raw[y * self.stride: y * self.stride + row] for y in range(self.h))

    def _dev_grab(self) -> bytes:
        if self._dev_frames is None:
            self._dev_frames = []
            try:
                from PIL import Image
                for p in self.dev_shots[:6]:
                    im = Image.open(p).convert("RGB").resize((self.w, self.h))
                    px = im.tobytes()
                    out = bytearray(self.w * self.h * 2)
                    for i in range(self.w * self.h):
                        r, g, b = px[i * 3], px[i * 3 + 1], px[i * 3 + 2]
                        v = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)
                        out[i * 2] = v & 0xFF
                        out[i * 2 + 1] = v >> 8
                    self._dev_frames.append(bytes(out))
            except Exception as e:
                log.warning("sem frames de teste: %s", e)
            if not self._dev_frames:
                self._dev_frames = [bytes(self.w * self.h * 2)]
        idx = int(time.time() / 2.5) % len(self._dev_frames)
        frame = bytearray(self._dev_frames[idx])
        # cursor a piscar para simular atividade
        if int(time.time() * 2) % 2:
            for y in range(150, 162):
                for x in range(300, 306):
                    o = (y * self.w + x) * 2
                    frame[o] = 0xFF
                    frame[o + 1] = 0xFF
        return bytes(frame)

    def header(self) -> bytes:
        return struct.pack("<BHH", 1, self.w, self.h)


# Códigos do kernel (linux/input-event-codes.h) que a página pode enviar
KEYCODES = {
    "KEY_0": 11,
    "KEY_1": 2,
    "KEY_102ND": 86,
    "KEY_2": 3,
    "KEY_3": 4,
    "KEY_4": 5,
    "KEY_5": 6,
    "KEY_6": 7,
    "KEY_7": 8,
    "KEY_8": 9,
    "KEY_9": 10,
    "KEY_A": 30,
    "KEY_APOSTROPHE": 40,
    "KEY_B": 48,
    "KEY_BACKSLASH": 43,
    "KEY_BACKSPACE": 14,
    "KEY_BRIGHTNESSDOWN": 224,
    "KEY_BRIGHTNESSUP": 225,
    "KEY_C": 46,
    "KEY_CD": 383,
    "KEY_COMMA": 51,
    "KEY_D": 32,
    "KEY_DELETE": 111,
    "KEY_DOT": 52,
    "KEY_DOWN": 108,
    "KEY_DVD": 389,
    "KEY_E": 18,
    "KEY_END": 107,
    "KEY_ENTER": 28,
    "KEY_ESC": 1,
    "KEY_F": 33,
    "KEY_F1": 59,
    "KEY_F10": 68,
    "KEY_F11": 87,
    "KEY_F12": 88,
    "KEY_F2": 60,
    "KEY_F3": 61,
    "KEY_F4": 62,
    "KEY_F5": 63,
    "KEY_F6": 64,
    "KEY_F7": 65,
    "KEY_F8": 66,
    "KEY_F9": 67,
    "KEY_G": 34,
    "KEY_GRAVE": 41,
    "KEY_H": 35,
    "KEY_HELP": 138,
    "KEY_HENKAN": 92,
    "KEY_HIRAGANA": 91,
    "KEY_HOME": 102,
    "KEY_I": 23,
    "KEY_INSERT": 110,
    "KEY_J": 36,
    "KEY_K": 37,
    "KEY_KATAKANA": 90,
    "KEY_KATAKANAHIRAGANA": 93,
    "KEY_KP0": 82,
    "KEY_KP1": 79,
    "KEY_KP2": 80,
    "KEY_KP3": 81,
    "KEY_KP4": 75,
    "KEY_KP5": 76,
    "KEY_KP6": 77,
    "KEY_KP7": 71,
    "KEY_KP8": 72,
    "KEY_KP9": 73,
    "KEY_KPASTERISK": 55,
    "KEY_KPDOT": 83,
    "KEY_KPMINUS": 74,
    "KEY_L": 38,
    "KEY_LEFT": 105,
    "KEY_LEFTALT": 56,
    "KEY_LEFTBRACE": 26,
    "KEY_LEFTCTRL": 29,
    "KEY_LEFTSHIFT": 42,
    "KEY_M": 50,
    "KEY_MUHENKAN": 94,
    "KEY_MUTE": 113,
    "KEY_N": 49,
    "KEY_NEXTSONG": 163,
    "KEY_NUMLOCK": 69,
    "KEY_O": 24,
    "KEY_P": 25,
    "KEY_PAGEDOWN": 109,
    "KEY_PAGEUP": 104,
    "KEY_PLAYPAUSE": 164,
    "KEY_PREVIOUSSONG": 165,
    "KEY_Q": 16,
    "KEY_R": 19,
    "KEY_RIGHT": 106,
    "KEY_RIGHTBRACE": 27,
    "KEY_RO": 89,
    "KEY_S": 31,
    "KEY_SCROLLLOCK": 70,
    "KEY_SEMICOLON": 39,
    "KEY_SLASH": 53,
    "KEY_SPACE": 57,
    "KEY_SYSRQ": 99,
    "KEY_T": 20,
    "KEY_TAB": 15,
    "KEY_U": 22,
    "KEY_UP": 103,
    "KEY_V": 47,
    "KEY_VOLUMEDOWN": 114,
    "KEY_VOLUMEUP": 115,
    "KEY_W": 17,
    "KEY_X": 45,
    "KEY_Y": 21,
    "KEY_Z": 44,
    "KEY_ZENKAKUHANKAKU": 85,
}


class Keyboard:
    """Injeta eventos diretamente no teclado físico do CPZ (event3).

    As apps e o APPLaunch abrem esse dispositivo pelo caminho, por isso um
    teclado virtual (uinput) não chega. Escrever no próprio dispositivo faz o
    kernel entregar os eventos a todos os que o estão a ler (códigos que o
    teclado não declara são ignorados pelo kernel). A página envia as mesmas
    sequências que o driver da M5 gera (KEY_CD = Sym, KEY_DVD = Fn).
    """
    EV = struct.Struct("llHHi")  # struct input_event (timeval nativo)

    def __init__(self, dev: bool):
        self.dev = dev
        self.fd = None

    def _open(self):
        if self.fd is not None:
            return
        if not os.path.exists(KBD_DEV):
            raise RpcError(f"teclado do CPZ não encontrado ({KBD_DEV})")
        try:
            self.fd = os.open(KBD_DEV, os.O_WRONLY | os.O_NONBLOCK)
        except PermissionError:
            raise RpcError("sem permissão para o teclado (grupo input)")

    def events(self, seq):
        if not isinstance(seq, list) or len(seq) > 64:
            raise RpcError("sequência inválida")
        if self.dev:
            log.debug("teclas %s", seq)
            return len(seq)
        self._open()
        out = bytearray()
        sent = 0
        for item in seq:
            try:
                code, value = KEYCODES[str(item[0])], int(item[1])
            except (KeyError, ValueError, TypeError, IndexError):
                continue
            if value not in (0, 1, 2):
                continue
            t = time.time()
            sec, usec = int(t), int((t % 1) * 1e6)
            out += self.EV.pack(sec, usec, 1, code, value)   # EV_KEY
            out += self.EV.pack(sec, usec, 0, 0, 0)          # EV_SYN / SYN_REPORT
            sent += 1
        if out:
            try:
                os.write(self.fd, bytes(out))
            except OSError as e:
                os.close(self.fd)
                self.fd = None
                raise RpcError(f"falhou a escrita no teclado: {e}")
        return sent


# ───────────────────────── launcher ─────────────────────────

def find_launcher():
    """Devolve (pid, unidade systemd --user) do APPLaunch, se existir."""
    for p in Path("/proc").iterdir():
        if not p.name.isdigit():
            continue
        try:
            cmd = (p / "cmdline").read_bytes().split(b"\0")[0].decode(errors="replace")
        except OSError:
            continue
        if "APPLaunch" in cmd and "/bin/" in cmd:
            unit = None
            for line in read(p / "cgroup", "").splitlines():
                parts = [x for x in line.split(":")[-1].split("/") if x.endswith((".service", ".scope"))]
                inner = [x for x in parts if not x.startswith("user@")]
                if inner:
                    unit = inner[-1]
            return int(p.name), unit
    return None, None


async def restart_launcher(dev=False):
    if dev:
        return "dev"
    pid, unit = find_launcher()
    uid = os.getuid()
    env = {"XDG_RUNTIME_DIR": f"/run/user/{uid}", "DBUS_SESSION_BUS_ADDRESS": f"unix:path=/run/user/{uid}/bus"}
    if unit and unit.endswith(".service"):
        code, out, err = await run("systemctl", "--user", "restart", unit, env=env, timeout=30)
        if code == 0:
            return unit
        raise RpcError((err or out).strip() or "falhou o restart do launcher")
    for cand in ("APPLaunch.service", "applaunch.service", "M5CardputerZero-APPLaunch.service"):
        code, _, _ = await run("systemctl", "--user", "restart", cand, env=env, timeout=30)
        if code == 0:
            return cand
    if pid:
        raise RpcError(f"o launcher (pid {pid}) não corre como serviço ({unit or 'sem unidade'})")
    raise RpcError("o launcher não está a correr")


# ───────────────────────── ficheiros ─────────────────────────

# ───────────────────────── extensão: URC (chat) ─────────────────────────

URC_SERVER = "https://rwr0n1n.pythonanywhere.com"
URC_ROOMS = ["General", "Hardware", "Anarchy"]
NICK_RE = re.compile(r"^[A-Za-z0-9_-]{1,8}$")


class UrcBridge:
    """Fala com o servidor do URC usando a mesma identidade (nick e hw_id) do
    cliente URC instalado no CPZ (~/.config/urc/config.json)."""

    def __init__(self, dev: bool):
        self.dev = dev
        self.cfg_path = Path(os.environ.get("URC_HOME", Path.home() / ".config/urc")) / "config.json"
        self.fake: dict[str, list] = {r: [] for r in URC_ROOMS}
        self.fake_id = 100
        self.fake_nick = ""

    # ── configuração partilhada com o cliente do CPZ ──
    def cfg(self) -> dict:
        try:
            return json.loads(self.cfg_path.read_text())
        except Exception:
            return {}

    def _hw_id(self, cfg) -> str:
        if cfg.get("hw_id"):
            return cfg["hw_id"]
        for iface in ("wlan0", "eth0"):
            mac = (read(f"/sys/class/net/{iface}/address", "") or "").replace(":", "").upper()
            if mac and mac != "000000000000":
                return "CPZ-" + mac
        return "CPZ-" + secrets.token_hex(6).upper()

    def save(self, **changes):
        cfg = self.cfg()
        cfg.update(changes)
        cfg.setdefault("server", URC_SERVER)
        cfg.setdefault("room", "General")
        cfg["hw_id"] = self._hw_id(cfg)
        self.cfg_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.cfg_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(cfg, indent=1, ensure_ascii=False))
        tmp.replace(self.cfg_path)
        return cfg

    def ident(self):
        cfg = self.cfg()
        return (cfg.get("server") or URC_SERVER).rstrip("/"), cfg.get("nick", ""), self._hw_id(cfg)

    async def _http(self, method, path, params=None, body=None, timeout=12):
        server = self.ident()[0]
        url = server + path
        if params:
            from urllib.parse import urlencode
            url += "?" + urlencode(params)
        data = json.dumps(body).encode() if body is not None else None
        headers = {**UA, "User-Agent": f"BlackLight/{VERSION} (URC bridge)"}
        if data is not None:
            headers["Content-Type"] = "application/json"

        def go():
            req = urllib.request.Request(url, data=data, headers=headers, method=method)
            try:
                with urllib.request.urlopen(req, timeout=timeout) as r:
                    return r.status, r.read()
            except urllib.error.HTTPError as e:
                return e.code, e.read()
        try:
            status, raw = await asyncio.get_running_loop().run_in_executor(None, go)
        except Exception as e:
            raise RpcError(f"servidor URC indisponível: {e}")
        try:
            return status, json.loads(raw or b"{}")
        except ValueError:
            return status, {}

    # ── métodos ──
    async def status(self, installed: bool):
        cfg = self.cfg()
        nick = self.fake_nick if self.dev else cfg.get("nick", "")
        return {"installed": installed, "nick": nick, "server": cfg.get("server") or URC_SERVER,
                "rooms": URC_ROOMS, "room": cfg.get("room", "General")}

    async def register(self, nick: str):
        if not NICK_RE.match(nick or ""):
            raise RpcError("nick_bad")
        if self.dev:
            if nick.lower() == "admin":
                raise RpcError("nick_taken")
            self.fake_nick = nick
            return {"nick": nick, "stars": 2, "rep": 14}
        _, _, hw = self.ident()
        status, data = await self._http("POST", "/api/register", body={"hw_id": hw, "nickname": nick, "mcu": "BlackLight"})
        if status == 200 and data.get("status") == "ok":
            self.save(nick=nick)
            return {"nick": nick, "stars": data.get("stars", 1), "rep": data.get("rep_pts", 0)}
        if status == 403:
            raise RpcError("banned")
        if status == 400 and data.get("message") == "Nick in use":
            raise RpcError("nick_taken")
        raise RpcError(f"erro do servidor ({status})")

    async def rooms(self):
        if self.dev:
            return {"General": 4, "Hardware": 2, "Anarchy": 1}
        status, data = await self._http("GET", "/api/rooms")
        if status != 200:
            raise RpcError(f"erro do servidor ({status})")
        return data

    async def poll(self, room: str, last_id: int, peek: bool):
        if room not in URC_ROOMS:
            raise RpcError("sala inválida")
        if self.dev:
            return self._fake_poll(room, last_id)
        _, nick, hw = self.ident()
        params = {"room": room, "nick": nick, "last_id": int(last_id or 0)}
        if peek:
            params["peek"] = 1
        else:
            params["hw_id"] = hw
        status, data = await self._http("GET", "/api/poll", params=params)
        if status == 403:
            raise RpcError("banned")
        if status != 200 or not isinstance(data.get("messages"), list):
            raise RpcError(f"erro do servidor ({status})")
        return data["messages"]

    async def send(self, room: str, msg: str):
        msg = (msg or "").strip()[:400]
        if not msg or room not in URC_ROOMS:
            raise RpcError("mensagem vazia")
        if self.dev:
            self._fake_add(room, self.fake_nick or "eu", msg, "0")
            return {"ok": True}
        _, nick, hw = self.ident()
        if not nick:
            raise RpcError("sem nick")
        status, data = await self._http("POST", "/api/send", body={"hw_id": hw, "user": nick, "room": room, "msg": msg})
        if status == 200 and data.get("status") == "ok":
            return {"ok": True, "stars": data.get("stars"), "rep": data.get("rep")}
        if status == 403:
            raise RpcError(data.get("msg") or data.get("message") or "recusado")
        raise RpcError(f"erro do servidor ({status})")

    # ── simulação (modo dev) ──
    def _fake_add(self, room, user, msg, mt="0"):
        self.fake_id += 1
        self.fake[room].append({"id": self.fake_id, "user": user, "msg": msg, "msg_type": mt,
                                "time": time.strftime("%H:%M:%S")})

    def _fake_poll(self, room, last_id):
        if not self.fake["General"]:
            for u, m in [("t-deck", "hey! anyone tried the LoRa cap yet?"), ("zerocalc", "yep, works fine on EU_868"),
                         ("t-deck", "nice, trying it tonight"), ("picocalc", "sending this from my phone through BlackLight 😎")]:
                self._fake_add("General", u, m)
            self._fake_add("Hardware", "picocalc", "alguém tem o pinout do CC1101?")
            self._fake_add("General", "server", "zerocalc entered #General", "1")
        if random.random() < 0.15:
            self._fake_add(room, random.choice(["t-deck", "zerocalc", "picocalc"]),
                           random.choice(["lol", "isso é brutal", "já atualizei", "qual a versão?", "👍"]))
        return [m for m in self.fake[room] if m["id"] > int(last_id or 0)][-80:]


class Files:
    def __init__(self, root: Path):
        self.root = root.resolve()

    def resolve(self, rel: str) -> Path:
        p = (self.root / (rel or "").lstrip("/")).resolve()
        if p != self.root and self.root not in p.parents:
            raise RpcError("caminho fora da pasta permitida")
        return p

    def rel(self, p: Path) -> str:
        r = str(p.relative_to(self.root))
        return "" if r == "." else r

    def list(self, rel: str):
        p = self.resolve(rel)
        if not p.is_dir():
            raise RpcError("não é uma pasta")
        items = []
        for e in p.iterdir():
            try:
                st = e.stat()
                items.append({"name": e.name, "dir": e.is_dir(), "size": st.st_size, "mtime": int(st.st_mtime)})
            except OSError:
                continue
        items.sort(key=lambda x: (not x["dir"], x["name"].lower()))
        return {"path": self.rel(p), "items": items}

    def mkdir(self, rel: str):
        self.resolve(rel).mkdir(parents=False, exist_ok=False)
        return True

    def remove(self, rel: str):
        p = self.resolve(rel)
        if p == self.root:
            raise RpcError("não posso apagar a pasta base")
        if p.is_dir() and not p.is_symlink():
            shutil.rmtree(p)
        else:
            p.unlink()
        return True

    def rename(self, rel: str, new_name: str):
        if not new_name or "/" in new_name or new_name in (".", ".."):
            raise RpcError("nome inválido")
        p = self.resolve(rel)
        p.rename(p.with_name(new_name))
        return True


class Client:
    def __init__(self, ws: WebSocket):
        self.ws = ws
        self.tasks: dict[str, asyncio.Task] = {}

    async def send(self, obj):
        if not self.ws.closed:
            await self.ws.send_str(json.dumps(obj, ensure_ascii=False))

    def stop(self, name):
        t = self.tasks.pop(name, None)
        if t:
            t.cancel()

    def stop_all(self):
        for name in list(self.tasks):
            self.stop(name)


class Hub:
    def __init__(self):
        self.clients: set[Client] = set()

    async def broadcast(self, ev, payload):
        for c in list(self.clients):
            try:
                await c.send({"ev": ev, "p": payload})
            except Exception:
                pass


# ───────────────────────── servidor ─────────────────────────

class Server:
    def __init__(self, args):
        self.args = args
        self.dev = args.dev
        SUDO.dev = self.dev
        self.hub = Hub()
        conf = Path(args.config_dir).expanduser()
        cache = Path(args.cache_dir).expanduser()
        conf.mkdir(parents=True, exist_ok=True)
        tok_file = conf / "token"
        if self.dev:
            self.token = "dev"
        else:
            if not tok_file.exists():
                tok_file.write_text(secrets.token_urlsafe(18))
                os.chmod(tok_file, 0o600)
            self.token = tok_file.read_text().strip()
        dev_reg = Path(args.dev_registry) if args.dev_registry else None
        self.registry = Registry(cache, dev_reg)
        self.registry.load_cached()
        self.system = System(self.dev)
        self.apps = Apps(self.dev, self.registry, self.hub)
        self.stats = Stats(cache, self.registry, self.dev)
        shots = sorted(Path(args.dev_pool).glob("*/screenshots/*.png"))[:40:7] if args.dev_pool else []
        self.screen = Screen(self.dev, shots)
        self.keyboard = Keyboard(self.dev)
        fs_root = Path(args.files_root).expanduser()
        if self.dev:
            fs_root = Path("/tmp/cpzd-dev-home")
            if not fs_root.exists():
                (fs_root / "capturas").mkdir(parents=True)
                (fs_root / "apps").mkdir()
                (fs_root / "notas.txt").write_text("Olá do CPZ!\n")
                (fs_root / "capturas" / "sub-ghz-433.cu8").write_bytes(os.urandom(48000))
        self.files = Files(fs_root)
        self.cpz_muted = False
        self.urc = UrcBridge(self.dev)
        self.web_dir = Path(args.web).resolve()
        self.static = StaticFiles(self.web_dir)
        self.dev_static = StaticFiles(Path(args.dev_pool)) if args.dev_pool else None

    # ── autenticação ──

    # ── autenticação ──
    def authed(self, req) -> bool:
        t = req.header("x-cpz-token") or req.query.get("t", "")
        return secrets.compare_digest(t, self.token)

    async def rpc(self, c: Client, m: str, p: dict):
        if m == "sys.info":
            return await self.system.info()
        if m == "sys.watch":
            c.stop("sys.watch")
            if p.get("on"):
                c.tasks["sys.watch"] = asyncio.create_task(self._watch_sys(c, float(p.get("every", 2))))
            return True
        if m == "sys.restart_launcher":
            return await restart_launcher(self.dev)
        if m in ("sys.reboot", "sys.poweroff"):
            action = {"sys.reboot": "reboot", "sys.poweroff": "poweroff"}[m]
            await SUDO.ensure(p.get("sudo_pw"))
            if self.dev:
                return True
            code, out, err = await run(action, sudo=True, timeout=30)
            if code != 0:
                raise RpcError((err or out).strip() or "falhou")
            return True

        if m == "store.stats":
            return self.stats.summary()
        if m == "store.refresh":
            ok = await self.registry.refresh(force=True)
            return {"ok": ok, "apps": len(self.registry.by_pkg)}

        if m == "apps.list":
            return await self.apps.list()
        if m == "apps.install":
            await SUDO.ensure(p.get("sudo_pw"))
            asyncio.create_task(self._safe(self.apps.install(p.get("package"))))
            return "started"
        if m == "apps.remove":
            await SUDO.ensure(p.get("sudo_pw"))
            return await self.apps.remove(p.get("package"))

        if m == "screen.start":
            c.stop("screen")
            fps = max(1, min(30, int(p.get("fps", 15))))
            c.tasks["screen"] = asyncio.create_task(self._stream_screen(c, fps))
            return {"w": self.screen.w, "h": self.screen.h}
        if m == "screen.stop":
            c.stop("screen")
            return True
        if m == "input.events":
            return self.keyboard.events(p.get("ev"))

        if m == "fs.list":
            return self.files.list(p.get("path", ""))
        if m == "fs.mkdir":
            return self.files.mkdir(p.get("path", ""))
        if m == "fs.rm":
            return self.files.remove(p.get("path", ""))
        if m == "fs.rename":
            return self.files.rename(p.get("path", ""), p.get("name", ""))

        if m.startswith("urc."):
            return await self._urc(m, p)

        if m == "audio.start":
            rate = 24000 if int(p.get("rate", 48000)) <= 24000 else 48000
            ch = 1 if int(p.get("ch", 2)) == 1 else 2
            c.stop("audio")
            c.tasks["audio"] = asyncio.create_task(self._stream_audio(c, rate, ch))
            return {"rate": rate, "ch": ch, "muted": self.cpz_muted}
        if m == "audio.stop":
            c.stop("audio")
            await self._unmute_if_idle(c)
            return True
        if m == "audio.mute":
            return await self.audio_mute(bool(p.get("on")))

        if m == "logs.start":
            c.stop("logs")
            c.tasks["logs"] = asyncio.create_task(self._stream_logs(c, p.get("unit") or ""))
            return True
        if m == "logs.stop":
            c.stop("logs")
            return True

        if m == "net.scan":
            return await self._net_scan(bool(p.get("rescan")))
        if m == "net.connect":
            ssid, pw = str(p.get("ssid", "")), str(p.get("password", ""))
            if not ssid:
                raise RpcError("falta o nome da rede")
            await SUDO.ensure(p.get("sudo_pw"))
            if self.dev:
                await asyncio.sleep(1)
                return True
            code, out, err = await run("wifi-connect", ssid, pw, sudo=True, timeout=60)
            if code != 0:
                raise RpcError((err or out).strip() or "não foi possível ligar")
            self.system._wifi_cache = (0.0, None)
            return True
        raise RpcError(f"método desconhecido: {m}")

    async def _safe(self, coro):
        try:
            await coro
        except Exception as e:
            log.info("tarefa falhou: %s", e)

    async def _watch_sys(self, c: Client, every: float):
        while True:
            await c.send({"ev": "sys.info", "p": await self.system.info()})
            await asyncio.sleep(max(1.0, every))

    async def _stream_screen(self, c: Client, fps: int):
        last = None
        head = self.screen.header()
        loop = asyncio.get_running_loop()
        try:
            while not c.ws.closed:
                t0 = time.time()
                frame = await loop.run_in_executor(None, self.screen.grab)
                if frame != last:
                    last = frame
                    data = await loop.run_in_executor(None, zlib.compress, frame, 1)
                    await c.ws.send_bytes(head + data)
                await asyncio.sleep(max(0.0, 1 / fps - (time.time() - t0)))
        except asyncio.CancelledError:
            pass
        except Exception as e:
            await c.send({"ev": "screen.error", "p": {"msg": str(e)}})

    async def _urc(self, m, p):
        if m == "urc.status":
            installed = any(x["package"] == "urc" for x in await self.apps.installed())
            return await self.urc.status(installed)
        if m == "urc.register":
            return await self.urc.register(str(p.get("nick", "")))
        if m == "urc.rooms":
            return await self.urc.rooms()
        if m == "urc.poll":
            return await self.urc.poll(str(p.get("room", "")), int(p.get("last_id") or 0), bool(p.get("peek")))
        if m == "urc.send":
            return await self.urc.send(str(p.get("room", "")), str(p.get("msg", "")))
        raise RpcError(f"método desconhecido: {m}")

    # ── som: captura a saída do PipeWire (monitor) e envia PCM s16le ──
    def _user_env(self):
        uid = os.getuid()
        return {"XDG_RUNTIME_DIR": f"/run/user/{uid}", "DBUS_SESSION_BUS_ADDRESS": f"unix:path=/run/user/{uid}/bus"}

    async def audio_mute(self, on: bool):
        if self.dev:
            return on
        code, out, err = await run("wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "1" if on else "0",
                                   env=self._user_env(), timeout=5)
        if code != 0:
            raise RpcError((err or out).strip() or "não consegui silenciar")
        self.cpz_muted = on
        return on

    async def _unmute_if_idle(self, c: Client):
        """Volta a ligar a coluna do CPZ quando já ninguém está a ouvir no PC/telemóvel."""
        if self.cpz_muted and not any("audio" in cl.tasks for cl in self.hub.clients if cl is not c):
            try:
                await self.audio_mute(False)
            except Exception:
                pass

    async def _stream_audio(self, c: Client, rate: int, ch: int):
        head = struct.pack("<BBI", 2, ch, rate)
        frame = 2 * ch
        chunk = int(rate * 0.04) * frame          # ~40 ms por mensagem
        if self.dev:
            # tom de teste: notas curtas para validar o caminho do som
            try:
                n, notes = 0, (440, 554, 659, 880)
                while not c.ws.closed:
                    f = notes[(n // 12) % 4]
                    samples = int(rate * 0.04)
                    buf = bytearray()
                    for i in range(samples):
                        tt = (n * samples + i) / rate
                        v = int(6000 * math.sin(2 * math.pi * f * tt) * (1 if (n % 12) < 8 else 0))
                        buf += struct.pack("<h", v) * ch
                    await c.ws.send_bytes(head + bytes(buf))
                    n += 1
                    await asyncio.sleep(0.04)
            except asyncio.CancelledError:
                pass
            return
        cmds = [
            ["pw-record", "-P", "{ stream.capture.sink=true }", "--format", "s16", "--rate", str(rate),
             "--channels", str(ch), "--latency", "20ms", "-"],
            ["parec", "--device=@DEFAULT_MONITOR@", "--format=s16le", f"--rate={rate}", f"--channels={ch}",
             "--latency-msec=20", "--raw"],
        ]
        proc = None
        try:
            for cmd in cmds:
                if not shutil.which(cmd[0]):
                    continue
                proc = await asyncio.create_subprocess_exec(*cmd, stdout=asyncio.subprocess.PIPE,
                                                            stderr=asyncio.subprocess.DEVNULL,
                                                            env={**os.environ, **self._user_env()})
                try:
                    first = await asyncio.wait_for(proc.stdout.read(chunk), 3)
                except asyncio.TimeoutError:
                    first = b""
                if first:
                    break
                proc.kill()
                proc = None
            if proc is None:
                await c.send({"ev": "audio.error", "p": {"msg": "não consegui captar o som (PipeWire)"}})
                return
            buf = first
            if buf[:4] == b"RIFF":                 # pw-record a escrever WAV: salta o cabeçalho
                while b"data" not in buf[:4096]:
                    more = await proc.stdout.read(chunk)
                    if not more:
                        return
                    buf += more
                i = buf.index(b"data")
                buf = buf[i + 8:]
            while not c.ws.closed:
                usable = len(buf) - len(buf) % frame
                if usable:
                    await c.ws.send_bytes(head + buf[:usable])
                    buf = buf[usable:]
                more = await proc.stdout.read(chunk)
                if not more:
                    break
                buf += more
        except asyncio.CancelledError:
            pass
        finally:
            if proc and proc.returncode is None:
                proc.kill()

    async def _stream_logs(self, c: Client, unit: str):
        if self.dev:
            units = ["APPLaunch", "cpzd", "kernel", "NetworkManager"]
            msgs = ["ligação Wi-Fi estável", "app iniciada", "frame enviado", "bateria a 78%",
                    "pedido RPC apps.list", "a ler /dev/input/event3"]
            try:
                n = 0
                while True:
                    n += 1
                    ts = time.strftime("%Y-%m-%dT%H:%M:%S")
                    lines = [f"{ts} CardputerZ {unit or random.choice(units)}[{400 + n}]: {random.choice(msgs)}"
                             for _ in range(random.randint(1, 3))]
                    await c.send({"ev": "logs.lines", "p": {"lines": lines}})
                    await asyncio.sleep(0.8)
            except asyncio.CancelledError:
                return
        cmd = ["journalctl", "-f", "-n", "200", "-o", "short-iso", "--no-pager"]
        if unit:
            if not re.match(r"^[A-Za-z0-9@._\-]+$", unit):
                return
            cmd += ["-u", unit]
        proc = await asyncio.create_subprocess_exec(*cmd, stdout=asyncio.subprocess.PIPE,
                                                    stderr=asyncio.subprocess.STDOUT)
        buf: list[str] = []
        flusher = None
        try:
            async def flush_loop():
                while True:
                    await asyncio.sleep(0.25)
                    if buf:
                        lines = buf[:]
                        buf.clear()
                        await c.send({"ev": "logs.lines", "p": {"lines": lines}})
            flusher = asyncio.create_task(flush_loop())
            while True:
                line = await proc.stdout.readline()
                if not line:
                    break
                buf.append(line.decode(errors="replace").rstrip())
        except asyncio.CancelledError:
            pass
        finally:
            if flusher:
                flusher.cancel()
            if proc.returncode is None:
                proc.kill()

    async def _net_scan(self, rescan: bool):
        if self.dev:
            await asyncio.sleep(0.6)
            return [{"ssid": "MEO-Casa", "signal": 72, "security": "WPA2", "active": True},
                    {"ssid": "NOS-5G-Vizinho", "signal": 48, "security": "WPA2", "active": False},
                    {"ssid": "Oficina", "signal": 31, "security": "WPA3", "active": False},
                    {"ssid": "Café Central", "signal": 22, "security": "", "active": False}]
        if rescan:
            await run("nmcli", "dev", "wifi", "rescan", timeout=20)
        code, out, err = await run("nmcli", "-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "dev", "wifi", "list",
                                   timeout=20)
        if code != 0:
            raise RpcError(err.strip() or "nmcli falhou")
        nets: dict[str, dict] = {}
        for line in out.splitlines():
            p = split_nmcli(line)
            if len(p) < 4 or not p[1]:
                continue
            sig = int(p[2]) if p[2].isdigit() else 0
            cur = nets.get(p[1])
            item = {"ssid": p[1], "signal": sig, "security": p[3], "active": p[0] == "*"}
            if not cur or sig > cur["signal"] or item["active"]:
                nets[p[1]] = item
        return sorted(nets.values(), key=lambda n: (not n["active"], -n["signal"]))

    # ── handlers HTTP ──

    # ── HTTP ──
    async def handle(self, req):
        path = req.path
        if path == "/ws":
            return await self.h_ws(req)
        if path.startswith("/api/"):
            if path == "/api/info":
                return json_response({"name": "BlackLight", "version": VERSION, "dev": self.dev,
                                      "hostname": "CardputerZ" if self.dev else socket.gethostname()})
            if not self.authed(req):
                return json_response({"error": "token inválido"}, 401)
            if path == "/api/ping":
                return json_response({"ok": True})
            if path == "/api/registry":
                return await self.h_registry(req)
            if path == "/api/qr.svg":
                return self.h_qr(req)
            if path == "/api/fs/get":
                return self.h_fs_get(req)
            if path == "/api/fs/put" and req.method == "PUT":
                return await self.h_fs_put(req)
            return json_response({"error": "não existe"}, 404)
        if req.method not in ("GET", "HEAD"):
            return Response(405, "método não suportado")
        if self.dev and self.args.dev_pool and path.startswith("/dev-pool/"):
            r = self.dev_static.response(req, path[len("/dev-pool/"):])
            return r or Response(404, "não encontrado")
        r = self.static.response(req, "index.html" if path == "/" else path)
        return r or Response(404, "não encontrado")

    async def h_ws(self, req):
        if not self.authed(req):
            return json_response({"error": "token inválido"}, 401)
        accept = websocket_accept(req)
        if not accept:
            return Response(400, "WebSocket esperado")
        req.writer.write(accept)
        await req.writer.drain()
        ws = WebSocket(req.reader, req.writer)
        c = Client(ws)
        self.hub.clients.add(c)
        await c.send({"ev": "hello", "p": {"cpzd": VERSION, "dev": self.dev}})

        async def heartbeat():
            while not ws.closed:
                await asyncio.sleep(20)
                await ws.ping()
        hb = asyncio.create_task(heartbeat())
        try:
            while True:
                msg = await ws.receive()
                if msg is None:
                    break
                op, data = msg
                if op != 0x1:
                    continue
                try:
                    payload = json.loads(data)
                except ValueError:
                    continue
                asyncio.create_task(self._answer(c, payload))
        finally:
            hb.cancel()
            had_audio = "audio" in c.tasks
            c.stop_all()
            if had_audio:
                await self._unmute_if_idle(c)
            self.hub.clients.discard(c)
            await ws.close()
        return Handled

    async def _answer(self, c: Client, req: dict):
        rid = req.get("id")
        try:
            r = await self.rpc(c, str(req.get("m", "")), req.get("p") or {})
            await c.send({"id": rid, "ok": True, "r": r})
        except RpcError as e:
            await c.send({"id": rid, "ok": False, "err": str(e)})
        except Exception as e:
            log.exception("erro no método %s", req.get("m"))
            await c.send({"id": rid, "ok": False, "err": f"erro interno: {e}"})

    async def h_registry(self, req):
        if not self.registry.data:
            await self.registry.refresh()
        else:
            asyncio.create_task(self.registry.refresh())
        if not self.registry.data:
            return json_response({"error": "loja indisponível (sem internet?)"}, 503)
        if req.header("if-none-match") == self.registry.etag:
            return Response(304, b"", headers={"ETag": self.registry.etag})
        return Response(200, self.registry.data, "application/json; charset=utf-8",
                        {"ETag": self.registry.etag, "Cache-Control": "no-cache"}, compress=True)

    def h_qr(self, req):
        from qrcodegen import QrCode
        data = req.query.get("data", "")[:600]
        qr = QrCode.encode_text(data, QrCode.Ecc.LOW)
        n, b = qr.get_size(), 2
        parts = [f"M{x + b},{y + b}h1v1h-1z" for y in range(n) for x in range(n) if qr.get_module(x, y)]
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {n + 2 * b} {n + 2 * b}" shape-rendering="crispEdges">'
               f'<rect width="100%" height="100%" fill="#fff"/><path d="{"".join(parts)}" fill="#000"/></svg>')
        return Response(200, svg, "image/svg+xml", {"Cache-Control": "no-store"})

    def h_fs_get(self, req):
        try:
            p = self.files.resolve(req.query.get("path", ""))
        except RpcError as e:
            return Response(403, str(e))
        if not p.is_file():
            return Response(404, "não encontrado")
        name = p.name.replace('"', "")
        return FileResponse(p, {"Content-Disposition": f'attachment; filename="{name}"'})

    async def h_fs_put(self, req):
        try:
            folder = self.files.resolve(req.query.get("path", ""))
        except RpcError as e:
            return Response(403, str(e))
        name = Path(req.query.get("name", "")).name
        if not folder.is_dir() or name in ("", ".", ".."):
            return Response(400, "pasta ou nome inválido")
        left = req.length
        tmp = folder / f".{name}.part"
        try:
            with open(tmp, "wb") as f:
                while left > 0:
                    chunk = await req.reader.read(min(256 * 1024, left))
                    if not chunk:
                        raise ConnectionError("upload interrompido")
                    f.write(chunk)
                    left -= len(chunk)
            tmp.replace(folder / name)
        finally:
            tmp.unlink(missing_ok=True)
        mark_body_read(req)
        return json_response({"saved": [name]})

    async def start(self):
        srv = await serve(self.handle, self.args.host, self.args.port)
        asyncio.create_task(self.registry.refresh())
        asyncio.create_task(self.stats.loop())
        log.info("BlackLight (cpzd %s) em http://%s:%d", VERSION, self.args.host, self.args.port)
        async with srv:
            await srv.serve_forever()


def print_qr(text):
    from qrcodegen import QrCode
    qr = QrCode.encode_text(text, QrCode.Ecc.LOW)
    n = qr.get_size()
    # dois módulos por carácter na vertical (meios-blocos), com margem
    rng = range(-1, n + 1)
    lines = []
    for y in range(-1, n + 1, 2):
        row = ""
        for x in rng:
            top = qr.get_module(x, y) if 0 <= x < n and 0 <= y < n else False
            bot = qr.get_module(x, y + 1) if 0 <= x < n and 0 <= y + 1 < n else False
            row += {(False, False): "█", (True, False): "▄", (False, True): "▀", (True, True): " "}[(top, bot)]
        lines.append(row)
    print("\n".join(lines))


def main():
    here = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(description="cpzd — servidor do BlackLight")
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=None)
    ap.add_argument("--web", default=str(here.parent / "web"))
    ap.add_argument("--config-dir", default="~/.config/cpzd")
    ap.add_argument("--cache-dir", default="~/.cache/cpzd")
    ap.add_argument("--files-root", default="~")
    ap.add_argument("--dev", action="store_true", help="modo de desenvolvimento (tudo simulado)")
    ap.add_argument("--dev-registry", help="registry.json local (modo dev)")
    ap.add_argument("--dev-pool", help="pasta pool/main local para ícones e screenshots (modo dev)")
    ap.add_argument("--print-url", action="store_true", help="mostra o endereço com token e sai")
    ap.add_argument("--qr", action="store_true", help="com --print-url, desenha também o QR no terminal")
    ap.add_argument("--restart-launcher", action="store_true", help="reinicia o APPLaunch e sai")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args()
    if args.port is None:
        try:
            args.port = int(Path("/etc/blacklight/port").read_text().strip())
        except (OSError, ValueError):
            args.port = 8780
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s")
    if args.restart_launcher:
        try:
            print("launcher reiniciado:", asyncio.run(restart_launcher()))
        except RpcError as e:
            print("não reiniciei o launcher:", e)
        return
    if args.print_url:
        conf = Path(args.config_dir).expanduser()
        conf.mkdir(parents=True, exist_ok=True)
        tok = conf / "token"
        if not tok.exists():
            tok.write_text(secrets.token_urlsafe(18))
            os.chmod(tok, 0o600)
        ip = System._ip() or socket.gethostname()
        url = f"http://{ip}:{args.port}/#t={tok.read_text().strip()}"
        if args.qr:
            print_qr(url)
        print(url)
        return
    srv = Server(args)
    try:
        asyncio.run(srv.start())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
