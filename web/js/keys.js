// Teclado do CardputerZero: layout físico e as sequências que o driver da M5
// (tca8418_keypad_m5stack) gera. Sym envia KEY_CD antes da tecla, Fn envia
// KEY_DVD; cada camada tem a sua tabela (linux,keymap / keymap1 / keymap2).

const K = (id, base, sym, fn, label, symLabel = '', fnLabel = '', extra = {}) => ({ id, base, sym, fn, label, symLabel, fnLabel, ...extra });

export const ROWS = [
  [
    K('1', 'KEY_1', 'KEY_LEFTBRACE', 'KEY_F1', '1', '!', 'F1'),
    K('2', 'KEY_2', 'KEY_RIGHTBRACE', 'KEY_F2', '2', '@', 'F2'),
    K('3', 'KEY_3', 'KEY_SEMICOLON', 'KEY_F3', '3', '#', 'F3'),
    K('4', 'KEY_4', 'KEY_APOSTROPHE', 'KEY_F4', '4', '$', 'F4'),
    K('5', 'KEY_5', 'KEY_GRAVE', 'KEY_F5', '5', '%', 'F5'),
    K('6', 'KEY_6', 'KEY_BACKSLASH', 'KEY_F6', '6', '^', 'F6'),
    K('7', 'KEY_7', 'KEY_COMMA', 'KEY_F7', '7', '&', 'F7'),
    K('8', 'KEY_8', 'KEY_DOT', 'KEY_F8', '8', '*', 'F8'),
    K('9', 'KEY_9', 'KEY_SLASH', 'KEY_F9', '9', '(', 'F9'),
    K('0', 'KEY_0', 'KEY_MUHENKAN', 'KEY_F10', '0', ')', 'F10'),
    K('del', 'KEY_BACKSPACE', 'KEY_BACKSPACE', 'KEY_DELETE', '⌫', '', 'DEL', { wide: true }),
  ],
  [
    K('sym', 'KEY_CD', null, null, 'sym', '', '', { mod: 'sym' }),
    K('q', 'KEY_Q', 'KEY_KPASTERISK', 'KEY_PLAYPAUSE', 'Q', '~', '⏯'),
    K('w', 'KEY_W', 'KEY_NUMLOCK', 'KEY_PREVIOUSSONG', 'W', '`', '⏮'),
    K('e', 'KEY_E', 'KEY_SCROLLLOCK', 'KEY_NEXTSONG', 'E', '_', '⏭'),
    K('r', 'KEY_R', 'KEY_KP7', 'KEY_R', 'R', '-'),
    K('t', 'KEY_T', 'KEY_KP8', 'KEY_T', 'T', '+'),
    K('y', 'KEY_Y', 'KEY_KP9', 'KEY_Y', 'Y', '='),
    K('u', 'KEY_U', 'KEY_KPMINUS', 'KEY_BRIGHTNESSDOWN', 'U', '[', '☼−'),
    K('i', 'KEY_I', 'KEY_KP4', 'KEY_BRIGHTNESSUP', 'I', ']', '☼+'),
    K('o', 'KEY_O', 'KEY_KP5', 'KEY_F11', 'O', '{', 'F11'),
    K('p', 'KEY_P', 'KEY_KP6', 'KEY_F12', 'P', '}', 'F12'),
  ],
  [
    K('shift', 'KEY_LEFTSHIFT', null, null, 'shift', '', '', { mod: 'shift' }),
    K('a', 'KEY_A', 'KEY_KP1', 'KEY_MUTE', 'A', ';', '🔇'),
    K('s', 'KEY_S', 'KEY_KP2', 'KEY_VOLUMEDOWN', 'S', ':', 'vol−'),
    K('d', 'KEY_D', 'KEY_KP3', 'KEY_VOLUMEUP', 'D', "'", 'vol+'),
    K('f', 'KEY_F', null, 'KEY_UP', 'F', '', '▲'),
    K('g', 'KEY_G', 'KEY_KP0', 'KEY_G', 'G', '"'),
    K('h', 'KEY_H', 'KEY_KPDOT', 'KEY_HELP', 'H', '<', 'HELP'),
    K('j', 'KEY_J', 'KEY_ZENKAKUHANKAKU', 'KEY_SYSRQ', 'J', '>', 'PRSC'),
    K('k', 'KEY_K', 'KEY_102ND', 'KEY_HOME', 'K', '\\', 'HOME'),
    K('l', 'KEY_L', 'KEY_RO', 'KEY_PAGEUP', 'L', '|', 'PGUP'),
    K('enter', 'KEY_ENTER', 'KEY_ENTER', 'KEY_ENTER', 'OK', '', '', { wide: true }),
  ],
  [
    K('fn', 'KEY_DVD', null, null, 'fn', '', '', { mod: 'fn' }),
    K('ctrl', 'KEY_LEFTCTRL', null, null, 'ctrl', '', '', { mod: 'ctrl' }),
    K('alt', 'KEY_LEFTALT', null, null, 'alt', '', '', { mod: 'alt' }),
    K('z', 'KEY_Z', null, 'KEY_LEFT', 'Z', '', '◀'),
    K('x', 'KEY_X', null, 'KEY_DOWN', 'X', '', '▼'),
    K('c', 'KEY_C', null, 'KEY_RIGHT', 'C', '', '▶'),
    K('v', 'KEY_V', 'KEY_KATAKANA', 'KEY_V', 'V', ','),
    K('b', 'KEY_B', 'KEY_HIRAGANA', 'KEY_INSERT', 'B', '.', 'INS'),
    K('n', 'KEY_N', 'KEY_HENKAN', 'KEY_END', 'N', '/', 'END'),
    K('m', 'KEY_M', 'KEY_KATAKANAHIRAGANA', 'KEY_PAGEDOWN', 'M', '?', 'PGDN'),
    K('space', 'KEY_SPACE', 'KEY_SPACE', 'KEY_SPACE', '␣', '', '', { wide: true }),
  ],
];
export const SIDE = {
  esc: K('esc', 'KEY_ESC', 'KEY_ESC', 'KEY_ESC', 'ESC', '', 'HOME'),
  tab: K('tab', 'KEY_TAB', 'KEY_TAB', 'KEY_TAB', 'TAB', '', 'LOCK'),
};

