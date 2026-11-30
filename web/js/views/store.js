import { t } from '../i18n.js';
import { h, ic, clear, debounce } from '../util.js';
import { S, on, loadStore, loadStats, hasStats } from '../state.js';
import { CATEGORIES, SORTS, search, sortApps, catOf } from '../catalog.js';
import { appCard, emptyState, skeletonGrid, bezel, appIcon, actionButton, catChip } from '../components.js';

const PAGE = 36;

function readQuery(query) {
  return {
    q: query.get('q') || '',
    cat: query.get('cat') || '',
    sort: query.get('sort') || 'updated',
    show: query.get('show') || 'all',
  };
}

function writeQuery(st) {
  const p = new URLSearchParams();
  if (st.q) p.set('q', st.q);
  if (st.cat) p.set('cat', st.cat);
  if (st.sort !== 'updated') p.set('sort', st.sort);
  if (st.show !== 'all') p.set('show', st.show);
  const qs = p.toString();
  history.replaceState(null, '', `#/store${qs ? `?${qs}` : ''}`);
}

function filtered(st) {
  let list = S.apps;
  if (st.cat) list = list.filter((a) => a.cats.includes(st.cat));
  if (st.show === 'installed') list = list.filter((a) => S.installed.has(a.pkg));
  if (st.show === 'available') list = list.filter((a) => !S.installed.has(a.pkg));
  return st.q ? search(list, st.q) : sortApps(list, st.sort);
}

const isBrowse = (st) => !st.q && !st.cat && st.show === 'all';

