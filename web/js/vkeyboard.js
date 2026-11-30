import { t } from './i18n.js';
import { h } from './util.js';
import { ROWS, SIDE, press } from './keys.js';

// Réplica do teclado do CardputerZero. Modificadores ficam "presos" para a
// próxima tecla (um toque) ou bloqueados (dois toques), como no aparelho.
export function cpzKeyboard(send) {
  const latch = { shift: 0, sym: 0, fn: 0, ctrl: 0, alt: 0 }; // 0 livre, 1 próxima tecla, 2 bloqueado
  const board = h('div', { class: 'vk-board', role: 'group', 'aria-label': t('Teclado do CardputerZero') });
  const held = new Map();

  const layer = () => (latch.fn ? 'fn' : latch.sym ? 'sym' : latch.shift ? 'shift' : 'base');

  function paint() {
    board.dataset.layer = layer();
    board.querySelectorAll('.vk-mod').forEach((b) => {
      const m = b.dataset.mod;
      b.classList.toggle('on', latch[m] > 0);
      b.classList.toggle('lock', latch[m] === 2);
    });
  }

  function keyEl(k) {
    if (k.mod) {
      // Como no CPZ: um toque prende para a próxima tecla; dois toques seguidos
      // (shift, sym, fn) bloqueiam; outro toque liberta.
      const lockable = ['shift', 'sym', 'fn'].includes(k.mod);
      let lastTap = 0;
      const b = h('button', { class: `vk vk-mod vk-m-${k.mod}`, 'data-mod': k.mod, type: 'button', 'aria-label': k.label }, h('span', { class: 'vk-main' }, k.label));
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const now = performance.now();
        const double = lockable && now - lastTap < 380;
        lastTap = now;
        if (double && latch[k.mod] === 1) {
          latch[k.mod] = 2;
          buzz(18);
        } else if (latch[k.mod]) {
          latch[k.mod] = 0;
          lastTap = 0;
          buzz(6);
        } else {
          if (k.mod === 'fn') latch.sym = 0;
          if (k.mod === 'sym') latch.fn = 0;
          latch[k.mod] = 1;
          buzz(6);
        }
        paint();
      });
      return b;
    }
    const b = h('button', { class: `vk ${k.wide ? 'vk-wide' : ''}`, type: 'button', 'aria-label': k.label },
      k.fnLabel ? h('span', { class: 'vk-fn' }, k.fnLabel) : null,
      h('span', { class: 'vk-main' }, k.label),
      k.symLabel ? h('span', { class: 'vk-sym' }, k.symLabel) : null);
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      b.setPointerCapture?.(e.pointerId);
      const mods = ['ctrl', 'alt'].filter((m) => latch[m]);
      const ev = press(k, layer(), mods);
      held.set(e.pointerId, ev);
      b.classList.add('down');
      buzz(5);
      send(ev.down);
    });
    const release = (e) => {
      const ev = held.get(e.pointerId);
      if (!ev) return;
      held.delete(e.pointerId);
      b.classList.remove('down');
      send(ev.up);
      for (const m of Object.keys(latch)) if (latch[m] === 1) latch[m] = 0;
      paint();
    };
    b.addEventListener('pointerup', release);
    b.addEventListener('pointercancel', release);
    return b;
  }

  board.append(
    h('div', { class: 'vk-side' }, keyEl(SIDE.esc), h('span', { class: 'vk-brand' }, 'CARDPUTER ZERO'), keyEl(SIDE.tab)),
    ...ROWS.map((row) => h('div', { class: 'vk-row' }, row.map(keyEl))));
  paint();
  return board;
}

function buzz(ms) {
  try { navigator.vibrate?.(ms); } catch { /* sem vibração */ }
}
