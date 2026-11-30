// Traduções: as chaves são o texto original em português de Portugal.
// Cada idioma vive em web/i18n/<código>.json — basta acrescentar um ficheiro.
export const LANGS = [
  ['pt-PT', 'Português (Portugal)'],
  ['pt-BR', 'Português (Brasil)'],
  ['en', 'English'],
  ['es', 'Español'],
  ['fr', 'Français'],
  ['de', 'Deutsch'],
  ['it', 'Italiano'],
  ['zh-CN', '简体中文'],
  ['ja', '日本語'],
];
const CODES = LANGS.map((l) => l[0]);

export let LANG = 'pt-PT';
let dict = {};

// Escolhe o melhor idioma disponível a partir dos idiomas do browser
export function detect(prefs = navigator.languages || [navigator.language || 'en']) {
  for (const raw of prefs) {
    const p = String(raw).toLowerCase();
    const exact = CODES.find((c) => c.toLowerCase() === p);
    if (exact) return exact;
    const base = p.split('-')[0];
    if (base === 'pt') return p.includes('br') ? 'pt-BR' : 'pt-PT';
    if (base === 'zh') return 'zh-CN';
    const near = CODES.find((c) => c.split('-')[0] === base);
    if (near) return near;
  }
  return 'en';
}

export const getLangSetting = () => localStorage.getItem('cpz.lang') || 'auto';

export async function loadLang() {
  const s = getLangSetting();
  LANG = s === 'auto' ? detect() : s;
  dict = {};
  if (LANG !== 'pt-PT') {
    try {
      const r = await fetch(`i18n/${LANG}.json`, { cache: 'no-cache' });
      if (r.ok) dict = await r.json();
    } catch { /* fica em português */ }
  }
  document.documentElement.lang = LANG;
  return LANG;
}

export function setLang(code) {
  localStorage.setItem('cpz.lang', code);
  location.reload();
}

// t('Remover {name}?', { name: 'NetTest' })
export function t(key, vars) {
  let s = dict[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

// Plural simples: t(n === 1 ? um : muitos)
export const tn = (n, one, many, vars = {}) => t(n === 1 ? one : many, { n, ...vars });

await loadLang();
