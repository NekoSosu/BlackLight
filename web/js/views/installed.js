import { t } from '../i18n.js';
import { h, ic, clear, fmtBytes, confirmDialog, dialog, toast } from '../util.js';
import { S, on, emit, loadInstalled, installApp, removeApp, privCall, Cancelled } from '../state.js';
import { appIcon, actionButton, emptyState, catChip, STAGES } from '../components.js';

// Envia um .deb para o CPZ, mostra o que lá está e, se o utilizador confirmar, instala-o
function sendDeb(file, onPct) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', S.api.url('/api/apps/upload', { name: file.name }));
    xhr.upload.onprogress = (e) => e.lengthComputable && onPct(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let j = {};
      try { j = JSON.parse(xhr.responseText); } catch { /* resposta sem JSON */ }
      xhr.status === 200 ? resolve(j) : reject(new Error(j.error || `${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error(t('o envio falhou')));
    xhr.send(file);
  });
}

async function installDeb(file, setBusy) {
  let info;
  try {
    setBusy(0);
    info = await sendDeb(file, setBusy);
  } catch (e) {
    toast(e.message, 'error', 6000);
    return;
  } finally {
    setBusy(null);
  }
  const rows = [
    [t('Pacote'), info.package],
    [t('Versão'), info.version],
    [t('Tamanho'), fmtBytes(info.size)],
    info.maintainer ? [t('Autor'), info.maintainer] : null,
  ].filter(Boolean);
  const same = info.installed && info.installed === info.version;
  const body = h('div', { class: 'stack' },
    info.description ? h('p', null, info.description) : null,
    h('dl', { class: 'deb-info' }, rows.flatMap(([k, v]) => [h('dt', { class: 'muted small' }, k), h('dd', { class: 'mono small' }, v)])),
    info.installed ? h('p', { class: 'muted small' }, same ? t('Esta versão já está instalada. Vai ser reinstalada.') : t('Já tens a versão {v}. Vai ser substituída.', { v: info.installed })) : null,
    !info.launcher ? h('p', { class: 'muted small' }, t('Não é uma app do menu do CPZ: é um pacote do sistema.')) : null,
    h('p', { class: 'muted small deb-warn' }, ic('lock', 13), ' ', t('Um .deb corre com permissões de root ao instalar. Instala apenas ficheiros em que confias.')));
  const label = same ? t('Reinstalar') : info.installed ? t('Atualizar') : t('Instalar');
  const ok = await dialog({ title: t('Instalar {name}?', { name: info.package }), body, actions: [{ label: t('Cancelar'), value: false }, { label, kind: 'primary', value: true }] });
  if (!ok) return;
  const pkg = info.package;
  S.progress.set(pkg, { package: pkg, stage: 'queued', pct: 0, msg: 'A preparar…' });
  emit('progress', { package: pkg });
  try { await privCall('apps.install_local', { id: info.id }); }
  catch (e) {
    S.progress.delete(pkg); emit('progress', { package: pkg });
    if (!(e instanceof Cancelled)) import('../bugreport.js').then((m) => m.errorToast(e.message, `Local install failed: ${pkg}`));
  }
}

export function render(root, { layout }) {
  const mobile = layout === 'mobile';
  const offs = [];
  const body = h('div', { class: 'page' });
  const debInput = h('input', { type: 'file', hidden: true });
  const debBtn = h('button', { class: 'btn', onclick: () => debInput.click() }, ic('upload', 16), t('Instalar .deb'));
  const setBusy = (pct) => {
    debBtn.dataset.up = pct != null ? '1' : '';
    debBtn.disabled = pct != null || S.progress.size > 0;
    debBtn.lastChild.textContent = pct == null ? t('Instalar .deb') : t('A enviar… {n}%', { n: pct });
  };
  debInput.addEventListener('change', () => { const f = debInput.files[0]; debInput.value = ''; if (f) installDeb(f, setBusy); });

  function paint() {
    clear(body);
    const list = [...S.installed.values()].map((x) => ({ inst: x, app: S.byPkg.get(x.package) }))
      .sort((a, b) => (b.inst.update - a.inst.update) || (a.app?.title || a.inst.name).localeCompare(b.app?.title || b.inst.name));
    const ups = list.filter((x) => x.inst.update);
    const jobs = [...S.progress.values()];
    debBtn.disabled = jobs.length > 0 || debBtn.dataset.up === '1';
    const head = h('div', { class: 'page-head row' },
      h('div', null, h('h1', null, t('Instaladas')), h('p', { class: 'muted' }, t('{n} apps no CPZ', { n: list.length }) + (ups.length ? ` · ${t('{n} com atualização', { n: ups.length })}` : ''))),
      h('span', { class: 'spacer' }),
      jobs.length ? h('span', { class: 'job-pill', role: 'status' }, h('i', { class: 'spin' }),
        `${STAGES[jobs[0].stage] || t('A trabalhar')} ${S.byPkg.get(jobs[0].package)?.title || jobs[0].package}…${jobs.length > 1 ? ` (+${jobs.length - 1})` : ''}`) : null,
      debBtn, debInput,
      h('button', { class: 'btn icon-btn', title: t('Recarregar'), onclick: loadInstalled }, ic('refresh', 18)),
      ups.length ? h('button', { class: 'btn primary', disabled: jobs.length > 0, onclick: () => ups.forEach((u) => installApp(u.inst.package)) }, ic('refresh', 16), t('Atualizar todas ({n})', { n: ups.length })) : null);
    body.append(head);
    if (!list.length) {
      body.append(emptyState('installed', t('Ainda sem apps da loja'), t('Instala a primeira a partir da Loja.'),
        h('button', { class: 'btn primary', onclick: () => (location.hash = '#/store') }, ic('store', 16), t('Abrir a loja'))));
      return;
    }
    const table = h('div', { class: mobile ? 'list' : 'table-list' });
    for (const { inst, app } of list) {
      const a = app || { pkg: inst.package, title: inst.name, icon: '', cats: [], author: '' };
      const prog = S.progress.get(inst.package);
      const remove = (inst.system && !inst.removable) ? null : h('button', {
        disabled: !!prog,
        class: 'btn icon-btn', title: t('Remover'), onclick: async (e) => {
          e.stopPropagation();
          if (S.progress.has(inst.package)) return;
          if (await confirmDialog(t('Remover {name}?', { name: a.title }), inst.system ? t('O pacote é desinstalado do CPZ (apt remove).') : t('A app sai do CPZ e do menu do launcher.'), t('Remover'), true)) removeApp(inst.package);
        },
      }, ic('trash', 17));
      const open = () => app && (location.hash = `#/app/${encodeURIComponent(inst.package)}`);
      table.append(h('article', { class: `inst-row ${app ? 'clickable' : ''} ${prog ? 'busy' : ''}`, onclick: open },
        appIcon(a, 44),
        h('div', { class: 'inst-text' },
          h('strong', null, a.title),
          h('span', { class: 'muted small' }, app ? a.author : inst.system ? t('Pacote do sistema') : t('Fora da loja oficial'))),
        mobile ? null : h('div', { class: 'inst-cat' }, a.cats?.[0] ? catChip(a.cats[0], { small: true }) : null),
        h('div', { class: 'inst-ver mono small' },
          h('span', null, inst.version),
          inst.update ? h('span', { class: 'upd' }, ic('up', 12), inst.latest) : null),
        mobile ? null : h('span', { class: 'muted small mono inst-size' }, inst.size ? fmtBytes(inst.size * 1024) : ''),
        h('div', { class: 'inst-act' }, !prog && app && inst.update ? actionButton(a) : null, remove)));
    }
    body.append(table);
  }

  clear(root);
  root.append(body);
  paint();
  loadInstalled();
  offs.push(on('installed', paint), on('store', paint), on('progress', paint));
  return () => offs.forEach((f) => f());
}
