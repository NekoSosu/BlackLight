import { t, LANG } from '../i18n.js';
import { h, ic, clear, fmtBytes, toast, confirmDialog, promptDialog } from '../util.js';
import { S } from '../state.js';
import { emptyState } from '../components.js';

const ICONS = { png: 'camera', jpg: 'camera', jpeg: 'camera', py: 'code', sh: 'terminal', js: 'code', txt: 'file', md: 'file', deb: 'store', wav: 'media', mp3: 'media' };

export function render(root, { layout, query }) {
  const mobile = layout === 'mobile';
  let path = query.get('path') || '';
  let hidden = localStorage.getItem('cpz.hidden') === '1';
  const listEl = h('div', { class: 'files' });
  const crumbs = h('nav', { class: 'crumbs', 'aria-label': t('Caminho') });
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true });
  const progress = h('div', { class: 'upload-progress', hidden: true }, h('div', { class: 'bar' }, h('div', { class: 'bar-fill' })), h('span', { class: 'small muted' }));

  const go = (p) => { path = p; history.replaceState(null, '', `#/files${p ? `?path=${encodeURIComponent(p)}` : ''}`); load(); };

  function paintCrumbs() {
    clear(crumbs);
    const parts = path ? path.split('/') : [];
    crumbs.append(h('button', { class: 'crumb', onclick: () => go('') }, ic('home', 15), 'home'));
    parts.forEach((p, i) => {
      crumbs.append(h('span', { class: 'crumb-sep' }, '/'), h('button', { class: 'crumb', onclick: () => go(parts.slice(0, i + 1).join('/')) }, p));
    });
  }

  async function load() {
    paintCrumbs();
    clear(listEl).append(h('div', { class: 'muted pad' }, t('A carregar…')));
    let res;
    try { res = await S.api.call('fs.list', { path }); }
    catch (e) { clear(listEl).append(emptyState('folder', t('Não foi possível abrir a pasta'), e.message)); return; }
    clear(listEl);
    if (!res.items.length) { listEl.append(emptyState('folder', t('Pasta vazia'), mobile ? t('Usa o botão Enviar para pôr aqui ficheiros.') : t('Arrasta ficheiros para aqui para os enviares para o CPZ.'))); return; }
    if (path) listEl.append(row({ name: '..', dir: true, up: true }));
    const items = res.items.filter((it) => hidden || !it.name.startsWith('.'));
    for (const it of items) listEl.append(row(it));
    if (items.length < res.items.length) listEl.append(h('div', { class: 'muted small pad' }, t('{n} ficheiros ocultos', { n: res.items.length - items.length })));
  }

  function row(it) {
    const full = it.up ? path.split('/').slice(0, -1).join('/') : (path ? `${path}/${it.name}` : it.name);
    const ext = it.name.split('.').pop().toLowerCase();
    const open = () => (it.dir ? go(full) : download(full));
    const actions = it.up ? null : h('div', { class: 'file-act' },
      it.dir ? null : h('button', { class: 'btn icon-btn', title: t('Descarregar'), onclick: (e) => { e.stopPropagation(); download(full); } }, ic('download', 16)),
      h('button', { class: 'btn icon-btn', title: t('Mudar o nome'), onclick: async (e) => {
        e.stopPropagation();
        const n = await promptDialog(t('Mudar o nome'), t('Novo nome'), it.name, t('Mudar'));
        if (n && n !== it.name) { try { await S.api.call('fs.rename', { path: full, name: n }); load(); } catch (err) { toast(err.message, 'error'); } }
      } }, ic('pencil', 16)),
      h('button', { class: 'btn icon-btn', title: t('Apagar'), onclick: async (e) => {
        e.stopPropagation();
        if (await confirmDialog(t('Apagar “{name}”?', { name: it.name }), it.dir ? t('A pasta e tudo o que tem dentro vão ser apagados.') : t('Esta ação não se pode desfazer.'), t('Apagar'), true)) {
          try { await S.api.call('fs.rm', { path: full }); toast(t('Apagado'), 'ok'); load(); } catch (err) { toast(err.message, 'error'); }
        }
      } }, ic('trash', 16)));
    return h('div', { class: `file-row ${it.dir ? 'is-dir' : ''}`, tabindex: 0, onclick: open, onkeydown: (e) => e.key === 'Enter' && open() },
      h('span', { class: 'file-ic' }, ic(it.up ? 'up' : it.dir ? 'folder' : ICONS[ext] || 'file', 18)),
      h('span', { class: 'file-name' }, it.up ? t('Pasta acima') : it.name),
      mobile || it.up ? null : h('span', { class: 'muted small mono file-size' }, it.dir ? '' : fmtBytes(it.size)),
      mobile || it.up ? null : h('span', { class: 'muted small file-date' }, new Date(it.mtime * 1000).toLocaleString(LANG, { dateStyle: 'short', timeStyle: 'short' })),
      actions);
  }

  function download(full) {
    const a = h('a', { href: S.api.url('/api/fs/get', { path: full }), download: full.split('/').pop() });
    document.body.append(a); a.click(); a.remove();
  }

  // Envia os ficheiros um a um, em stream (PUT), com progresso total
  async function upload(files) {
    if (!files?.length) return;
    const list = [...files];
    const total = list.reduce((n, f) => n + f.size, 0);
    let done = 0;
    progress.hidden = false;
    const bar = progress.querySelector('.bar-fill');
    const label = progress.querySelector('span');
    try {
      for (const f of list) {
        await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open('PUT', S.api.url('/api/fs/put', { path, name: f.name }));
          xhr.upload.onprogress = (e) => {
            const now = done + e.loaded;
            bar.style.width = `${total ? (now / total) * 100 : 0}%`;
            label.textContent = t('A enviar {name} · {a} de {b}', { name: f.name, a: fmtBytes(now), b: fmtBytes(total) });
          };
          xhr.onload = () => (xhr.status === 200 ? resolve() : reject(new Error(`${f.name}: ${xhr.status}`)));
          xhr.onerror = () => reject(new Error(`${f.name}: falhou`));
          xhr.send(f);
        });
        done += f.size;
      }
      toast(list.length > 1 ? t('{n} ficheiros enviados', { n: list.length }) : t('Ficheiro enviado'), 'ok');
    } catch (e) {
      toast(`Falhou o envio: ${e.message}`, 'error', 6000);
    } finally {
      progress.hidden = true;
      load();
    }
  }
  fileInput.addEventListener('change', () => { upload(fileInput.files); fileInput.value = ''; });

  const page = h('div', { class: 'page files-page' },
    h('div', { class: 'page-head row' },
      h('div', null, h('h1', null, t('Ficheiros')), mobile ? null : h('p', { class: 'muted' }, t('A tua pasta pessoal no CPZ'))),
      h('span', { class: 'spacer' }),
      h('button', { class: `btn icon-btn ${hidden ? 'on' : ''}`, title: t('Mostrar ficheiros ocultos'), onclick: (e) => {
        hidden = !hidden; localStorage.setItem('cpz.hidden', hidden ? '1' : '0'); e.currentTarget.classList.toggle('on', hidden); load();
      } }, ic('more', 18)),
      h('button', { class: 'btn', onclick: async () => {
        const n = await promptDialog(t('Nova pasta'), t('Nome da pasta'), '', t('Criar'));
        if (n) { try { await S.api.call('fs.mkdir', { path: path ? `${path}/${n}` : n }); load(); } catch (e) { toast(e.message, 'error'); } }
      } }, ic('plus', 16), mobile ? '' : t('Nova pasta')),
      h('button', { class: 'btn primary', onclick: () => fileInput.click() }, ic('upload', 16), t('Enviar')),
      fileInput),
    crumbs, progress, listEl);

  if (!mobile) {
    page.addEventListener('dragover', (e) => { e.preventDefault(); page.classList.add('drop'); });
    page.addEventListener('dragleave', (e) => { if (e.target === page) page.classList.remove('drop'); });
    page.addEventListener('drop', (e) => { e.preventDefault(); page.classList.remove('drop'); upload(e.dataTransfer.files); });
  }
  clear(root);
  root.append(page);
  load();
}
