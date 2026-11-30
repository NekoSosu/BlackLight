import { t } from '../i18n.js';
import { h, ic, clear } from '../util.js';
import { S } from '../state.js';

const UNITS = [['', t('Sistema inteiro')], ['APPLaunch.service', t('APPLaunch (launcher)')], ['blacklight.service', t('BlackLight (esta app)')], ['NetworkManager.service', t('Rede')], ['bluetooth.service', 'Bluetooth']];
const MAX = 3000;

export function render(root, { layout }) {
  const mobile = layout === 'mobile';
  let unit = localStorage.getItem('cpz.logunit') || '';
  let paused = false, filter = '', follow = true;
  const lines = [];
  const out = h('div', { class: 'logs-out mono', role: 'log' });

  const lineEl = (ln) => {
    const cls = /error|fail|erro|falh/i.test(ln) ? 'l-err' : /warn|aviso/i.test(ln) ? 'l-warn' : '';
    const m = ln.match(/^(\S+)\s+(\S+)\s+([^:]+):\s?(.*)$/);
    return m ? h('div', { class: `l ${cls}` }, h('span', { class: 'l-ts' }, m[1].slice(11, 19)), h('span', { class: 'l-src' }, m[3]), h('span', { class: 'l-msg' }, m[4]))
      : h('div', { class: `l ${cls}` }, ln);
  };

  function add(newLines) {
    for (const ln of newLines) {
      lines.push(ln);
      if (paused) continue;
      if (filter && !ln.toLowerCase().includes(filter)) continue;
      out.append(lineEl(ln));
    }
    if (lines.length > MAX) lines.splice(0, lines.length - MAX);
    while (out.childElementCount > MAX) out.firstChild.remove();
    if (follow && !paused) out.scrollTop = out.scrollHeight;
  }

  function rerender() {
    clear(out);
    const f = lines.filter((t) => !filter || t.toLowerCase().includes(filter)).slice(-1000);
    out.append(...f.map(lineEl));
    out.scrollTop = out.scrollHeight;
  }

  out.addEventListener('scroll', () => { follow = out.scrollTop + out.clientHeight >= out.scrollHeight - 30; });
  const off = S.api.on('logs.lines', (p) => add(p.lines));
  const start = () => { lines.length = 0; clear(out); S.api.keep('logs.start', { unit }); };

  const sel = h('select', { class: 'input select', onchange: (e) => { unit = e.target.value; localStorage.setItem('cpz.logunit', unit); start(); } },
    UNITS.map(([v, l]) => h('option', { value: v, selected: v === unit }, l)));
  const filt = h('input', { class: 'input', type: 'search', placeholder: t('Filtrar…'), oninput: (e) => { filter = e.target.value.toLowerCase(); rerender(); } });
  const pauseBtn = h('button', { class: 'btn', onclick: () => { paused = !paused; pauseBtn.replaceChildren(ic(paused ? 'play' : 'pause', 16), paused ? t('Continuar') : t('Pausar')); if (!paused) rerender(); } }, ic('pause', 16), t('Pausar'));

  clear(root);
  root.append(h('div', { class: 'page logs-page' },
    h('div', { class: 'page-head row' },
      h('div', null, h('h1', null, 'Logs'), mobile ? null : h('p', { class: 'muted' }, t('Mensagens do sistema em direto (journalctl)'))),
      h('span', { class: 'spacer' })),
    h('div', { class: 'logs-tools' }, sel, filt, pauseBtn,
      h('button', { class: 'btn icon-btn', title: t('Limpar'), onclick: () => { lines.length = 0; clear(out); } }, ic('trash', 16))),
    out));
  start();
  return () => { off(); S.api.drop('logs.start', 'logs.stop'); };
}
