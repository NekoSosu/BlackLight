// Guardar capturas e gravações do ecrã: neste dispositivo, no CPZ (pasta BlackLight) ou nos dois.
import { t } from './i18n.js';
import { h, dialog, toast, fmtBytes } from './util.js';
import { S } from './state.js';

const KEY = 'cpz.saveTo';              // 'here' | 'cpz' | 'both' (escolha lembrada)
const CPZ_DIR = 'BlackLight';

export const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

function download(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function putToCpz(blob, name) {
  try { await S.api.call('fs.mkdir', { path: CPZ_DIR }); } catch { /* já existe */ }
  const r = await fetch(S.api.url('/api/fs/put', { path: CPZ_DIR, name }), { method: 'PUT', body: blob });
  if (!r.ok) throw new Error(`${r.status}`);
}

function ask(name, size) {
  let pick = 'here';
  const remember = h('input', { type: 'checkbox' });
  const opts = [
    ['here', t('Neste dispositivo'), t('Descarrega para o telemóvel ou PC onde estás.')],
    ['cpz', t('No CPZ'), t('Fica na pasta {dir}, na página Ficheiros.', { dir: CPZ_DIR })],
    ['both', t('Nos dois'), t('Descarrega e guarda uma cópia no CPZ.')],
  ];
  const rows = opts.map(([v, label, hint]) => {
    const r = h('input', { type: 'radio', name: 'save-to', value: v, checked: v === 'here', onchange: () => { pick = v; } });
    return h('label', { class: 'save-opt' }, r, h('span', null, h('strong', null, label), h('small', { class: 'muted' }, hint)));
  });
  const body = h('div', { class: 'stack' },
    h('p', { class: 'muted small mono' }, `${name} · ${fmtBytes(size)}`),
    h('div', { class: 'save-opts' }, rows),
    h('label', { class: 'save-remember muted small' }, remember, h('span', null, t('Lembrar a minha escolha'))));
  return dialog({ title: t('Onde guardar?'), body, actions: [{ label: t('Cancelar'), value: null }, { label: t('Guardar'), kind: 'primary', value: true }] })
    .then((ok) => {
      if (!ok) return null;
      if (remember.checked) localStorage.setItem(KEY, pick);
      return pick;
    });
}

// Devolve true se guardou
export async function saveOutput(blob, name) {
  let dest = localStorage.getItem(KEY);
  if (!['here', 'cpz', 'both'].includes(dest)) {
    dest = await ask(name, blob.size);
    if (!dest) return false;
  }
  const done = [];
  if (dest === 'here' || dest === 'both') { download(blob, name); done.push(t('neste dispositivo')); }
  if (dest === 'cpz' || dest === 'both') {
    try { await putToCpz(blob, name); done.push(t('no CPZ ({dir})', { dir: `${CPZ_DIR}/` })); }
    catch (e) { toast(t('Não consegui guardar no CPZ: {msg}', { msg: e.message }), 'error', 6000); if (!done.length) return false; }
  }
  const remembered = localStorage.getItem(KEY);
  toast(t('{name} guardado {where}', { name, where: done.join(' + ') }), 'ok', 4000,
    remembered ? { label: t('Mudar destino'), onClick: () => localStorage.removeItem(KEY) } : null);
  return true;
}

// Formatos de vídeo que este browser sabe gravar
export function videoMime() {
  const list = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
  return typeof MediaRecorder === 'undefined' ? null : list.find((m) => MediaRecorder.isTypeSupported(m)) || null;
}