export const BY_ID = Object.fromEntries([...ROWS.flat(), SIDE.esc, SIDE.tab].map((k) => [k.id, k]));
const SYM_CHAR = {};
for (const k of ROWS.flat()) if (k.symLabel && k.sym) SYM_CHAR[k.symLabel] = k.id;

const MOD_CODE = { ctrl: 'KEY_LEFTCTRL', alt: 'KEY_LEFTALT', shift: 'KEY_LEFTSHIFT' };

// Eventos para carregar (down) e soltar (up) uma tecla numa camada
export function press(key, layer = 'base', mods = []) {
  const k = typeof key === 'string' ? BY_ID[key] : key;
  if (!k) return { down: [], up: [] };
  const down = [], up = [];
  for (const m of mods) if (MOD_CODE[m]) { down.push([MOD_CODE[m], 1]); up.unshift([MOD_CODE[m], 0]); }
  let code = k.base;
  if (layer === 'sym' && k.sym) { down.push(['KEY_CD', 1]); up.push(['KEY_CD', 0]); code = k.sym; }
  else if (layer === 'fn' && k.fn) { down.push(['KEY_DVD', 1]); up.push(['KEY_DVD', 0]); code = k.fn; }
  else if (layer === 'shift') { down.push(['KEY_LEFTSHIFT', 1]); up.push(['KEY_LEFTSHIFT', 0]); }
  down.push([code, 1]);
  up.unshift([code, 0]);
  return { down, up };
}