export function render(root, { query, layout }) {
  const st = readQuery(query);
  const mobile = layout === 'mobile';
  let limit = PAGE;
  const offs = [];

  // ── pesquisa ──
  const input = h('input', {
    class: 'search-input', type: 'search', placeholder: t('Procurar apps, autores, categorias ou código…'),
    value: st.q, 'aria-label': t('Procurar na loja'), autocomplete: 'off', spellcheck: 'false',
  });
  input.addEventListener('input', debounce(() => { st.q = input.value; limit = PAGE; writeQuery(st); paint(); }, 60));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && input.value) { input.value = ''; st.q = ''; writeQuery(st); paint(); e.stopPropagation(); }
    if (e.key === 'Enter') { const first = results.querySelector('.card, .card-row'); first?.click(); }
  });
  const searchBox = h('div', { class: 'search' }, ic('search', 18), input, mobile ? null : h('kbd', { class: 'kbd' }, '/'));

  // ── barra lateral (desktop) / chips (mobile) ──
  const rail = h('aside', { class: 'store-rail' });
  const chips = h('div', { class: 'chips-scroll' });
  const results = h('div', { class: 'store-results' });
  const countEl = h('span', { class: 'muted small' });

  function setCat(id) { st.cat = st.cat === id ? '' : id; limit = PAGE; writeQuery(st); paint(); window.scrollTo({ top: 0 }); root.scrollTop = 0; }
  function setSort(id) { st.sort = id; writeQuery(st); paint(); }
  function setShow(id) { st.show = id; limit = PAGE; writeQuery(st); paint(); }

  function paintRail() {
    clear(rail);
    const counts = new Map();
    for (const a of S.apps) for (const c of a.cats) counts.set(c, (counts.get(c) || 0) + 1);
    rail.append(
      h('div', { class: 'rail-title' }, t('Categorias')),
      h('button', { class: `rail-item ${!st.cat ? 'on' : ''}`, onclick: () => setCat('') }, ic('grid', 17), h('span', null, t('Todas')), h('span', { class: 'count' }, S.apps.length)),
      h('div', { class: 'rail-group' }, CATEGORIES.filter((c) => counts.get(c.id)).map((c) =>
        h('button', { class: `rail-item ${st.cat === c.id ? 'on' : ''}`, style: { '--h': c.hue }, onclick: () => setCat(c.id) },
          h('span', { class: 'rail-ic' }, ic(c.icon, 16)), h('span', null, c.pt), h('span', { class: 'count' }, counts.get(c.id))))),
      h('div', { class: 'rail-title' }, t('Ordenar')),
      h('div', { class: 'seg seg-wrap' }, SORTS.filter((s) => hasStats() || !['popular', 'trending'].includes(s.id)).map((s) => h('button', { class: st.sort === s.id ? 'on' : '', disabled: !!st.q, onclick: () => setSort(s.id) }, s.pt))),
      h('div', { class: 'rail-title' }, t('Mostrar')),
      h('div', { class: 'seg' }, [['all', t('Todas')], ['installed', t('Instaladas')], ['available', t('Por instalar')]].map(([id, pt]) =>
        h('button', { class: st.show === id ? 'on' : '', onclick: () => setShow(id) }, pt))));
  }

  function paintChips() {
    clear(chips);
    chips.append(h('button', { class: `chip ${!st.cat ? 'on' : ''}`, onclick: () => setCat('') }, t('Todas')));
    for (const c of CATEGORIES) {
      if (!S.apps.some((a) => a.cats.includes(c.id))) continue;
      const b = catChip(c.id, { onclick: () => setCat(c.id) });
      if (st.cat === c.id) b.classList.add('on');
      chips.append(b);
    }
  }

  function hero(apps) {
    const picks = apps.filter((a) => a.shots.length).slice(0, mobile ? 5 : 3);
    if (!picks.length) return null;
    if (mobile) {
      return h('div', { class: 'hero-scroll' }, picks.map((a) => h('article', { class: 'hero-m', onclick: () => (location.hash = `#/app/${encodeURIComponent(a.pkg)}`) },
        bezel(a.shots[0], { lazy: false }),
        h('div', { class: 'hero-m-text' }, appIcon(a, 36), h('div', null, h('strong', null, a.title), h('span', { class: 'muted small clamp1' }, a.summary))))));
    }
    const [main, ...side] = picks;
    const open = (a) => () => (location.hash = `#/app/${encodeURIComponent(a.pkg)}`);
    return h('section', { class: 'hero' },
      h('article', { class: 'hero-main', onclick: open(main), tabindex: 0 },
        bezel(main.shots[0], { cls: 'bezel-lg', lazy: false }),
        h('div', { class: 'hero-text' },
          h('span', { class: 'eyebrow' }, t('Atualizada recentemente')),
          h('div', { class: 'hero-title' }, appIcon(main, 56), h('div', null, h('h2', null, main.title), h('span', { class: 'muted' }, main.author))),
          h('p', null, main.summary),
          h('div', { class: 'row gap' }, actionButton(main, { big: true }), catChip(main.cats[0])))),
      h('div', { class: 'hero-side' }, side.map((a) => h('article', { class: 'hero-mini', onclick: open(a), tabindex: 0 },
        bezel(a.shots[0]), h('div', { class: 'hero-mini-text' }, h('strong', null, a.title), h('span', { class: 'muted small clamp1' }, a.summary))))));
  }

  function shelf(title, apps, more, icon) {
    if (!apps.length) return null;
    return h('section', { class: 'shelf' },
      h('div', { class: 'shelf-head' }, h('h2', null, icon ? h('span', { class: `shelf-ic shelf-ic-${icon}` }, ic(icon, 17)) : null, title), more ? h('button', { class: 'link', onclick: more }, t('Ver todas'), ic('right', 15)) : null),
      h('div', { class: mobile ? 'shelf-scroll' : 'grid grid-4' }, apps.map((a) => appCard(a, { variant: 'grid' }))));
  }

  let io;
  function paintResults() {
    clear(results);
    io?.disconnect();
    if (S.storeState === 'loading' && !S.apps.length) { results.append(skeletonGrid(mobile ? 4 : 8)); countEl.textContent = t('A carregar a loja…'); return; }
    if (S.storeState === 'error' && !S.apps.length) {
      results.append(emptyState('store', t('A loja não carregou'), t('O CPZ precisa de internet para obter o catálogo oficial.'),
        h('button', { class: 'btn primary', onclick: () => loadStore(true) }, ic('refresh', 16), t('Tentar de novo'))));
      countEl.textContent = '';
      return;
    }
    const list = filtered(st);
    countEl.textContent = list.length === 1 ? t('1 app') : t('{n} apps', { n: list.length });
    if (isBrowse(st)) {
      const byNew = sortApps(S.apps, 'new');
      const n = mobile ? 10 : 4;
      const goSort = (id) => () => { setSort(id); const g = results.querySelectorAll('.grid, .list'); g[g.length - 1]?.previousElementSibling?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
      const stats = hasStats();
      results.append(
        hero(sortApps(S.apps, 'updated')) || '',
        stats ? shelf(t('Em alta'), sortApps(S.apps, 'trending').slice(0, n), goSort('trending'), 'bolt') : '',
        shelf(t('Novidades'), byNew.slice(0, n), goSort('new'), 'star') || '',
        stats ? shelf(t('Mais instaladas'), sortApps(S.apps, 'popular').slice(0, n), goSort('popular'), 'download') : '',
        h('div', { class: 'shelf-head' }, h('h2', null, t('Todas as apps')), countEl.cloneNode(true)));
    } else {
      const label = [st.cat ? catOf(st.cat).pt : '', st.q ? `“${st.q}”` : '', st.show === 'installed' ? t('instaladas') : st.show === 'available' ? t('por instalar') : '']
        .filter(Boolean).join(t(' · '));
      results.append(h('div', { class: 'shelf-head' }, h('h2', null, label || t('Resultados')), countEl.cloneNode(true),
        h('span', { class: 'spacer' }),
        (st.q || st.cat || st.show !== 'all') ? h('button', { class: 'link', onclick: () => { st.q = ''; st.cat = ''; st.show = 'all'; input.value = ''; writeQuery(st); paint(); } }, ic('x', 15), t('Limpar filtros')) : null));
      if (!list.length) {
        results.append(emptyState('search', t('Nada encontrado'), st.q ? t('Tenta outras palavras, o nome do autor ou o código de 4 letras da app.') : t('Não há apps com estes filtros.')));
        return;
      }
    }
    const grid = h('div', { class: mobile ? 'list' : 'grid' });
    results.append(grid);
    let shown = 0;
    const more = () => {
      const slice = list.slice(shown, shown + limit);
      shown += slice.length;
      for (const a of slice) grid.append(appCard(a, { variant: mobile ? 'row' : 'grid' }));
      if (shown >= list.length) io?.disconnect();
    };
    more();
    if (shown < list.length) {
      const sentinel = h('div', { class: 'sentinel' });
      results.append(sentinel);
      io = new IntersectionObserver((ents) => { if (ents.some((e) => e.isIntersecting)) more(); }, { rootMargin: '600px' });
      io.observe(sentinel);
    }
  }

  function paint() {
    if (mobile) paintChips(); else paintRail();
    paintResults();
  }

  // ── montagem ──
  clear(root);
  const refresh = h('button', { class: 'btn icon-btn', title: t('Atualizar catálogo'), onclick: async () => { refresh.classList.add('spin'); await loadStore(true); refresh.classList.remove('spin'); } }, ic('refresh', 18));
  if (mobile) {
    root.append(h('div', { class: 'store store-m' },
      h('div', { class: 'store-top' }, searchBox),
      chips,
      results));
  } else {
    root.append(h('div', { class: 'store' },
      rail,
      h('div', { class: 'store-main' },
        h('div', { class: 'store-top' }, searchBox, refresh),
        results)));
  }
  paint();

  const onSlash = (e) => {
    if (e.key === '/' && document.activeElement !== input && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) { e.preventDefault(); input.focus(); input.select(); }
  };
  document.addEventListener('keydown', onSlash);
  offs.push(() => document.removeEventListener('keydown', onSlash));
  offs.push(on('store', paint));
  offs.push(on('installed', () => { if (st.show !== 'all') paintResults(); }));
  if (!mobile && !st.q) setTimeout(() => input.focus({ preventScroll: true }), 50);
  return () => { offs.forEach((f) => f()); io?.disconnect(); };
}
