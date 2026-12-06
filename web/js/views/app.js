import { t, LANG } from '../i18n.js';
import { h, ic, clear, fmtNum, fmtBytes, fmtDate, fmtAgo, toast, copyText, confirmDialog } from '../util.js';
import { S, on, removeApp, hwCaps } from '../state.js';
import { PERMISSIONS, catOf } from '../catalog.js';
import { appIcon, actionButton, bezel, catChip, appCard, emptyState } from '../components.js';
import { pixelView, qualitySeg } from '../upscale.js';

// Visualizador de screenshots em ecrã inteiro (escala inteira, pixel-perfect)
export function lightbox(shots, start = 0, title = '') {
  let i = start;
  const img = pixelView(shots[i], { alt: title, cls: 'lb-img' });
  const counter = h('span', { class: 'lb-count' });
  const quality = qualitySeg('seg-dark');
  const show = () => {
    img._setSrc?.(shots[i]);
    counter.textContent = `${i + 1} / ${shots.length}`;
    fit();
  };
  const fit = () => {
    const s = Math.max(1, Math.min((innerWidth - 120) / 320, (innerHeight - 160) / 170));
    img.style.width = `${Math.round(320 * s)}px`;
    img.style.height = `${Math.round(170 * s)}px`;
  };
  const go = (d) => { i = (i + d + shots.length) % shots.length; show(); };
  const close = () => { img._dispose?.(); quality._dispose?.(); wrap.remove(); document.removeEventListener('keydown', onKey, true); removeEventListener('resize', fit); };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
  };
  const wrap = h('div', { class: 'lightbox', onclick: (e) => { if (e.target === wrap) close(); } },
    h('button', { class: 'lb-btn lb-close', onclick: close, 'aria-label': t('Fechar') }, ic('x', 22)),
    shots.length > 1 ? h('button', { class: 'lb-btn lb-prev', onclick: () => go(-1), 'aria-label': t('Anterior') }, ic('left', 26)) : null,
    h('div', { class: 'lb-frame' }, img),
    shots.length > 1 ? h('button', { class: 'lb-btn lb-next', onclick: () => go(1), 'aria-label': t('Seguinte') }, ic('right', 26)) : null,
    h('div', { class: 'lb-bar' }, h('strong', null, title), counter, quality));
  document.body.append(wrap);
  document.addEventListener('keydown', onKey, true);
  addEventListener('resize', fit);
  show();
}

function gallery(app, mobile) {
  const shots = app.shots;
  if (!shots.length) return h('div', { class: 'gallery' }, bezel(null, { cls: 'bezel-lg' }));
  if (mobile) {
    return h('div', { class: 'gallery-m' }, shots.map((s, i) => h('div', { class: 'gallery-m-item', onclick: () => lightbox(shots, i, app.title) }, bezel(s, { lazy: i > 1 }))));
  }
  let i = 0;
  const mainImg = pixelView(shots[0], { alt: t('Screenshot de {name}', { name: app.title }), cls: 'gal-canvas' });
  const thumbs = shots.map((s, k) => h('button', { class: 'thumb', onclick: () => set(k), 'aria-label': `Screenshot ${k + 1}` }, h('img', { src: s, width: 320, height: 170, alt: '', loading: 'lazy' })));
  const set = (k) => {
    i = (k + shots.length) % shots.length;
    mainImg._setSrc?.(shots[i]);
    thumbs.forEach((t, n) => t.classList.toggle('on', n === i));
  };
  set(0);
  const main = h('div', { class: 'bezel bezel-xl', onclick: () => lightbox(shots, i, app.title), title: t('Ver em grande') },
    h('div', { class: 'bezel-screen' }, mainImg),
    shots.length > 1 ? h('button', { class: 'gal-nav gal-prev', onclick: (e) => { e.stopPropagation(); set(i - 1); }, 'aria-label': t('Anterior') }, ic('left', 20)) : null,
    shots.length > 1 ? h('button', { class: 'gal-nav gal-next', onclick: (e) => { e.stopPropagation(); set(i + 1); }, 'aria-label': t('Seguinte') }, ic('right', 20)) : null,
    h('span', { class: 'gal-zoom' }, ic('expand', 15)));
  const el = h('div', { class: 'gallery' }, main, shots.length > 1 ? h('div', { class: 'thumbs' }, thumbs) : null);
  el._step = (d) => set(i + d);
  return el;
}