// Converte uma tecla do teclado do PC na tecla/camada equivalente do CPZ
const SPECIAL = {
  Enter: ['enter', 'base'], NumpadEnter: ['enter', 'base'], Backspace: ['del', 'base'], Delete: ['del', 'fn'],
  Escape: ['esc', 'base'], Tab: ['tab', 'base'], Space: ['space', 'base'],
  ArrowUp: ['f', 'fn'], ArrowDown: ['x', 'fn'], ArrowLeft: ['z', 'fn'], ArrowRight: ['c', 'fn'],
  Home: ['k', 'fn'], End: ['n', 'fn'], PageUp: ['l', 'fn'], PageDown: ['m', 'fn'], Insert: ['b', 'fn'],
  F1: ['1', 'fn'], F2: ['2', 'fn'], F3: ['3', 'fn'], F4: ['4', 'fn'], F5: ['5', 'fn'], F6: ['6', 'fn'],
  F7: ['7', 'fn'], F8: ['8', 'fn'], F9: ['9', 'fn'], F10: ['0', 'fn'], F11: ['o', 'fn'], F12: ['p', 'fn'],
};

export function fromKeyboardEvent(e) {
  if (['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock'].includes(e.key)) return null;
  const mods = [];
  if (e.ctrlKey) mods.push('ctrl');
  if (e.altKey && !e.getModifierState?.('AltGraph')) mods.push('alt');
  const sp = SPECIAL[e.code] || (e.key === ' ' ? SPECIAL.Space : null);
  if (sp) return { key: sp[0], layer: sp[1], mods };
  const ch = e.key;
  if (ch && ch.length === 1) {
    const low = ch.toLowerCase();
    if (/[a-z]/.test(low)) return { key: low, layer: ch !== low && !e.ctrlKey ? 'shift' : 'base', mods };
    if (/[0-9]/.test(ch)) return { key: ch, layer: 'base', mods };
    if (SYM_CHAR[ch]) return { key: SYM_CHAR[ch], layer: 'sym', mods };
    if (/^Digit[0-9]$/.test(e.code)) return { key: e.code.slice(5), layer: 'base', mods };
    if (/^Key[A-Z]$/.test(e.code)) return { key: e.code.slice(3).toLowerCase(), layer: 'base', mods };
  }
  return null;
}

// ── texto colado → sequência de teclas ──
// Só há teclas para ASCII. Aspas/travessões "inteligentes" são trocados pelos simples
// e as letras acentuadas perdem o acento; o resto é ignorado e devolvido em `skipped`.
const SMART = { '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"', '\u2013': '-', '\u2014': '-', '\u00a0': ' ', '\u2026': '...' };

function charKey(ch) {
  if (ch === '\n') return { key: 'enter', layer: 'base' };
  if (ch === '\t') return { key: 'tab', layer: 'base' };
  if (ch === ' ') return { key: 'space', layer: 'base' };
  if (/[a-z0-9]/.test(ch)) return { key: ch, layer: 'base' };
  if (/[A-Z]/.test(ch)) return { key: ch.toLowerCase(), layer: 'shift' };
  if (SYM_CHAR[ch]) return { key: SYM_CHAR[ch], layer: 'sym' };
  return null;
}

export function textToSteps(text) {
  const steps = [], skipped = new Map();
  let stripped = 0;
  const src = String(text).replace(/\r\n?/g, '\n').replace(/[\u2018\u2019\u201c\u201d\u2013\u2014\u00a0\u2026]/g, (c) => SMART[c]);
  for (const ch of src) {
    let m = charKey(ch);
    if (!m) {
      const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (base !== ch && base.length === 1 && (m = charKey(base))) stripped++;
    }
    if (!m) { if (ch !== '\r') skipped.set(ch, (skipped.get(ch) || 0) + 1); continue; }
    const ev = press(m.key, m.layer);
    steps.push([ev.down, ev.up]);
  }
  return { steps, skipped, stripped };
}
