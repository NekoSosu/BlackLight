import { t } from '../i18n.js';
import { h, ic, clear, toast } from '../util.js';
import { S } from '../state.js';
import { fromKeyboardEvent, press } from '../keys.js';
import { cpzKeyboard } from '../vkeyboard.js';
import { Upscaler, qualitySeg } from '../upscale.js';
import { on, emit } from '../state.js';
import { player } from '../audio.js';

export function render(root, { layout }) {
  const mobile = layout === 'mobile';
  const canvas = h('canvas', { width: 320, height: 170, class: 'screen-canvas', tabindex: 0, 'aria-label': t('Ecrã do CPZ') });
  const up = new Upscaler(canvas);
  let img = new ImageData(320, 170);
  let dirty = false;
  let W = 320, H = 170, scale = 0, fps = Number(localStorage.getItem('cpz.fps') || 15);
  let capture = false, frames = 0, bytes = 0, alive = true;
  let showKb = mobile || localStorage.getItem('cpz.vk') !== '0';
  const stats = h('span', { class: 'mono small muted' }, t('—'));
  const status = h('span', { class: 'live-pill' }, h('i'), h('span', null, t('a ligar…')));
  const stage = h('div', { class: 'screen-stage' }, h('div', { class: 'screen-bezel' }, canvas));

  function fit() {
    let s = scale;
    if (!s) {
      const box = stage.getBoundingClientRect();
      const maxW = Math.max(320, box.width - (mobile ? 24 : 80));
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

  function shot() {
    const raw = document.createElement('canvas');
    raw.width = W; raw.height = H;
    raw.getContext('2d').putImageData(img, 0, 0);
    raw.toBlob((b) => {
      const a = h('a', { href: URL.createObjectURL(b), download: `cpz-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.png` });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast(t('Screenshot guardado (320×170, pronto para a loja)'), 'ok');
    }, 'image/png');
  }

  const seg = (items, cur, on) => h('div', { class: 'seg' }, items.map(([v, l]) => h('button', {
    class: cur === v ? 'on' : '', onclick: (e) => { e.currentTarget.parentNode.querySelectorAll('button').forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); on(v); },
  }, l)));

  const quality = qualitySeg();

  // ── som ──
  const soundBtn = h('button', { class: 'btn' });
  const paintSound = () => {
    soundBtn.classList.toggle('primary', player.on);
    soundBtn.replaceChildren(ic(player.on ? 'volume' : 'mute', 17), mobile ? '' : (player.on ? t('Som ligado') : t('Ligar som')));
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
  const offQ = on('quality', () => up.render());
  const kb = cpzKeyboard(send);
  const kbWrap = h('div', { class: 'vk-wrap', hidden: !showKb }, kb);
  const vkBtn = h('button', { class: `btn icon-btn ${showKb ? 'on' : ''}`, title: t('Mostrar o teclado do CPZ'), onclick: () => {
    showKb = !showKb; localStorage.setItem('cpz.vk', showKb ? '1' : '0'); kbWrap.hidden = !showKb; vkBtn.classList.toggle('on', showKb); fit();
  } }, ic('grid', 18));

  clear(root);
  root.append(h('div', { class: `page screen-page ${mobile ? 'screen-m' : ''}` },
    h('div', { class: 'page-head row' },
      h('div', null, h('h1', null, t('Ecrã remoto')), mobile ? null : h('p', { class: 'muted' }, t('O LCD do CPZ em direto. Usa o teclado do PC ou o teclado do CPZ aqui em baixo.'))),
      h('span', { class: 'spacer' }), status),
    stage,
    h('div', { class: 'screen-tools' },
      mobile ? null : kbBtn,
      h('button', { class: 'btn', onclick: shot }, ic('camera', 17), mobile ? '' : t('Screenshot')),
      mobile ? null : seg([[0, t('Ajustar')], [2, '2×'], [3, '3×'], [4, '4×']], scale, (v) => { scale = v; fit(); }),
      quality,
      h('span', { class: 'tool-sep' }),
      soundBtn,
      soundBox,
      seg([[5, '5'], [15, '15'], [30, '30 fps']], fps, (v) => { fps = v; localStorage.setItem('cpz.fps', v); start(); }),
      h('span', { class: 'spacer' }),
      mobile ? null : stats,
      mobile ? null : vkBtn),
    kbWrap));
  requestAnimationFrame(fit);
  addEventListener('resize', fit);

  return () => {
    alive = false;
    releaseAll();
    offQ(); quality._dispose?.(); up.dispose(); offAErr();
    offBin(); offErr(); clearInterval(tick);
    removeEventListener('resize', fit);
    removeEventListener('blur', releaseAll);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('keyup', onKeyUp, true);
    S.api.drop('screen.start', 'screen.stop');
  };
}
