// Terminal remoto: um shell real no CPZ (como entrar por SSH), com resultado que se pode copiar.
// Usa o xterm.js (MIT), guardado em web/vendor para funcionar sem internet.
import { t } from '../i18n.js';
import { h, ic, clear, toast, dialog, confirmDialog, copyText } from '../util.js';
import { S } from '../state.js';

let assets = null;
function loadAssets() {
  if (assets) return assets;
  const script = (src) => new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = src; s.onload = ok; s.onerror = () => fail(new Error(`${src}: falhou a carregar`));
    document.head.append(s);
  });
  if (!document.querySelector('link[data-xterm]')) {
    document.head.append(h('link', { rel: 'stylesheet', href: 'vendor/xterm.css', 'data-xterm': '1' }));
  }
  assets = (async () => {
    if (!window.Terminal) await script('vendor/xterm.js');
    if (!window.FitAddon) await script('vendor/xterm-addon-fit.js');
  })().catch((e) => { assets = null; throw e; });
  return assets;
}

const b64bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export function render(root, { layout }) {
  const mobile = layout === 'mobile';
  let disposed = false;
  let cleanupUI = () => {};

  async function gate() {
    cleanupUI(); cleanupUI = () => {};
    clear(root).append(h('div', { class: 'page' }, h('p', { class: 'muted' }, t('A carregar…'))));
    let st;
    try { st = await S.api.call('term.status'); }
    catch (e) { clear(root).append(h('div', { class: 'page' }, h('p', { class: 'muted' }, e.message))); return; }
    if (disposed) return;
    if (!st.enabled) return offCard();
    try { await loadAssets(); } catch (e) { clear(root).append(h('div', { class: 'page' }, h('p', { class: 'muted' }, e.message))); return; }
    if (disposed) return;
    cleanupUI = terminalUI();
  }

  // ── desativado por omissão: dá acesso total ao CPZ, por isso pede confirmação ──
  function offCard() {
    const go = async () => {
      const ok = await confirmDialog(t('Ativar o terminal?'),
        t('Quem tiver o código do BlackLight passa a poder correr comandos no CPZ, como se entrasse por SSH. Ativa só se for isso que queres. Podes desativar quando quiseres.'),
        t('Ativar'));
      if (!ok) return;
      try { await S.api.call('term.enable', { on: true }); gate(); } catch (e) { toast(e.message, 'error'); }
    };
    clear(root).append(h('div', { class: 'page' }, h('div', { class: 'ext-gate' },
      h('div', { class: 'ext-gate-text' },
        h('span', { class: 'eyebrow' }, t('Terminal')),
        h('h1', null, t('Terminal')),
        h('p', null, t('Corre comandos no CPZ a partir do telemóvel ou do PC, como no SSH, e copia o resultado.')),
        h('ul', { class: 'ext-points' },
          h('li', null, ic('check', 16), t('Resultado que se copia com um toque')),
          h('li', null, ic('check', 16), t('Teclas que faltam no telemóvel: Esc, Tab, Ctrl e setas')),
          h('li', null, ic('check', 16), t('A sessão continua se o telemóvel adormecer'))),
        h('p', { class: 'muted small' }, t('Está desativado até o ativares: dá acesso total ao CPZ.')),
        h('div', { class: 'row gap' }, h('button', { class: 'btn primary btn-lg', onclick: go }, ic('terminal', 18), t('Ativar terminal')))))));
  }

  function terminalUI() {
    const Term = window.Terminal;
    const fitAddon = new window.FitAddon.FitAddon();
    let fontSize = Number(localStorage.getItem('cpz.term.font')) || (mobile ? 12 : 14);
    let sid = localStorage.getItem('cpz.term.sid') || null;
    let ctrl = false, ended = false;
    const offs = [];

    const host = h('div', { class: 'term-wrap' });
    const term = new Term({
      fontSize, scrollback: 5000, cursorBlink: true, allowProposedApi: true,
      fontFamily: 'ui-monospace, "Cascadia Code", "JetBrains Mono", Menlo, Consolas, monospace',
      theme: { background: '#0d0b12', foreground: '#e8e4f4', cursor: '#c9ff5c', selectionBackground: 'rgba(143,107,255,.5)' },
    });
    term.loadAddon(fitAddon);

    const send = (d) => { if (sid && !ended) S.api.notify('term.in', { id: sid, d }); };
    term.onData((d) => {
      if (ctrl && d.length === 1) {
        const c = d.toUpperCase().charCodeAt(0);
        if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64);
        setCtrl(false);
      }
      send(d);
    });
    term.onResize(({ cols, rows }) => { if (sid && !ended) S.api.notify('term.resize', { id: sid, cols, rows }); });

    // ── ligação à sessão (e volta a ligar se a rede cair) ──
    async function attach() {
      if (disposed) return;
      try {
        const r = await S.api.call('term.open', { id: sid, cols: term.cols, rows: term.rows });
        sid = r.id; ended = false;
        localStorage.setItem('cpz.term.sid', sid);
        newBtn.hidden = true;
        if (r.replay) { term.reset(); term.write(b64bytes(r.replay)); }
      } catch (e) {
        if (/desativado/.test(e.message)) { gate(); return; }
        term.write(`\r\n\x1b[31m${e.message}\x1b[0m\r\n`);
      }
    }
    offs.push(S.api.on('term.out', (p) => { if (p.id === sid) term.write(b64bytes(p.d)); }));
    offs.push(S.api.on('term.exit', (p) => {
      if (p.id !== sid) return;
      ended = true; sid = null; localStorage.removeItem('cpz.term.sid');
      term.write(`\r\n\x1b[33m[${t('Sessão terminada')}]\x1b[0m\r\n`);
      newBtn.hidden = false;
    }));
    const onState = (e) => { if (e.detail === 'online' && !ended) attach(); };
    S.api.addEventListener('state', onState);
    offs.push(() => S.api.removeEventListener('state', onState));

    // ── copiar o resultado ──
    function bufferText(max = 3000) {
      const b = term.buffer.active, lines = [];
      for (let i = Math.max(0, b.length - max); i < b.length; i++) {
        const ln = b.getLine(i);
        if (!ln) continue;
        const txt = ln.translateToString(true);
        if (ln.isWrapped && lines.length) lines[lines.length - 1] += txt; else lines.push(txt);
      }
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      return lines.join('\n');
    }
    async function copy() {
      const text = term.hasSelection() ? term.getSelection() : bufferText();
      if (!text) { toast(t('Não há nada para copiar.'), 'error'); return; }
      await copyText(text);
      toast(term.hasSelection() ? t('Seleção copiada.') : t('Copiado tudo ({n} linhas).', { n: text.split('\n').length }), 'ok');
      term.clearSelection();
    }
    async function selectText() {
      const text = bufferText(500);
      const ta = h('textarea', { class: 'term-sel mono', readonly: true, rows: 14, spellcheck: false, 'aria-label': t('Texto do terminal') });
      ta.value = text;
      const copyAll = await dialog({
        title: t('Texto do terminal'),
        body: h('div', null, h('p', { class: 'muted small' }, t('Seleciona o que queres (toca e mantém) ou copia tudo.')), ta),
        actions: [{ label: t('Fechar'), value: false }, { label: t('Copiar tudo'), kind: 'primary', value: true }],
      });
      if (copyAll) { await copyText(text); toast(t('Copiado tudo ({n} linhas).', { n: text.split('\n').length }), 'ok'); }
    }
    async function pasteIn() {
      let text = '';
      if (navigator.clipboard?.readText) { try { text = await navigator.clipboard.readText(); } catch { /* cai para a caixa */ } }
      if (!text) {
        const ta = h('textarea', { class: 'term-sel mono', rows: 6, spellcheck: false, placeholder: t('Cola aqui o texto a enviar ao terminal') });
        const ok = await dialog({ title: t('Colar no terminal'), body: ta,
          actions: [{ label: t('Cancelar'), value: false }, { label: t('Enviar'), kind: 'primary', value: true }] });
        if (!ok) return;
        text = ta.value;
      }
      if (text) term.paste(text);
      term.focus();
    }

    // ── barra de teclas (o telemóvel não tem Esc, Tab, Ctrl nem setas) ──
    const ctrlBtn = h('button', { class: 'term-key', type: 'button' }, 'Ctrl');
    function setCtrl(v) { ctrl = v; ctrlBtn.classList.toggle('on', v); }
    const keyBtn = (label, seq, title) => {
      const b = h('button', { class: 'term-key', type: 'button', title: title || label }, label);
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); send(seq); });   // não tira o foco ao teclado
      return b;
    };
    ctrlBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); setCtrl(!ctrl); });
    const keys = h('div', { class: 'term-keys' },
      keyBtn('Esc', '\x1b'), keyBtn('Tab', '\t'), ctrlBtn,
      keyBtn('↑', '\x1b[A'), keyBtn('↓', '\x1b[B'), keyBtn('←', '\x1b[D'), keyBtn('→', '\x1b[C'),
      keyBtn('Home', '\x1b[H'), keyBtn('End', '\x1b[F'),
      keyBtn('|', '|'), keyBtn('~', '~'), keyBtn('/', '/'), keyBtn('-', '-'), keyBtn('Ctrl+C', '\x03', t('Interromper (Ctrl+C)')), keyBtn('Ctrl+D', '\x04'));

    // ── barra de ferramentas ──
    const tb = (icon, label, fn, cls = '', short = null) => {
      const b = h('button', { class: `btn ${cls}`, type: 'button', title: label, 'aria-label': label }, ic(icon, 17), short === null ? (mobile ? '' : label) : (mobile ? short : label));
      b.addEventListener('pointerdown', (e) => e.preventDefault());   // mantém o teclado aberto
      b.addEventListener('click', fn);
      return b;
    };
    const txt = (label, title, fn) => {
      const b = h('button', { class: 'btn term-font', type: 'button', title, 'aria-label': title }, label);
      b.addEventListener('pointerdown', (e) => e.preventDefault());
      b.addEventListener('click', fn);
      return b;
    };
    const newBtn = h('button', { class: 'btn primary', hidden: true, onclick: () => { sid = null; ended = false; term.reset(); attach(); } }, ic('plus', 17), t('Nova sessão'));
    const font = (d) => { fontSize = Math.max(9, Math.min(24, fontSize + d)); term.options.fontSize = fontSize; localStorage.setItem('cpz.term.font', fontSize); fitAddon.fit(); };
    const off = async () => {
      if (!(await confirmDialog(t('Desativar o terminal?'), t('A sessão aberta é terminada. Podes voltar a ativar quando quiseres.'), t('Desativar'), true))) return;
      try { await S.api.call('term.enable', { on: false }); localStorage.removeItem('cpz.term.sid'); gate(); } catch (e) { toast(e.message, 'error'); }
    };
    const tools = h('div', { class: 'term-tools' },
      tb('copy', t('Copiar'), copy, 'primary', t('Copiar')),
      tb('pen', t('Selecionar texto'), selectText, '', t('Selecionar')),
      tb('upload', t('Colar'), pasteIn, '', t('Colar')),
      txt('A−', t('Letra mais pequena'), () => font(-1)), txt('A+', t('Letra maior'), () => font(1)),
      newBtn,
      h('span', { class: 'spacer' }),
      tb('power', t('Desativar terminal'), off, 'ghost'));

    const page = h('div', { class: `page term-page ${mobile ? 'term-m' : ''}` }, tools, host, keys);
    clear(root).append(page);
    term.open(host);

    // encaixa o terminal no espaço (e acompanha o teclado do telemóvel)
    const layoutNow = () => {
      if (disposed) return;
      const vv = window.visualViewport;
      if (mobile && vv && vv.height < innerHeight * 0.8) {
        page.style.height = `${Math.round(vv.height - 57 - 4)}px`;      // teclado aberto: a barra de baixo fica tapada
        window.scrollTo(0, 0);
      } else page.style.height = '';
      try { fitAddon.fit(); } catch { /* ainda sem tamanho */ }
    };
    const ro = new ResizeObserver(layoutNow); ro.observe(host);
    addEventListener('resize', layoutNow);
    window.visualViewport?.addEventListener('resize', layoutNow);
    requestAnimationFrame(() => { layoutNow(); if (S.api.state === 'online') attach(); if (!mobile) term.focus(); });
    host.addEventListener('click', () => term.focus());

    return () => {
      ro.disconnect();
      removeEventListener('resize', layoutNow);
      window.visualViewport?.removeEventListener('resize', layoutNow);
      offs.forEach((f) => f());
      term.dispose();                       // a sessão continua no CPZ (volta com o histórico)
    };
  }

  gate();
  return () => { disposed = true; cleanupUI(); };
}