function infoRows(app) {
  const inst = S.installed.get(app.pkg);
  const rows = [
    [t('Pacote'), h('span', { class: 'mono' }, app.pkg)],
    [t('Versão'), h('span', { class: 'mono' }, app.version || t('—'))],
    inst ? [t('Instalada'), h('span', { class: 'mono' }, inst.version)] : null,
    [t('Tamanho'), fmtBytes(app.size)],
    app.dl != null ? [t('Downloads'), h('span', null, fmtNum(app.dl), app.week ? h('span', { class: 'muted small' }, ` · ${t('+{n} esta semana', { n: fmtNum(app.week) })}`) : null)] : null,
    [t('Licença'), app.license || t('—')],
    [t('Publicada'), fmtDate(app.published)],
    [t('Atualizada'), `${fmtDate(app.updated)}`],
    app.share ? [t('Código'), h('button', { class: 'code-pill', title: t('Copiar código'), onclick: () => copyText(app.share).then(() => toast(t('Código copiado'), 'ok')) }, app.share, ic('copy', 13))] : null,
    app.source ? [t('Código-fonte'), h('a', { href: app.source, target: '_blank', rel: 'noopener' }, app.source.replace(/^https?:\/\/(www\.)?/, '').replace(/^github\.com\//, ''), ic('link', 13))] : null,
  ].filter(Boolean);
  return h('dl', { class: 'info' }, rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)]));
}

function permsBlock(app) {
  const on_ = PERMISSIONS.filter((p) => app.perms[p.id]);
  if (!on_.length) return h('p', { class: 'perm-none' }, ic('shield', 16), t('Não pede permissões especiais'));
  const items = on_.map((p) => h('li', { 'data-perm': p.id }, ic(p.icon, 16), p.pt));
  if (app.perms.camera) {                  // marca a câmara se este CPZ não tem
    hwCaps().then((caps) => {
      const li = items.find((x) => x.dataset.perm === 'camera');
      if (caps && !caps.camera && li) { li.classList.add('perm-warn'); li.append(h('small', null, ` · ${t('este CPZ não tem câmara')}`)); }
    });
  }
  return h('ul', { class: 'perms' }, items);
}

function related(app, mobile) {
  const sameAuthor = S.apps.filter((a) => a.author === app.author && a.pkg !== app.pkg).slice(0, 4);
  const sameCat = S.apps.filter((a) => a.pkg !== app.pkg && a.cats.includes(app.cats[0]) && a.author !== app.author)
    .sort((a, b) => (b.updated || '').localeCompare(a.updated || '')).slice(0, mobile ? 8 : 4);
  const row = (title, list) => list.length ? h('section', { class: 'shelf' },
    h('div', { class: 'shelf-head' }, h('h2', null, title)),
    h('div', { class: mobile ? 'shelf-scroll' : 'grid grid-4' }, list.map((a) => appCard(a)))) : null;
  return [row(t('Mais de {name}', { name: app.author }), sameAuthor), row(t('Mais em {cat}', { cat: catOf(app.cats[0]).pt }), sameCat)];
}

// Tradução no próprio aparelho (API Translator do Chrome), quando existe
function translateSlot(app, lead, body) {
  const slot = h('span');
  const target = LANG.split('-')[0];
  if (target === 'en' || app.localized || !('Translator' in self)) return slot;
  (async () => {
    try {
      const avail = await self.Translator.availability({ sourceLanguage: 'en', targetLanguage: target });
      if (avail === 'unavailable') return;
      const btn = h('button', { class: 'btn btn-sm ghost', onclick: async () => {
        btn.disabled = true;
        btn.replaceChildren(ic('globe', 15), t('A traduzir…'));
        try {
          const tr = await self.Translator.create({ sourceLanguage: 'en', targetLanguage: target });
          lead.textContent = await tr.translate(app.summary);
          if (body) body.textContent = (await Promise.all(app.description.replace(/\r\n/g, '\n').split('\n').map((l) => (l.trim() ? tr.translate(l) : l)))).join('\n');
          btn.replaceChildren(ic('check', 15), t('Traduzido'));
        } catch (e) {
          btn.disabled = false;
          btn.replaceChildren(ic('globe', 15), t('Traduzir'));
          toast(e.message, 'error');
        }
      } }, ic('globe', 15), t('Traduzir'));
      slot.append(btn);
    } catch { /* sem tradutor */ }
  })();
  return slot;
}

