// Aba Chat — extensão do URC (Universal Relay Chat), estilo Discord.
// Usa a mesma identidade (nick e hw_id) do URC instalado no CPZ.
import { t } from '../i18n.js';
import { h, ic, clear, toast, dialog } from '../util.js';
import { S, on, emit } from '../state.js';
import { appIcon, actionButton, bezel } from '../components.js';
import { chatState as C, ping } from '../extensions.js';
import { hueFor } from '../catalog.js';

const POLL_MS = 2000;

// Comandos do chat. O servidor só conhece /msg, /profile, /kick, /unban e /unkick;
// /r e /clear são tratados aqui. Trocar de sala, ver quem está online, mudar de nick e a ajuda
// têm botões na interface, por isso não são comandos.
const COMMANDS = [
  ['/msg', 'nick text', 'Mensagem privada'],
  ['/r', '[text]', 'Responde à última mensagem privada'],
  ['/profile', 'nick', 'Ver o perfil de alguém'],
  ['/clear', '', 'Limpa as mensagens desta sala (só neste ecrã)'],
];
const SERVER_CMDS = new Set(['/msg', '/profile', '/perfil', '/kick', '/unban', '/unkick']);
const ROOMS_MS = 15000;

export function render(root, { layout }) {
  const mobile = layout === 'mobile';
  const offs = [];
  let timers = [];
  let alive = true;

  const stopTimers = () => { timers.forEach(clearInterval); timers = []; };
  const cleanup = () => { alive = false; stopTimers(); offs.forEach((f) => f()); C.viewing = false; };

  async function gate() {
    stopTimers();
    clear(root).append(h('div', { class: 'page' }, h('p', { class: 'muted' }, t('A carregar…'))));
    let st;
    try { st = await S.api.call('urc.status'); }
    catch (e) { clear(root).append(h('div', { class: 'page' }, h('p', { class: 'muted' }, e.message))); return; }
    if (!alive) return;
    if (st.rooms?.length) C.rooms = st.rooms;
    C.nick = st.nick || '';
    if (!st.installed) return installCard();
    if (!C.nick) return nickForm();
    return chatUI(st);
  }

  // ── 1. a app não está instalada: oferece a instalação ──
  function installCard() {
    const app = S.byPkg.get('urc');
    if (!app && S.storeState !== 'error') {
      // a loja ainda está a carregar: volta a desenhar quando chegar
      const off = on('store', () => { if (S.byPkg.has('urc') && alive) { off(); installCard(); } });
      offs.push(off);
    }
    clear(root);
    const card = h('div', { class: 'ext-gate' },
      h('div', { class: 'ext-gate-art' }, app ? bezel(app.shots[0], { lazy: false }) : null),
      h('div', { class: 'ext-gate-text' },
        h('span', { class: 'eyebrow' }, t('Extensão')),
        h('div', { class: 'row gap' }, app ? appIcon(app, 56) : null, h('div', null, h('h1', null, t('Chat')), h('p', { class: 'muted' }, t('Salas e mensagens privadas do URC')))),
        h('p', null, t('Esta aba usa o URC, o chat da comunidade. Para a ativar, instala o URC no teu CPZ.')),
        h('ul', { class: 'ext-points' },
          h('li', null, ic('check', 16), t('A mesma conta e o mesmo nick no CPZ e aqui')),
          h('li', null, ic('check', 16), t('O URC também fica no menu do CPZ como app independente')),
          h('li', null, ic('check', 16), t('Grátis e de código aberto'))),
        app ? h('div', { class: 'row gap' }, actionButton(app, { big: true }),
          h('button', { class: 'btn ghost', onclick: () => (location.hash = '#/app/urc') }, t('Ver na loja')))
          : h('p', { class: 'muted' }, t('O URC não está disponível na loja neste momento.'))));
    root.append(h('div', { class: 'page' }, card));
  }

  offs.push(on('progress', (p) => {
    if (p?.package === 'urc' && p.stage === 'done') {
      toast(t('URC instalado. Também está no menu do CPZ como app independente.'), 'ok', 7000);
      setTimeout(gate, 600);
    }
  }));

  // ── 2. escolher o nick (fica guardado também no URC do CPZ) ──
  function nickForm(err = '') {
    const input = h('input', { class: 'input input-lg', maxlength: 8, placeholder: t('o teu nick'), autocomplete: 'off', spellcheck: 'false', 'aria-label': t('Nick') });
    const msg = h('p', { class: 'form-err' }, err);
    const go = async () => {
      const nick = input.value.trim();
      if (!/^[A-Za-z0-9_-]{1,8}$/.test(nick)) { msg.textContent = t('Nick inválido: 1 a 8 letras, números, _ ou -'); return; }
      btn.disabled = true;
      try {
        await S.api.call('urc.register', { nick });
        C.nick = nick;
        gate();
      } catch (e) {
        btn.disabled = false;
        msg.textContent = e.message === 'nick_taken' ? t('Esse nick já está em uso. Escolhe outro.')
          : e.message === 'banned' ? t('Este dispositivo está bloqueado no servidor.') : e.message;
      }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    const btn = h('button', { class: 'btn primary btn-lg', onclick: go }, t('Entrar'));
    clear(root).append(h('div', { class: 'page' }, h('div', { class: 'ext-nick' },
      h('h1', null, t('Escolhe um nick')),
      h('p', { class: 'muted' }, t('É o nome que os outros veem no URC. Fica igual no CPZ e aqui.')),
      h('div', { class: 'row gap' }, input, btn), msg)));
    setTimeout(() => input.focus(), 50);
  }

  // ── 3. o chat ──
  function chatUI() {
    C.viewing = true;
    let counts = {};
    let stick = true;

    const roomList = h('nav', { class: 'chat-rooms' });
    const title = h('div', { class: 'chat-title' });
    const list = h('div', { class: 'chat-msgs', role: 'log', 'aria-live': 'polite' });
    const newPill = h('button', { class: 'chat-new', hidden: true, onclick: () => { list.scrollTop = list.scrollHeight; } }, ic('down', 15), t('Mensagens novas'));
    const input = h('textarea', { class: 'chat-input', rows: 1, maxlength: 400, spellcheck: 'true' });
    const sendBtn = h('button', { class: 'btn primary icon-btn chat-send', title: t('Enviar'), 'aria-label': t('Enviar') }, ic('send', 18));

    function paintRooms() {
      clear(roomList);
      if (!mobile) roomList.append(h('div', { class: 'chat-rooms-head' }, h('strong', null, 'URC'), h('span', { class: 'muted small' }, t('Salas'))));
      for (const r of C.rooms) {
        const n = C.unread[r] || 0;
        roomList.append(h('button', { class: `chat-room ${r === C.room ? 'on' : ''} ${n ? 'has-unread' : ''}`, onclick: () => switchRoom(r) },
          h('span', { class: 'hash' }, '#'), h('span', { class: 'chat-room-name' }, r),
          counts[r] != null ? h('span', { class: 'chat-online', title: t('Online') }, h('i'), counts[r]) : null,
          n ? h('span', { class: 'nav-badge' }, n > 99 ? '99+' : n) : null));
      }
      if (mobile) {
        roomList.append(h('button', { class: 'chat-room chat-nick-m', title: t('Mudar de nick'), 'aria-label': t('Mudar de nick'), onclick: () => nickForm() },
          ic('pencil', 14), h('span', { class: 'chat-room-name' }, C.nick)));
      } else {
        roomList.append(h('div', { class: 'chat-me' },
          avatar(C.nick, 32),
          h('div', null, h('strong', null, C.nick), h('span', { class: 'muted small' }, t('Online'))),
          h('button', { class: 'btn icon-btn', title: t('Mudar de nick'), onclick: () => nickForm() }, ic('pencil', 16))));
      }
    }

    function paintTitle() {
      clear(title).append(...[h('span', { class: 'hash' }, '#'), h('strong', null, C.room),
        counts[C.room] != null ? h('span', { class: 'muted small' }, t('{n} online', { n: counts[C.room] })) : null,
        h('span', { class: 'spacer' }),
        C.pmUnread ? h('span', { class: 'pm-badge' }, ic('at', 14), t('{n} privadas', { n: C.pmUnread })) : null].filter(Boolean));
      input.placeholder = t('Mensagem para #{room}', { room: C.room });
    }

    function paintMessages() {
      clear(list);
      const msgs = C.msgs[C.room] || [];
      if (!msgs.length) list.append(h('div', { class: 'chat-empty muted' }, ic('chat', 28), t('Ainda sem mensagens nesta sala. Diz olá!')));
      let prev = null;
      for (const m of msgs) {
        list.append(msgEl(m, prev));
        prev = m;
      }
      list.scrollTop = list.scrollHeight;
    }

    function appendMessages(msgs) {
      const near = list.scrollTop + list.clientHeight >= list.scrollHeight - 80;
      const all = C.msgs[C.room] || [];
      list.querySelector('.chat-empty')?.remove();
      for (const m of msgs) {
        list.append(msgEl(m, all[all.indexOf(m) - 1]));
      }
      if (near || stick) list.scrollTop = list.scrollHeight;
      else newPill.hidden = false;
    }

    function msgEl(m, prev) {
      const mt = String(m.msg_type ?? '0');
      const user = String(m.user || '?');
      const text = String(m.msg || '');
      const time = String(m.time || '').slice(0, 5);
      if (mt === '1') return h('div', { class: 'msg-sys' }, h('span', null, text), time ? h('time', null, time) : null);
      const pm = mt === '2';
      const mention = !pm && C.nick && user !== C.nick && text.toLowerCase().includes(C.nick.toLowerCase());
      const grouped = prev && String(prev.msg_type ?? '0') === mt && prev.user === user && !pm;
      const body = h('div', { class: 'msg-text' }, linkify(text));
      if (grouped) return h('div', { class: `msg msg-cont ${mention ? 'mention' : ''}` }, h('time', { class: 'msg-time-hover' }, time), body);
      const shown = pm && user.startsWith('To ') ? user : user;
      return h('div', { class: `msg ${pm ? 'pm' : ''} ${mention ? 'mention' : ''} ${user === C.nick ? 'mine' : ''}` },
        avatar(pm && user.startsWith('To ') ? C.nick : user, 38),
        h('div', { class: 'msg-main' },
          h('div', { class: 'msg-head' },
            h('button', { class: 'msg-user', style: { '--h': hueFor(user) }, title: t('Mensagem privada'), onclick: () => dm(user.replace(/^To /, '')) }, shown),
            pm ? h('span', { class: 'pm-tag' }, t('privada')) : null,
            h('time', null, time)),
          body));
    }

    function dm(nick) {
      if (!nick || nick === C.nick) return;
      input.value = `/msg ${nick} `;
      input.focus();
      autosize();
    }

    async function switchRoom(r) {
      if (r === C.room) return;
      C.room = r;
      localStorage.setItem('cpz.urc.room', r);
      C.unread[r] = 0;
      emit('chat-unread');
      paintRooms(); paintTitle();
      C.msgs[r] = C.msgs[r] || [];
      paintMessages();
      await poll(true);
      if (mobile) list.scrollIntoView({ block: 'end' });
    }

    let polling = false;
    async function poll(full = false) {
      if (polling || !alive) return;
      polling = true;
      const room = C.room;
      try {
        const last = full ? 0 : (C.lastId[room] || 0);
        const msgs = await S.api.call('urc.poll', { room, last_id: last });
        if (room !== C.room) return;
        const have = C.msgs[room] = full ? [] : (C.msgs[room] || []);
        const known = new Set(have.map((x) => x.id));
        const fresh = msgs.filter((x) => !known.has(x.id));
        if (!fresh.length) { if (full) paintMessages(); return; }
        have.push(...fresh);
        if (have.length > 500) have.splice(0, have.length - 500);
        C.lastId[room] = Math.max(C.lastId[room] || 0, ...fresh.map((x) => Number(x.id) || 0));
        if (full) paintMessages(); else appendMessages(fresh);
        const others = fresh.filter((x) => x.user !== C.nick && String(x.msg_type) !== '1');
        if (!full && others.length && (document.hidden || !document.hasFocus())) ping();
        const pms = fresh.filter((x) => String(x.msg_type) === '2' && !String(x.user).startsWith('To '));
        if (!full && pms.length) { C.pmUnread += pms.length; paintTitle(); emit('chat-unread'); }
      } catch (e) {
        if (e.message === 'banned') toast(t('Este dispositivo está bloqueado no servidor.'), 'error');
      } finally { polling = false; }
    }

    async function peekRooms() {
      try { counts = await S.api.call('urc.rooms'); } catch { /* sem contagens */ }
      for (const r of C.rooms) {
        if (r === C.room) continue;
        const base = C.lastId[r];
        try {
          const msgs = await S.api.call('urc.poll', { room: r, last_id: base || 0, peek: true });
          const max = msgs.reduce((a, x) => Math.max(a, Number(x.id) || 0), base || 0);
          if (base !== undefined) {
            const n = msgs.filter((x) => Number(x.id) > base && String(x.msg_type) === '0' && x.user !== C.nick).length;
            if (n) { C.unread[r] = (C.unread[r] || 0) + n; ping(); }
          }
          C.lastId[r] = max;
        } catch { break; }
      }
      if (alive) { paintRooms(); paintTitle(); emit('chat-unread'); }
    }

    // linha local (só neste ecrã): respostas a comandos
    let localId = 0;
    function local(text) {
      const now = new Date();
      const m = { id: `L${++localId}`, user: 'BlackLight', msg: text, msg_type: '1', time: now.toTimeString().slice(0, 8) };
      (C.msgs[C.room] = C.msgs[C.room] || []).push(m);
      stick = true;
      appendMessages([m]);
    }

    function lastPm() {
      const all = Object.values(C.msgs).flat()
        .filter((x) => String(x.msg_type) === '2' && !String(x.user).startsWith('To ') && x.user !== C.nick)
        .sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0));
      return all.length ? all[all.length - 1].user : '';
    }

    async function showHelp() {
      const rows = COMMANDS.map(([c, a, d]) => h('div', { class: 'help-row' },
        h('code', null, a ? `${c} ${a}` : c), h('span', { class: 'muted' }, t(d))));
      await dialog({
        title: t('Comandos do chat'),
        body: h('div', { class: 'help-cmds' }, ...rows, h('p', { class: 'muted small help-tip' }, t('Para enviar uma mensagem que comece por /, escreve // no início.'))),
        actions: [{ label: t('Fechar'), kind: 'primary', value: true }],
      });
      input.focus();
    }

    async function sendRaw(text) {
      sendBtn.disabled = true;
      try {
        await S.api.call('urc.send', { room: C.room, msg: text });
        stick = true;
        await poll();
        return true;
      } catch (e) {
        toast(t('Não foi possível enviar: {msg}', { msg: e.message }), 'error');
        return false;
      } finally { sendBtn.disabled = false; input.focus(); }
    }

    async function command(text) {
      const cmd = text.split(/\s+/)[0].toLowerCase();
      const arg = text.slice(cmd.length).trim();
      if (cmd === '/help' || cmd === '/?') return showHelp();   // só por hábito; o botão / faz o mesmo
      if (cmd === '/clear') { C.msgs[C.room] = []; paintMessages(); local(t('Mensagens limpas (só neste ecrã).')); return; }
      if (cmd === '/r') {
        const to = lastPm();
        if (!to) { local(t('Ainda não recebeste nenhuma mensagem privada.')); return; }
        if (!arg) { input.value = `/msg ${to} `; input.focus(); autosize(); return; }
        await sendRaw(`/msg ${to} ${arg}`);
        return;
      }
      if (cmd === '/msg' && !/^\S+\s+\S/.test(arg)) { local(t('Uso: /msg nick texto')); return; }
      if ((cmd === '/profile' || cmd === '/perfil') && !arg) { local(t('Uso: /profile nick')); return; }
      if (SERVER_CMDS.has(cmd)) { await sendRaw(text); return; }
      local(t('Comando desconhecido: {cmd}. Toca em / para ver os comandos.', { cmd }));
    }

    async function send() {
      let text = input.value.trim();
      if (!text) return;
      input.value = '';
      autosize();
      paintCmdMenu();
      if (text.startsWith('//')) text = text.slice(1);          // "//" no início = mensagem que começa por "/"
      else if (text.startsWith('/')) { await command(text); return; }
      sendBtn.disabled = true;
      try {
        await S.api.call('urc.send', { room: C.room, msg: text });
        stick = true;
        await poll();
      } catch (e) {
        input.value = text;
        toast(t('Não foi possível enviar: {msg}', { msg: e.message }), 'error');
      } finally { sendBtn.disabled = false; input.focus(); }
    }

    // sugestões enquanto se escreve "/..."
    const cmdMenu = h('div', { class: 'chat-cmds', hidden: true, role: 'listbox' });
    function paintCmdMenu() {
      const v = input.value.toLowerCase();
      const items = /^\/\S*$/.test(v) && !v.startsWith('//') ? COMMANDS.filter((c) => c[0].startsWith(v)) : [];
      cmdMenu.hidden = !items.length;
      if (!items.length) return;
      clear(cmdMenu).append(...items.map(([c, a, d]) => h('button', {
        class: 'chat-cmd', type: 'button', onmousedown: (e) => e.preventDefault(),
        onclick: () => { input.value = a ? `${c} ` : c; input.focus(); autosize(); paintCmdMenu(); },
      }, h('code', null, a ? `${c} ${a}` : c), h('span', { class: 'muted small' }, t(d)))));
    }

    function autosize() {
      input.style.height = 'auto';
      input.style.height = `${Math.min(140, input.scrollHeight)}px`;
    }
    input.addEventListener('input', () => { autosize(); paintCmdMenu(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && !cmdMenu.hidden) { e.preventDefault(); cmdMenu.firstChild?.click(); return; }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    });
    sendBtn.addEventListener('click', send);
    list.addEventListener('scroll', () => {
      stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 40;
      if (stick) newPill.hidden = true;
    });
    title.addEventListener('click', (e) => {
      if (e.target.closest('.pm-badge')) { C.pmUnread = 0; paintTitle(); emit('chat-unread'); }
    });

    C.unread[C.room] = 0;
    emit('chat-unread');
    clear(root);
    root.append(h('div', { class: `chat ${mobile ? 'chat-m' : ''}` },
      roomList,
      h('section', { class: 'chat-main' },
        h('header', { class: 'chat-head' }, title),
        h('div', { class: 'chat-scroll' }, list, newPill),
        h('div', { class: 'chat-compose-wrap' }, cmdMenu,
          h('div', { class: 'chat-compose' }, input,
            h('button', { class: 'btn ghost icon-btn chat-cmd-btn', type: 'button', title: t('Comandos'), 'aria-label': t('Comandos'), onclick: showHelp }, '/'),
            sendBtn)),
        mobile ? null : h('p', { class: 'chat-hint muted small' }, t('Enter envia · Shift+Enter muda de linha · /msg nick texto para mensagens privadas')))));
    paintRooms(); paintTitle();
    C.msgs[C.room] = C.msgs[C.room] || [];
    paintMessages();
    poll(true);
    peekRooms();
    timers.push(setInterval(() => poll(), POLL_MS), setInterval(peekRooms, ROOMS_MS));
    if (!mobile) setTimeout(() => input.focus(), 50);
  }

  gate();
  return cleanup;
}

function avatar(nick, size) {
  const n = String(nick || '?');
  return h('span', { class: 'avatar', style: { '--h': hueFor(n), width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.42)}px` } },
    n.charAt(0).toUpperCase());
}

// Texto seguro com links clicáveis
function linkify(text) {
  const parts = [];
  const re = /(https?:\/\/[^\s<]+)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(h('a', { href: m[1], target: '_blank', rel: 'noopener noreferrer' }, m[1]));
    last = m.index + m[1].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
