// Extensões do BlackLight: abas que dependem de outra app instalada no CPZ.
// A app continua a ser independente (fica no menu do launcher); se estiver
// instalada, ganha uma aba aqui. Se não estiver, a aba oferece a instalação.
import { t } from './i18n.js';
import { S, on, emit } from './state.js';

export const EXTENSIONS = [
  { id: 'chat', pkg: 'urc', label: () => t('Chat'), icon: 'chat', app: 'URC', load: () => import('./views/chat.js') },
  // Próximas: Sensorium (pkg 'sensorium') e Wavelength (pkg 'wavelength') quando estiverem na loja
];

// Uma extensão aparece se a app existir na loja ou já estiver instalada
export const visibleExtensions = () => EXTENSIONS.filter((e) => S.byPkg.has(e.pkg) || S.installed.has(e.pkg));
export const extById = (id) => EXTENSIONS.find((e) => e.id === id);

// ── não lidas do chat (corre em fundo enquanto o BlackLight está aberto) ──
export const chatState = {
  rooms: ['General', 'Hardware', 'Anarchy'],
  room: localStorage.getItem('cpz.urc.room') || 'General',
  msgs: {},        // sala -> mensagens
  lastId: {},      // sala -> maior id visto
  unread: {},      // sala -> n
  pmUnread: 0,
  nick: '',
  viewing: false,  // a aba Chat está aberta
};

export const totalUnread = () => Object.values(chatState.unread).reduce((a, b) => a + b, 0) + chatState.pmUnread;

let bgTimer = null;
async function peekAll() {
  if (chatState.viewing || !chatState.nick || S.api?.state !== 'online') return;
  let changed = false;
  for (const room of chatState.rooms) {
    const base = chatState.lastId[room];
    try {
      const msgs = await S.api.call('urc.poll', { room, last_id: base || 0, peek: true });
      const max = msgs.reduce((m, x) => Math.max(m, Number(x.id) || 0), base || 0);
      if (base !== undefined) {
        const fresh = msgs.filter((x) => Number(x.id) > base && String(x.msg_type) === '0' && x.user !== chatState.nick).length;
        const pms = msgs.filter((x) => Number(x.id) > base && String(x.msg_type) === '2' && !String(x.user).startsWith('To ')).length;
        if (fresh) { chatState.unread[room] = (chatState.unread[room] || 0) + fresh; changed = true; }
        if (pms) { chatState.pmUnread += pms; changed = true; }
      }
      chatState.lastId[room] = max;
    } catch { break; }
  }
  if (changed) { emit('chat-unread'); ping(); }
}

export async function startChatWatcher() {
  if (bgTimer || !S.installed.has('urc')) return;
  try {
    const st = await S.api.call('urc.status');
    chatState.nick = st.nick || '';
    if (st.rooms) chatState.rooms = st.rooms;
  } catch { return; }
  bgTimer = setInterval(peekAll, 20000);
  peekAll();
}
on('installed', () => startChatWatcher());

// Aviso sonoro curto (Web Audio, sem ficheiros)
let actx;
export function ping() {
  try {
    if (localStorage.getItem('cpz.urc.sound') === '0') return;
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(880, actx.currentTime);
    o.frequency.exponentialRampToValueAtTime(1320, actx.currentTime + 0.08);
    g.gain.setValueAtTime(0.0001, actx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.12, actx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + 0.25);
    o.connect(g).connect(actx.destination);
    o.start();
    o.stop(actx.currentTime + 0.26);
  } catch { /* sem som */ }
}

on('chat-unread', () => {
  const n = totalUnread();
  document.title = n ? `(${n}) BlackLight` : 'BlackLight';
});
