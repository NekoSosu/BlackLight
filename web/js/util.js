import { t, LANG } from './i18n.js';
import { icon } from './icons.js';

// Cria elementos DOM: h('div', {class: 'x', onclick: fn}, 'texto', outroNo)
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'style' && typeof v === 'object') {
        for (const [sk, sv] of Object.entries(v)) {
          if (sk.startsWith('--')) el.style.setProperty(sk, sv);
          else el.style[sk] = sv;
        }
      }
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const ic = (name, size, cls) => h('span', { class: 'icw', html: icon(name, size, cls) });

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }

export function fmtBytes(n) {
  if (n == null || isNaN(n)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${fmtNum(n, n < 10 && i ? 1 : 0)} ${u[i]}`;
}

export function fmtNum(n, digits = 0) {
  if (n == null || isNaN(n)) return '—';
  return new Intl.NumberFormat(LANG, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
}

export function fmtCompact(n) {
  if (n == null || isNaN(n)) return '—';
  return new Intl.NumberFormat(LANG, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

export function fmtUptime(s) {
  if (s == null) return '—';
  const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return t('{d} d {h} h', { d, h: hh });
  if (hh) return t('{h} h {m} min', { h: hh, m });
  return t('{m} min', { m });
}

const rtf = new Intl.RelativeTimeFormat(LANG, { numeric: 'auto' });
export function fmtAgo(iso) {
  const ms = Date.parse(iso);
  if (!ms) return '';
  const diff = (ms - Date.now()) / 1000;
  const steps = [[60, 'second'], [3600, 'minute'], [86400, 'hour'], [604800, 'day'], [2629800, 'week'], [31557600, 'month'], [Infinity, 'year']];
  const div = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2629800, year: 31557600 };
  for (const [lim, unit] of steps) {
    if (Math.abs(diff) < lim) return rtf.format(Math.round(diff / div[unit]), unit);
  }
  return '';
}

export function fmtDate(iso) {
  const ms = Date.parse(iso);
  return ms ? new Date(ms).toLocaleDateString(LANG, { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
}

export function norm(s) {
  return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// ── toasts ──
let toastBox;
// action opcional: { label, onClick } — um botão dentro do aviso
export function toast(msg, kind = 'info', ms = 3200, action = null) {
  if (!toastBox) { toastBox = h('div', { class: 'toasts', 'aria-live': 'polite' }); document.body.append(toastBox); }
  const names = { ok: 'check', error: 'x', info: 'bolt' };
  const t = h('div', { class: `toast toast-${kind}` }, ic(names[kind] || 'bolt', 18), h('span', null, msg),
    action ? h('button', { class: 'toast-act', onclick: () => { t.remove(); action.onClick(); } }, action.label) : null);
  if (action) ms = Math.max(ms, 9000);
  toastBox.append(t);
  requestAnimationFrame(() => t.classList.add('in'));
  setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 300); }, ms);
}

// ── diálogos ──
export function dialog({ title, body, actions }) {
  return new Promise((resolve) => {
    const close = (v) => { wrap.classList.remove('in'); setTimeout(() => wrap.remove(), 200); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    const box = h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true' },
      h('h3', null, title),
      body ? (body instanceof Node ? body : h('p', { class: 'muted' }, body)) : null,
      h('div', { class: 'dialog-actions' },
        actions.map((a) => h('button', { class: `btn ${a.kind || ''}`, onclick: () => close(a.value ?? true) }, a.label))));
    const wrap = h('div', { class: 'dialog-wrap', onclick: (e) => { if (e.target === wrap) close(null); } }, box);
    document.body.append(wrap);
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(() => { wrap.classList.add('in'); (box.querySelector('input') || box.querySelector('.btn.primary, .btn.danger'))?.focus(); });
  });
}

export function confirmDialog(title, body, okLabel = t('Confirmar'), danger = false) {
  return dialog({ title, body, actions: [{ label: t('Cancelar'), value: false }, { label: okLabel, kind: danger ? 'danger' : 'primary', value: true }] });
}

export async function promptDialog(title, label, value = '', okLabel = t('Guardar'), type = 'text') {
  const input = h('input', { class: 'input', type, value, 'aria-label': label });
  const body = h('label', { class: 'field' }, h('span', null, label), input);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') body.closest('.dialog').querySelector('.btn.primary').click(); });
  const ok = await dialog({ title, body, actions: [{ label: t('Cancelar'), value: false }, { label: okLabel, kind: 'primary', value: true }] });
  return ok ? input.value : null;
}

export function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
  return Promise.resolve();
}
