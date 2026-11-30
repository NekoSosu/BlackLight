import { t, LANG } from './i18n.js';
import { norm } from './util.js';

// Categorias oficiais da loja do CardputerZero (enum do app-builder.json)
export const CATEGORIES = [
  { id: 'Games', pt: 'Jogos', icon: 'game', hue: 12 },
  { id: 'Radio & Comms', pt: 'Rádio e comunicações', icon: 'radio', hue: 200 },
  { id: 'System Tools', pt: 'Ferramentas do sistema', icon: 'wrench', hue: 32 },
  { id: 'Hardware & IoT', pt: 'Hardware e IoT', icon: 'chip', hue: 160 },
  { id: 'Media', pt: 'Multimédia', icon: 'media', hue: 330 },
  { id: 'Creative & Office', pt: 'Criatividade e escritório', icon: 'pen', hue: 270 },
  { id: 'Security', pt: 'Segurança', icon: 'shield', hue: 0 },
  { id: 'AI', pt: 'Inteligência artificial', icon: 'ai', hue: 290 },
  { id: 'Development', pt: 'Desenvolvimento', icon: 'code', hue: 220 },
  { id: 'Emulators', pt: 'Emuladores', icon: 'cartridge', hue: 45 },
  { id: 'Education', pt: 'Educação', icon: 'book', hue: 130 },
  { id: 'Lifestyle', pt: 'Estilo de vida', icon: 'heart', hue: 350 },
  { id: 'Other', pt: 'Outros', icon: 'dots', hue: 60 },
];
for (const list of [CATEGORIES]) for (const c of list) { const k = c.pt; Object.defineProperty(c, 'pt', { get: () => t(k) }); }
export const CAT = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));
export const catOf = (id) => CAT[id] || { id, pt: id, icon: 'dots', hue: 60 };

export const PERMISSIONS = [
  { id: 'network', pt: 'Internet', icon: 'globe' },
  { id: 'camera', pt: 'Câmara', icon: 'camera' },
  { id: 'microphone', pt: 'Microfone', icon: 'mic' },
  { id: 'imu', pt: 'Sensores de movimento', icon: 'imu' },
  { id: 'additional_hardware', pt: 'Hardware extra (caps)', icon: 'plug' },
  { id: 'background_service', pt: 'Corre em segundo plano', icon: 'layers' },
  { id: 'external_display', pt: 'Ecrã externo', icon: 'tv' },
];

for (const p of PERMISSIONS) { const k = p.pt; Object.defineProperty(p, 'pt', { get: () => t(k) }); }

export const SORTS = [
  { id: 'updated', pt: 'Atualizadas' },
  { id: 'popular', pt: 'Populares' },
  { id: 'trending', pt: 'Em alta' },
  { id: 'new', pt: 'Novidades' },
  { id: 'az', pt: 'A–Z' },
];
for (const so of SORTS) { const k = so.pt; Object.defineProperty(so, 'pt', { get: () => t(k) }); }

// Normaliza uma entrada do registry para o formato da app
export function toApp(a) {
  const dl = a.download || {};
  const locs = a.locales || a.i18n || {};
  const base = LANG.split('-')[0];
  const key = Object.keys(locs).find((k) => k === LANG) || Object.keys(locs).find((k) => k.split('-')[0] === base);
  const loc = (key && locs[key]) || {};
  const title = loc.title || a.title || dl.package;
  const summary = loc.summary || a.summary || '';
  const description = loc.description || a.description || '';
  const author = a.author?.display_name || a.author?.github || t('Desconhecido');
  const extra = Object.values(locs).map((l) => `${l.title || ''} ${l.summary || ''}`).join(' ');
  return {
    pkg: dl.package,
    title,
    summary,
    description,
    cats: a.categories?.length ? a.categories : ['Other'],
    author,
    github: a.author?.github || '',
    version: a.version || '',
    size: dl.size || 0,
    icon: a.icon || a.assets?.icon || '',
    shots: a.screenshots || a.assets?.screenshots || [],
    published: a.published_at || '',
    updated: a.updated_at || a.published_at || '',
    license: a.license || '',
    source: a.source_repo || '',
    share: (a.share_code || '').toUpperCase(),
    perms: a.permissions || {},
    origDescription: a.description || '',
    localized: !!(loc.summary || loc.description),
    _t: norm(title),
    _blob: norm([title, summary, extra, a.title, author, a.author?.github, dl.package, (a.categories || []).join(' '),
      (a.categories || []).map((c) => catOf(c).pt).join(' ')].join(' ')),
    _desc: norm(description),
  };
}

// Pesquisa instantânea com pontuação simples
export function search(apps, q) {
  const nq = norm(q).trim();
  if (!nq) return apps;
  const terms = nq.split(/\s+/);
  const out = [];
  for (const a of apps) {
    let score = 0;
    if (a.share && a.share.toLowerCase() === nq) score += 1000;
    if (a._t === nq) score += 500;
    else if (a._t.startsWith(nq)) score += 200;
    else if (a._t.includes(nq)) score += 120;
    let all = true;
    for (const t of terms) {
      if (a._t.includes(t)) score += 40;
      else if (a._blob.includes(t)) score += 15;
      else if (a._desc.includes(t)) score += 4;
      else all = false;
    }
    if (all && score > 0) out.push([score, a]);
  }
  out.sort((x, y) => y[0] - x[0] || x[1]._t.localeCompare(y[1]._t));
  return out.map((x) => x[1]);
}

export function sortApps(apps, sort) {
  const arr = apps.slice();
  if (sort === 'az') arr.sort((a, b) => a._t.localeCompare(b._t));
  else if (sort === 'new') arr.sort((a, b) => (b.published || '').localeCompare(a.published || ''));
  else if (sort === 'popular') arr.sort((a, b) => (b.dl ?? -1) - (a.dl ?? -1) || (b.updated || '').localeCompare(a.updated || ''));
  else if (sort === 'trending') arr.sort((a, b) => trendScore(b) - trendScore(a));
  else arr.sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
  return arr;
}

// "Em alta": downloads dos últimos dias; enquanto não houver histórico,
// usa a média diária desde a publicação (as apps novas sobem depressa)
export function trendScore(a) {
  if (a.week != null) return a.week + (a.dl || 0) / 1e6;
  if (a.dl == null) return -1;
  const days = Math.max(3, (Date.now() - Date.parse(a.published || a.updated || 0)) / 864e5);
  return (a.dl / days) * 7;
}

// Cor consistente para a "inicial" quando uma app não tem ícone
export function hueFor(s) {
  let h = 0;
  for (const ch of s || '') h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}