export function renderDetail(root, pkg, { layout, onClose }) {
  const mobile = layout === 'mobile';
  const offs = [];
  let gal;

  function paint() {
    root.querySelectorAll('.pv-canvas').forEach((c) => c._dispose?.());
    clear(root);
    const app = S.byPkg.get(pkg);
    if (!app) {
      root.append(emptyState('store', S.storeState === 'ready' ? t('App não encontrada') : t('A carregar…'),
        S.storeState === 'ready' ? t('Não há nenhuma app “{pkg}” na loja.', { pkg }) : ''));
      return;
    }
    const inst = S.installed.get(app.pkg);
    const removeBtn = inst ? h('button', {
      class: 'btn ghost danger-text', onclick: async () => {
        if (await confirmDialog(t('Remover {name}?', { name: app.title }), t('A app sai do CPZ e do menu do launcher.'), t('Remover'), true)) removeApp(app.pkg);
      },
    }, ic('trash', 16), t('Remover')) : null;

    const head = h('header', { class: 'detail-head' },
      appIcon(app, mobile ? 72 : 96),
      h('div', { class: 'detail-title' },
        h('h1', null, app.title),
        h('button', { class: 'link author', onclick: () => (location.hash = `#/store?q=${encodeURIComponent(app.author)}`) }, ic('user', 14), app.author),
        h('div', { class: 'row gap-s wrap' }, app.cats.map((c) => catChip(c, { small: true, onclick: () => (location.hash = `#/store?cat=${encodeURIComponent(c)}`) })),
          h('span', { class: 'muted small' }, t('Atualizada {ago}', { ago: fmtAgo(app.updated) })))),
      mobile ? null : h('div', { class: 'detail-actions' }, actionButton(app, { big: true }), removeBtn));

    gal = gallery(app, mobile);
    const descBody = app.description && app.description !== app.summary ? h('div', { class: 'desc' }, app.description.replace(/\r\n/g, '\n')) : null;
    const lead = h('p', { class: 'lead' }, app.summary);
    const desc = h('section', { class: 'detail-desc' },
      h('div', { class: 'row gap' }, h('h2', null, t('Sobre esta app')), h('span', { class: 'spacer' }), translateSlot(app, lead, descBody)),
      lead,
      descBody);
    const side = h('aside', { class: 'detail-side' },
      h('div', { class: 'panel' }, h('h3', null, t('Permissões')), permsBlock(app)),
      h('div', { class: 'panel' }, h('h3', null, t('Informação')), infoRows(app)));

    root.append(h('div', { class: `detail ${mobile ? 'detail-m' : ''}` },
      mobile ? h('div', { class: 'detail-bar' }, h('button', { class: 'btn icon-btn', onclick: onClose, 'aria-label': t('Voltar') }, ic('left', 20)), h('strong', { class: 'clamp1' }, app.title)) : null,
      head,
      gal,
      h('div', { class: 'detail-cols' }, desc, side),
      related(app, mobile),
      mobile ? h('div', { class: 'detail-sticky' }, removeBtn, actionButton(app, { big: true })) : null));
  }

  paint();
  offs.push(on('store', paint));
  offs.push(on('installed', paint));
  const onKey = (e) => {
    if (/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) return;
    if (e.key === 'ArrowRight') gal?._step?.(1);
    if (e.key === 'ArrowLeft') gal?._step?.(-1);
  };
  document.addEventListener('keydown', onKey);
  offs.push(() => document.removeEventListener('keydown', onKey));
  return () => { offs.forEach((f) => f()); root.querySelectorAll('.pv-canvas').forEach((c) => c._dispose?.()); };
}
