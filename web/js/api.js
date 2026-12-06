// Cliente da API do cpzd: RPC sobre WebSocket com religação automática.
export class Api extends EventTarget {
  constructor(base, token) {
    super();
    this.base = base;           // ex.: http://192.168.1.228:8765
    this.token = token;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.state = 'offline';     // offline | connecting | online | unauthorized
    this.retry = 0;
    this.wanted = new Map();    // subscrições a repor depois de religar
  }

  get wsUrl() {
    const u = new URL(this.base);
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
    u.pathname = '/ws';
    u.search = `?t=${encodeURIComponent(this.token)}`;
    return u.toString();
  }

  url(path, params = {}) {
    const u = new URL(path, this.base);
    u.searchParams.set('t', this.token);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    return u.toString();
  }

  setState(s) {
    if (this.state === s) return;
    this.state = s;
    this.dispatchEvent(new CustomEvent('state', { detail: s }));
  }

  async connect() {
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    this.setState('connecting');
    // Verifica o token antes (um 401 no WebSocket não é visível no browser)
    try {
      const r = await fetch(this.url('/api/ping'), { cache: 'no-store' });
      if (r.status === 401) { this.setState('unauthorized'); return; }
    } catch { /* sem rede: tenta o WebSocket na mesma */ }
    const ws = new WebSocket(this.wsUrl);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.setState('online');
      for (const [m, p] of this.wanted) this.call(m, p).catch(() => {});
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') { this.emit('binary', e.data); return; }
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        msg.ok ? resolve(msg.r) : reject(new Error(msg.err || 'erro'));
      } else if (msg.ev) {
        this.emit(msg.ev, msg.p);
      }
    };
    ws.onclose = () => {
      for (const { reject, timer } of this.pending.values()) { clearTimeout(timer); reject(new Error('ligação perdida')); }
      this.pending.clear();
      if (this.state === 'unauthorized') return;
      this.setState('offline');
      const wait = Math.min(10000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), wait);
    };
  }

  call(m, p = {}, timeout = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) { reject(new Error('sem ligação ao CPZ')); return; }
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('o CPZ não respondeu')); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, m, p }));
    });
  }

  // Envio sem esperar resposta (teclas do terminal): mais leve do que call()
  notify(m, p = {}) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ m, p }));
  }

  // Subscrições que devem voltar a ser pedidas se a ligação cair
  keep(m, p) { this.wanted.set(m, p); return this.call(m, p).catch(() => {}); }
  drop(m, stopMethod, stopParams = {}) {
    this.wanted.delete(m);
    if (stopMethod && this.state === 'online') this.call(stopMethod, stopParams).catch(() => {});
  }

  on(ev, fn) {
    if (!this.handlers.has(ev)) this.handlers.set(ev, new Set());
    this.handlers.get(ev).add(fn);
    return () => this.handlers.get(ev)?.delete(fn);
  }

  emit(ev, p) {
    for (const fn of this.handlers.get(ev) || []) {
      try { fn(p); } catch (e) { console.error(e); }
    }
  }
}
