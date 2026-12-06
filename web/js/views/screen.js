import { t } from '../i18n.js';
import { h, ic, clear, toast } from '../util.js';
import { S } from '../state.js';
import { fromKeyboardEvent, press, textToSteps } from '../keys.js';
import { cpzKeyboard } from '../vkeyboard.js';
import { Upscaler, QUALITY, getQuality, setQuality } from '../upscale.js';
import { on, emit } from '../state.js';
import { player } from '../audio.js';
import { saveOutput, stamp, videoMime } from '../capture.js';

export function render(root, { layout }) {
  const mobile = layout === 'mobile';
  const canvas = h('canvas', { width: 320, height: 170, class: 'screen-canvas', tabindex: 0, 'aria-label': t('Ecrã do CPZ') });
  const up = new Upscaler(canvas);
  let img = new ImageData(320, 170);
  let dirty = false;
  let W = 320, H = 170, scale = 0, fps = 30;
  let capture = false, frames = 0, bytes = 0, alive = true;
  let showKb = mobile || localStorage.getItem('cpz.vk') !== '0';
  const stats = h('span', { class: 'mono small muted' }, t('—'));
  const status = h('span', { class: 'live-pill' }, h('i'), h('span', null, t('a ligar…')));
  const stage = h('div', { class: 'screen-stage' }, h('div', { class: 'screen-bezel' }, canvas));

  function fit() {
    let s = scale;
    if (!s) {
      const box = stage.getBoundingClientRect();
      const maxW = Math.max(320, box.width - (mobile ? 44 : 80));
      const maxH = mobile ? innerHeight * 0.32 : Math.max(170, innerHeight - (showKb ? 520 : 280));
      s = Math.max(1, Math.min(maxW / W, maxH / H));
    }
    canvas.style.width = `${Math.round(W * s)}px`;
    canvas.style.height = `${Math.round(H * s)}px`;
    up.render();
  }

  async function onFrame(buf) {
    if (!alive) return;
    const dv = new DataView(buf);
    if (dv.getUint8(0) !== 1) return;
    const w = dv.getUint16(1, true), hh = dv.getUint16(3, true);
    if (w !== W || hh !== H) { W = w; H = hh; img = new ImageData(W, H); fit(); }
    bytes += buf.byteLength;
    const ds = new Blob([buf.slice(5)]).stream().pipeThrough(new DecompressionStream('deflate'));
    const raw = new Uint16Array(await new Response(ds).arrayBuffer());
    const d = img.data;
    for (let i = 0, o = 0; i < raw.length; i++, o += 4) {
      const v = raw[i];
      const r = (v >> 11) & 0x1f, g = (v >> 5) & 0x3f, b = v & 0x1f;
      d[o] = (r << 3) | (r >> 2); d[o + 1] = (g << 2) | (g >> 4); d[o + 2] = (b << 3) | (b >> 2); d[o + 3] = 255;
    }
    up.upload(img);
    if (!dirty) { dirty = true; requestAnimationFrame(() => { dirty = false; up.render(); }); }
    frames++;
  }

  const offBin = S.api.on('binary', onFrame);
  const offErr = S.api.on('screen.error', (p) => { status.lastChild.textContent = t('erro'); toast(t('Ecrã: {msg}', { msg: p.msg }), 'error', 6000); });
  const tick = setInterval(() => {
    stats.textContent = `${frames} fps · ${(bytes / 1024).toFixed(0)} KB/s`;
    const on = S.api.state === 'online';
    status.classList.toggle('on', on);
    status.lastChild.textContent = on ? t('em direto') : t('sem ligação');
    frames = 0; bytes = 0;
  }, 1000);
  const start = () => S.api.keep('screen.start', { fps });
  start();

  // ── envio de teclas ──
  let warned = false;
  function send(ev) {
    if (!ev.length) return;
    S.api.call('input.events', { ev }).catch((e) => {
      if (!warned) { warned = true; toast(e.message, 'error', 6000); setTimeout(() => { warned = false; }, 5000); }
    });
  }

  // teclado do PC → teclado do CPZ
  const downs = new Map();
  const onKeyDown = (e) => {
    if (!capture || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyV') return;   // deixa o 'paste' tratar (escreve o texto no CPZ)
    e.preventDefault();
    if (e.repeat) return;
    const m = fromKeyboardEvent(e);
    if (!m) return;
    const ev = press(m.key, m.layer, m.mods);
    downs.set(e.code, ev);
    send(ev.down);
  };
  const onKeyUp = (e) => {
    const ev = downs.get(e.code);
    if (!ev) return;
    e.preventDefault();
    downs.delete(e.code);
    send(ev.up);
  };
  const releaseAll = () => { for (const ev of downs.values()) send(ev.up); downs.clear(); };
  const kbBtn = h('button', { class: 'btn', onclick: () => setCapture(!capture) });
  function setCapture(v) {
    capture = v;
    if (!v) releaseAll();
    kbBtn.classList.toggle('primary', v);
    kbBtn.replaceChildren(ic('keyboard', 17), v ? t('Teclado do PC ligado') : t('Usar o teclado do PC'));
    stage.classList.toggle('capturing', v);
    if (v) canvas.focus();
  }
  setCapture(false);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('keyup', onKeyUp, true);
  addEventListener('blur', releaseAll);

  const seg = (items, cur, on) => h('div', { class: 'seg' }, items.map(([v, l]) => h('button', {
    class: cur === v ? 'on' : '', onclick: (e) => { e.currentTarget.parentNode.querySelectorAll('button').forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); on(v); },
  }, l)));

  // ── colar texto: o BlackLight escreve-o no CPZ, tecla a tecla ──
  const SPEEDS = { slow: [0.045, 0.04], normal: [0.025, 0.02], fast: [0.014, 0.008] };
  let speed = SPEEDS[localStorage.getItem('cpz.type.speed')] ? localStorage.getItem('cpz.type.speed') : 'normal';
  let typing = false, enterEnd = localStorage.getItem('cpz.type.enter') === '1';
  const area = h('textarea', { class: 'type-area mono', rows: 5, spellcheck: false, autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off',
    placeholder: t('Cola aqui o texto a escrever no CPZ'), 'aria-label': t('Texto a escrever no CPZ') });
  const typeInfo = h('p', { class: 'muted small type-info' }, t('Põe o cursor no sítio certo do CPZ (por exemplo, no terminal) antes de escrever.'));
  const bar = h('div', { class: 'type-bar' }, h('i'));
  const goBtn = h('button', { class: 'btn primary', onclick: () => typeText(area.value, enterEnd) }, ic('keyboard', 17), t('Escrever no CPZ'));
  const stopBtn = h('button', { class: 'btn danger', hidden: true, onclick: () => S.api.call('input.cancel').catch(() => {}) }, t('Parar'));
  const clearBtn = h('button', { class: 'btn ghost', onclick: () => { area.value = ''; area.focus(); } }, t('Limpar'));
  const pasteBtn = h('button', { class: 'btn', hidden: !navigator.clipboard?.readText, onclick: async () => {
    try { area.value = await navigator.clipboard.readText(); } catch { toast(t('O browser não deixou ler a área de transferência. Toca e mantém no campo para colar.'), 'error', 5000); }
  } }, t('Colar'));
  const enterChk = h('input', { type: 'checkbox', checked: enterEnd, onchange: (e) => { enterEnd = e.target.checked; localStorage.setItem('cpz.type.enter', enterEnd ? '1' : '0'); } });
  const panel = h('div', { class: 'type-panel', hidden: true },
    area,
    h('div', { class: 'type-opts' },
      seg([['slow', t('Lento')], ['normal', t('Normal')], ['fast', t('Rápido')]], speed, (v) => { speed = v; localStorage.setItem('cpz.type.speed', v); }),
      h('label', { class: 'type-chk' }, enterChk, t('Enter no fim'))),
    h('div', { class: 'type-opts' }, goBtn, stopBtn, pasteBtn, clearBtn),
    bar, typeInfo);
  const pasteToggle = h('button', { class: 'btn', title: t('Colar texto no CPZ'), onclick: () => {
    panel.hidden = !panel.hidden; pasteToggle.classList.toggle('on', !panel.hidden);
    if (!panel.hidden) area.focus();
    fit();
  } }, ic('terminal', 17), mobile ? '' : t('Colar texto'));

  function setTyping(v) {
    typing = v;
    goBtn.disabled = v;
    stopBtn.hidden = !v;
    bar.classList.toggle('on', v);
    if (!v) bar.firstChild.style.width = '0%';
  }
  async function typeText(text, withEnter = false) {
    if (typing) return;
    if (withEnter && !text.endsWith('\n')) text += '\n';
    const { steps, skipped, stripped } = textToSteps(text);
    if (!steps.length) { toast(t('Não há nada para escrever.'), 'error'); return; }
    const [hold, gap] = SPEEDS[speed];
    const secs = Math.ceil(steps.length * (hold + gap + 0.004));
    typeInfo.textContent = t('A escrever {n} caracteres (cerca de {s} s)…', { n: steps.length, s: secs });
    setTyping(true);
    try {
      await S.api.call('input.type', { steps, hold, gap });
    } catch (e) { setTyping(false); toast(e.message, 'error', 6000); typeInfo.textContent = e.message; return; }
    const notes = [];
    if (skipped.size) notes.push(t('Sem tecla no CPZ (ignorados): {list}', { list: [...skipped].map(([c, n]) => (n > 1 ? `${c}×${n}` : c)).join(' ') }));
    if (stripped) notes.push(t('Acentos removidos: {n}.', { n: stripped }));
    typeInfo.dataset.notes = notes.join(' ');
  }
  const offTP = S.api.on('type.progress', (p) => { bar.firstChild.style.width = `${Math.round((p.done / p.total) * 100)}%`; });
  const offTD = S.api.on('type.done', (p) => {
    setTyping(false);
    const notes = typeInfo.dataset.notes || '';
    typeInfo.textContent = `${t('Escrito no CPZ ({n} caracteres).', { n: p.done })} ${notes}`.trim();
    toast(t('Escrito no CPZ ({n} caracteres).', { n: p.done }), 'ok');
  });
  const offTS = S.api.on('type.stopped', (p) => {
    setTyping(false);
    typeInfo.textContent = t('Parado ({done} de {total}).', { done: p.done, total: p.total });
  });
  const offTE = S.api.on('type.error', (p) => { setTyping(false); typeInfo.textContent = p.msg; toast(p.msg, 'error', 6000); });
  // Ctrl+V com o teclado do PC ligado: escreve o texto da área de transferência no CPZ
  const onPaste = (e) => {
    if (!capture || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    const txt = e.clipboardData?.getData('text');
    if (!txt) return;
    e.preventDefault();
    typeText(txt);
  };
  document.addEventListener('paste', onPaste, true);

  function shot() {
    const raw = document.createElement('canvas');
    raw.width = W; raw.height = H;
    raw.getContext('2d').putImageData(img, 0, 0);
    raw.toBlob((b) => b && saveOutput(b, `cpz-${stamp()}.png`), 'image/png');
  }

  // ── gravação de vídeo (no browser, a partir do que já está a chegar) ──
  const REC_MAX = 600;          // segundos
  let rec = null;
  const recLabel = h('span');
  const recBtn = h('button', { class: 'btn rec-btn', title: t('Gravar o ecrã'), onclick: () => (rec ? stopRec() : startRec()) },
    h('i', { class: 'rec-dot' }), recLabel);
  const paintRec = (secs, saving) => {
    recBtn.classList.toggle('recording', !!rec);
    recBtn.disabled = !!saving;
    recLabel.textContent = saving ? t('A guardar…')
      : rec ? `${t('Parar')} ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
        : (mobile ? '' : t('Gravar'));
  };
  paintRec(0);

  function startRec() {
    const mime = videoMime();
    if (!mime) { toast(t('Este browser não sabe gravar vídeo.'), 'error', 5000); return; }
    // se uma gravação anterior ficou presa (ex.: página recarregada), fecha-a primeiro
    if (window.__cpzRec) { try { window.__cpzRec(); } catch { /* já terminou */ } }
    try {
      const Z = 3;                                       // 3× com pixéis nítidos
      const out = document.createElement('canvas');
      out.width = W * Z; out.height = H * Z;
      const g = out.getContext('2d');
      g.imageSmoothingEnabled = false;
      const src = document.createElement('canvas');
      src.width = W; src.height = H;
      const sg = src.getContext('2d');
      const draw = () => { sg.putImageData(img, 0, 0); g.drawImage(src, 0, 0, out.width, out.height); };
      draw();
      const rate = Math.min(fps, 30);
      const stream = out.captureStream(rate);
      let tap = null;
      if (player.on && player.ctx && player.gain) {      // grava também o som, se estiver ligado
        tap = player.ctx.createMediaStreamDestination();
        player.gain.connect(tap);
        tap.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
      }
      const vtrack = stream.getVideoTracks()[0];
      const mr = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_000_000 });
      const chunks = [];
      let finished = false;
      mr.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
      const t0 = Date.now();
      const timer = setInterval(() => {
        draw();
        try { vtrack?.requestFrame?.(); } catch { /* este browser envia sozinho */ }
        const secs = Math.floor((Date.now() - t0) / 1000);
        if (!finished && !(recBtn.disabled)) paintRec(secs);
        if (secs >= REC_MAX) stopRec();
      }, 1000 / rate);
      // fecha tudo e guarda, uma única vez (mesmo que o browser não dispare o "stop")
      const finish = async () => {
        if (finished) return;
        finished = true;
        clearInterval(timer);
        try { if (tap) player.gain?.disconnect(tap); } catch { /* o som já tinha sido desligado */ }
        stream.getTracks().forEach((tr) => { try { tr.stop(); } catch { /* ok */ } });
        rec = null; window.__cpzRec = null; paintRec(0);
        const blob = new Blob(chunks, { type: mime.split(';')[0] });
        if (!blob.size) {
          const info = `${navigator.userAgent.replace(/^Mozilla\/5.0 /, '').slice(0, 90)} | ${mime} | ${stream.getTracks().map((x) => x.kind + ':' + x.readyState).join(',')} | ${Math.round((Date.now() - t0) / 1000)}s | chunks ${chunks.length}`;
          console.warn('gravação vazia', info);
          toast(`${t('A gravação ficou vazia.')} ${info}`, 'error', 20000);
          return;
        }
        await saveOutput(blob, `cpz-${stamp()}.${mime.includes('mp4') ? 'mp4' : 'webm'}`);
      };
      mr.onstop = finish;
      mr.onerror = (e) => { toast(t('Erro na gravação: {msg}', { msg: e.error?.message || e.type }), 'error', 6000); finish(); };
      rec = { mr, finish };
      window.__cpzRec = () => { try { mr.stop(); } catch { /* já parou */ } finish(); };
      mr.start(1000);
      paintRec(0);
      if (!player.on) toast(t('A gravar sem som. Liga o som antes se o quiseres no vídeo.'), 'info', 4500);
    } catch (e) {
      rec = null; window.__cpzRec = null; paintRec(0);
      toast(t('Não consegui gravar: {msg}', { msg: e.message }), 'error', 6000);
    }
  }

  function stopRec() {
    if (!rec) return;
    const { mr, finish } = rec;
    paintRec(0, true);                                   // feedback imediato
    try {
      if (mr.state !== 'inactive') { try { mr.requestData(); } catch { /* ok */ } mr.stop(); }
    } catch { /* continua para o fecho forçado */ }
    // se o browser não avisar que parou, fecha à força ao fim de 2,5 s
    setTimeout(finish, 2500);
  }

  // botões que mudam de opção ao clicar (mantêm o tamanho, só muda o texto)
  const SCALES = [[0, t('Ajustar')], [2, '2×'], [3, '3×'], [4, '4×']];
  const scaleBtn = h('button', { class: 'btn cycle', title: t('Tamanho do ecrã') }, '');
  const paintScale = () => { scaleBtn.replaceChildren(ic('grid', 16), (SCALES.find(([v]) => v === scale) || SCALES[0])[1]); };
  scaleBtn.addEventListener('click', () => { const i = SCALES.findIndex(([v]) => v === scale); scale = SCALES[(i + 1) % SCALES.length][0]; paintScale(); fit(); });
  paintScale();
  const qualBtn = h('button', { class: 'btn cycle', title: t('Qualidade da imagem') }, '');
  const paintQual = () => { qualBtn.replaceChildren(ic('sliders', 16), (QUALITY.find(([v]) => v === getQuality()) || QUALITY[1])[1]); };
  qualBtn.addEventListener('click', () => { const i = QUALITY.findIndex(([v]) => v === getQuality()); setQuality(QUALITY[(i + 1) % QUALITY.length][0]); });
  paintQual();

  // ── som ──
  const soundBtn = h('button', { class: 'btn' });
  const paintSound = () => {
    soundBtn.classList.toggle('primary', player.on);
    soundBtn.replaceChildren(ic(player.on ? 'volume' : 'mute', 17), mobile ? '' : t('Som'));
    soundBox.hidden = !player.on;
  };
  soundBtn.addEventListener('click', async () => {
    if (player.on) { player.stop(); cpzMuted = false; }
    else {
      try { await player.start(); cpzMuted = player.cpzMuted; } catch (e) { toast(e.message, 'error'); }
    }
    muteCpz.classList.toggle('on', cpzMuted);
    paintSound();
    emit('audio');
  });
  const vol = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: player.volume, class: 'vol', 'aria-label': t('Volume'),
    oninput: (e) => player.setVolume(Number(e.target.value)) });
  const muteCpz = h('button', { class: 'btn icon-btn', title: t('Silenciar a coluna do CPZ (continuas a ouvir aqui)') });
  let cpzMuted = player.on && player.cpzMuted;
  muteCpz.classList.toggle('on', cpzMuted);
  muteCpz.append(ic('speaker', 17));
  muteCpz.addEventListener('click', async () => {
    try {
      cpzMuted = await S.api.call('audio.mute', { on: !cpzMuted });
      player.cpzMuted = cpzMuted;
      muteCpz.classList.toggle('on', cpzMuted);
      toast(cpzMuted ? t('Coluna do CPZ silenciada') : t('Coluna do CPZ ligada'), 'ok');
    } catch (e) { toast(e.message, 'error'); }
  });
  const soundBox = h('div', { class: 'sound-box' }, vol, muteCpz);
  const offAErr = S.api.on('audio.error', (p) => { toast(t('Som: {msg}', { msg: p.msg }), 'error', 6000); player.stop(); paintSound(); });
  paintSound();
  const offQ = on('quality', () => { up.render(); paintQual(); });
  const kb = cpzKeyboard(send);
  const kbWrap = h('div', { class: 'vk-wrap', hidden: !showKb }, kb);
  const vkBtn = h('button', { class: `btn icon-btn ${showKb ? 'on' : ''}`, title: t('Mostrar o teclado do CPZ'), onclick: () => {
    showKb = !showKb; localStorage.setItem('cpz.vk', showKb ? '1' : '0'); kbWrap.hidden = !showKb; vkBtn.classList.toggle('on', showKb); fit();
  } }, ic('grid', 18));

  const actions = h('div', { class: 'screen-tools bar-top' },
    mobile ? null : kbBtn, pasteToggle,
    h('button', { class: 'btn', title: t('Screenshot'), onclick: shot }, ic('camera', 17), mobile ? '' : t('Screenshot')),
    recBtn,
    h('span', { class: 'spacer' }),
    mobile ? null : scaleBtn,
    qualBtn,
    soundBtn, soundBox,
    mobile ? null : vkBtn);
  const parts = () => [actions, stage, panel, kbWrap];

  clear(root);
  root.append(h('div', { class: `page screen-page ${mobile ? 'screen-m' : ''}` },
    h('div', { class: 'page-head row' },
      h('div', null, h('h1', null, t('Ecrã remoto')), mobile ? null : h('p', { class: 'muted' }, t('O LCD do CPZ em direto. Usa o teclado do PC ou o teclado do CPZ aqui em baixo.'))),
      h('span', { class: 'spacer' }), status),
    h('div', { class: 'console' },
      ...parts())));
  requestAnimationFrame(fit);
  addEventListener('resize', fit);

  return () => {
    alive = false;
    stopRec();
    releaseAll();
    offQ(); up.dispose(); offAErr();
    offBin(); offErr(); clearInterval(tick);
    removeEventListener('resize', fit);
    removeEventListener('blur', releaseAll);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('keyup', onKeyUp, true);
    document.removeEventListener('paste', onPaste, true);
    offTP(); offTD(); offTE(); offTS();
    if (typing) S.api.call('input.cancel').catch(() => {});
    S.api.drop('screen.start', 'screen.stop');
  };
}
