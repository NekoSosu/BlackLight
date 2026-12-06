import { t } from './i18n.js';
import { h, ic, fmtBytes, fmtCompact } from './util.js';
import { catOf, hueFor } from './catalog.js';
import { S, on, installApp } from './state.js';

// Ícone da app (com inicial colorida se a imagem falhar)
export function appIcon(app, size = 48) {
  const fallback = () => h('span', {
    class: 'app-icon app-icon-fb', style: { width: `${size}px`, height: `${size}px`, '--h': hueFor(app.pkg), fontSize: `${Math.round(size * 0.42)}px` },
  }, (app.title || '?').trim().charAt(0).toUpperCase());
  if (!app.icon) return fallback();
  const img = h('img', { class: 'app-icon', src: app.icon, width: size, height: size, alt: '', loading: 'lazy', decoding: 'async' });
  img.addEventListener('error', () => img.replaceWith(fallback()), { once: true });
  return img;
}

// Screenshot dentro de uma moldura que imita o ecrã do CPZ
export function bezel(src, { cls = '', lazy = true, alt = '' } = {}) {
  const img = src ? h('img', { src, width: 320, height: 170, alt, loading: lazy ? 'lazy' : 'eager', decoding: 'async' }) : null;
  if (img) img.addEventListener('error', () => img.replaceWith(h('div', { class: 'shot-missing' }, t('sem imagem'))), { once: true });
  return h('div', { class: `bezel ${cls}` }, h('div', { class: 'bezel-screen' }, img || h('div', { class: 'shot-missing' }, t('sem screenshots'))));
}

export function catChip(id, { onclick, small } = {}) {
  const c = catOf(id);
  return h(onclick ? 'button' : 'span', { class: `chip cat ${small ? 'chip-sm' : ''}`, style: { '--h': c.hue }, onclick },
    ic(c.icon, small ? 13 : 15), h('span', { class: 'chip-txt' }, c.pt));
}

// Botão Instalar / Atualizar / Instalada, sempre sincronizado com o estado
export function actionButton(app, { big = false } = {}) {
  const el = h('button', { class: `act btn ${big ? 'btn-lg' : 'btn-sm'}`, 'data-pkg': app.pkg });
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    if (el.dataset.state === 'install' || el.dataset.state === 'update') installApp(app.pkg);
  });
  paintAction(el);
  return el;
}

export const STAGES = { queued: t('Em fila'), download: t('A descarregar'), verify: t('A verificar'), install: t('A instalar'), remove: t('A remover') };

function paintAction(el) {
  const pkg = el.dataset.pkg;
  const prog = S.progress.get(pkg);
  const inst = S.installed.get(pkg);
  el.innerHTML = '';
  el.disabled = false;
  el.classList.remove('primary', 'ghost', 'busy');
  if (prog) {
    el.dataset.state = 'busy';
    el.disabled = true;
    el.classList.add('busy');
    const pct = prog.stage === 'download' ? prog.pct : 100;
    el.style.setProperty('--p', `${pct}%`);
    el.append(h('span', { class: 'act-label' }, `${STAGES[prog.stage] || t('A trabalhar')}${prog.stage === 'download' ? ` ${pct}%` : t('…')}`));
  } else if (inst && inst.update) {
    el.dataset.state = 'update';
    el.classList.add('primary');
    el.append(ic('refresh', 16), h('span', null, t('Atualizar')));
  } else if (inst) {
    el.dataset.state = 'installed';
    el.classList.add('ghost');
    el.append(ic('check', 16), h('span', null, t('Instalada')));
  } else {
    el.dataset.state = 'install';
    el.classList.add('primary');
    el.append(ic('download', 16), h('span', null, t('Instalar')));
  }
}

function repaintAll(pkg) {
  const sel = pkg ? `.act[data-pkg="${CSS.escape(pkg)}"]` : '.act[data-pkg]';
  document.querySelectorAll(sel).forEach(paintAction);
}
on('progress', (p) => repaintAll(p?.package));
on('installed', () => repaintAll());

// Cartão da loja. variant: 'grid' (desktop) | 'row' (lista) | 'hero'
// Nº de downloads (do GitHub) — só aparece quando já é conhecido
export function dlBadge(app) {
  if (app.dl == null) return null;
  return h('span', { class: 'dl-badge', title: t('{n} downloads', { n: app.dl }) }, ic('download', 13), fmtCompact(app.dl));
}

export function appCard(app, { variant = 'grid', onOpen } = {}) {
  const open = () => onOpen ? onOpen(app) : (location.hash = `#/app/${encodeURIComponent(app.pkg)}`);
  const inst = S.installed.get(app.pkg);
  if (variant === 'row') {
    return h('article', { class: 'card-row', tabindex: 0, onclick: open, onkeydown: (e) => e.key === 'Enter' && open() },
      appIcon(app, 52),
      h('div', { class: 'card-row-text' },
        h('h3', null, app.title, inst ? h('span', { class: 'dot-installed', title: t('Instalada') }) : null),
        h('p', { class: 'muted clamp1' }, app.summary),
        h('div', { class: 'card-meta' }, catChip(app.cats[0], { small: true }), dlBadge(app), h('span', { class: 'muted' }, app.author))),
      actionButton(app));
  }
  return h('article', { class: `card ${variant === 'hero' ? 'card-hero' : ''}`, tabindex: 0, onclick: open, onkeydown: (e) => e.key === 'Enter' && open() },
    bezel(app.shots[0], { alt: t('Screenshot de {name}', { name: app.title }) }),
    h('div', { class: 'card-body' },
      h('div', { class: 'card-head' },
        appIcon(app, variant === 'hero' ? 52 : 40),
        h('div', { class: 'card-title' },
          h('h3', null, app.title),
          h('span', { class: 'card-by muted small' }, h('span', { class: 'clamp1' }, app.author), dlBadge(app)))),
      h('p', { class: 'card-sum muted' }, app.summary),
      h('div', { class: 'card-foot' },
        catChip(app.cats[0], { small: true }),
        h('span', { class: 'spacer' }),
        actionButton(app))));
}

export function emptyState(iconName, title, text, action) {
  return h('div', { class: 'empty' }, ic(iconName, 40), h('h3', null, title), text ? h('p', { class: 'muted' }, text) : null, action || null);
}

export function skeletonGrid(n = 8) {
  return h('div', { class: 'grid' }, Array.from({ length: n }, () => h('div', { class: 'card skel' }, h('div', { class: 'skel-shot' }), h('div', { class: 'skel-line' }), h('div', { class: 'skel-line short' }))));
}

export function bar(pct, kind = '') {
  return h('div', { class: `bar ${kind}` }, h('div', { class: 'bar-fill', style: { width: `${Math.max(0, Math.min(100, pct))}%` } }));
}
