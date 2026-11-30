import { t } from '../i18n.js';
import { h, ic, clear, fmtBytes, confirmDialog } from '../util.js';
import { S, on, loadInstalled, installApp, removeApp } from '../state.js';
import { appIcon, actionButton, emptyState, catChip } from '../components.js';

export function render(root, { layout }) {
  const mobile = layout === 'mobile';
  const offs = [];
  const body = h('div', { class: 'page' });

  function paint() {
    clear(body);
    const list = [...S.installed.values()].map((x) => ({ inst: x, app: S.byPkg.get(x.package) }))
      .sort((a, b) => (b.inst.update - a.inst.update) || (a.app?.title || a.inst.name).localeCompare(b.app?.title || b.inst.name));
    const ups = list.filter((x) => x.inst.update);
    const head = h('div', { class: 'page-head row' },
      h('div', null, h('h1', null, t('Instaladas')), h('p', { class: 'muted' }, t('{n} apps no CPZ', { n: list.length }) + (ups.length ? ` · ${t('{n} com atualização', { n: ups.length })}` : ''))),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn icon-btn', title: t('Recarregar'), onclick: loadInstalled }, ic('refresh', 18)),
      ups.length ? h('button', { class: 'btn primary', onclick: () => ups.forEach((u) => installApp(u.inst.package)) }, ic('refresh', 16), t('Atualizar todas ({n})', { n: ups.length })) : null);
    body.append(head);
    if (!list.length) {
      body.append(emptyState('installed', t('Ainda sem apps da loja'), t('Instala a primeira a partir da Loja.'),
        h('button', { class: 'btn primary', onclick: () => (location.hash = '#/store') }, ic('store', 16), t('Abrir a loja'))));
      return;
    }
    const table = h('div', { class: mobile ? 'list' : 'table-list' });
    for (const { inst, app } of list) {
      const a = app || { pkg: inst.package, title: inst.name, icon: '', cats: [], author: '' };
      const remove = h('button', {
        class: 'btn icon-btn', title: t('Remover'), onclick: async (e) => {
          e.stopPropagation();
          if (await confirmDialog(t('Remover {name}?', { name: a.title }), t('A app sai do CPZ e do menu do launcher.'), t('Remover'), true)) removeApp(inst.package);
        },
      }, ic('trash', 17));
      const open = () => app && (location.hash = `#/app/${encodeURIComponent(inst.package)}`);
      table.append(h('article', { class: `inst-row ${app ? 'clickable' : ''}`, onclick: open },
        appIcon(a, 44),
        h('div', { class: 'inst-text' },
          h('strong', null, a.title),
          h('span', { class: 'muted small' }, app ? a.author : t('Fora da loja oficial'))),
        mobile ? null : h('div', { class: 'inst-cat' }, a.cats?.[0] ? catChip(a.cats[0], { small: true }) : null),
        h('div', { class: 'inst-ver mono small' },
          h('span', null, inst.version),
          inst.update ? h('span', { class: 'upd' }, ic('up', 12), inst.latest) : null),
        mobile ? null : h('span', { class: 'muted small mono inst-size' }, inst.size ? fmtBytes(inst.size * 1024) : ''),
        h('div', { class: 'inst-act' }, app && inst.update ? actionButton(a) : null, remove)));
    }
    body.append(table);
  }

  clear(root);
  root.append(body);
  paint();
  loadInstalled();
  offs.push(on('installed', paint), on('store', paint));
  return () => offs.forEach((f) => f());
}
