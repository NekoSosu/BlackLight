import { t, LANGS, LANG, detect, getLangSetting, setLang } from '../i18n.js';
import { h, ic, clear, toast, confirmDialog, dialog, copyText } from '../util.js';
import { S, on, loadStore, privCall, Cancelled } from '../state.js';
import { emptyState } from '../components.js';
import { openBugReport, repairPackages, REPO } from '../bugreport.js';

function bars(signal) {
  const n = signal > 75 ? 4 : signal > 50 ? 3 : signal > 25 ? 2 : 1;
  return h('span', { class: 'wbars' }, [1, 2, 3, 4].map((k) => h('i', { class: k <= n ? 'on' : '' })));
}

function helpPanel() {
  const status = h('p', { class: 'muted small help-status' }, t('A verificar o sistema de pacotes…'));
  const repairBtn = h('button', { class: 'btn', hidden: true, onclick: async () => { if (await repairPackages()) check(); } }, ic('wrench', 16), t('Reparar'));
  async function check() {
    try {
      const d = await S.api.call('diag.report', {}, 30000);
      status.replaceChildren(d.dpkg_ok === false
        ? h('span', { class: 'bad' }, ic('x', 14), ' ', t('Há uma instalação interrompida. Repara antes de instalar apps.'))
        : h('span', { class: 'good' }, ic('check', 14), ' ', t('Sistema de pacotes em ordem')));
      repairBtn.hidden = d.dpkg_ok !== false;
    } catch { status.textContent = ''; }
  }
  check();
  return h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, h('h2', null, ic('bug', 18), t('Problemas?'))),
    h('p', null, t('Se algo não funcionar, conta-nos. Cada relatório entra na lista de correções do BlackLight.')),
    status,
    h('div', { class: 'row gap wrap' },
      h('button', { class: 'btn primary', onclick: () => openBugReport() }, ic('bug', 16), t('Reportar um problema')),
      repairBtn,
      h('a', { class: 'btn ghost', href: `${REPO}/issues`, target: '_blank', rel: 'noopener' }, ic('link', 16), t('Problemas conhecidos'))));
}

export function render(root, { layout, setTheme, getTheme, forget }) {
  const mobile = layout === 'mobile';
  const nets = h('div', { class: 'net-list' });

  async function scan(rescan = false) {
    clear(nets).append(h('div', { class: 'muted pad' }, t('A procurar redes…')));
    try {
      const list = await S.api.call('net.scan', { rescan }, 40000);
      clear(nets);
      if (!list.length) { nets.append(emptyState('wifi', t('Nenhuma rede encontrada'))); return; }
      for (const n of list) {
        nets.append(h('div', { class: `net ${n.active ? 'on' : ''}` },
          bars(n.signal),
          h('div', { class: 'net-text' }, h('strong', null, n.ssid), h('span', { class: 'muted small' }, n.active ? t('Ligado') : (n.security || t('Aberta')))),
          n.security ? ic('lock', 15) : null,
          n.active ? h('span', { class: 'badge ok' }, t('Ligado')) : h('button', { class: 'btn btn-sm', onclick: () => connect(n) }, t('Ligar'))));
      }
    } catch (e) { clear(nets).append(emptyState('wifi', t('Não foi possível procurar redes'), e.message)); }
  }

  async function connect(n) {
    let pw = '';
    if (n.security) {
      const input = h('input', { class: 'input', type: 'password', autocomplete: 'off', 'aria-label': 'Palavra-passe' });
      const body = h('div', null,
        h('p', { class: 'muted' }, t('Atenção: se o CPZ mudar de rede, esta página perde a ligação até estares na mesma rede.')),
        h('label', { class: 'field' }, h('span', null, t('Palavra-passe')), input));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') body.closest('.dialog').querySelector('.btn.primary').click(); });
      const ok = await dialog({ title: t('Ligar a “{ssid}”', { ssid: n.ssid }), body, actions: [{ label: t('Cancelar'), value: false }, { label: t('Ligar'), kind: 'primary', value: true }] });
      if (!ok) return;
      pw = input.value;
    }
    toast(t('A ligar a {ssid}…', { ssid: n.ssid }));
    try { await privCall('net.connect', { ssid: n.ssid, password: pw }, 70000); toast(t('Ligado a {ssid}', { ssid: n.ssid }), 'ok'); scan(); }
    catch (e) { if (!(e instanceof Cancelled)) toast(e.message, 'error', 6000); }
  }

  async function power(method, title, text, label) {
    if (!(await confirmDialog(title, text, label, true))) return;
    try { await (method === 'sys.restart_launcher' ? S.api.call(method) : privCall(method)); toast(t('Comando enviado'), 'ok'); }
    catch (e) { if (!(e instanceof Cancelled)) toast(e.message, 'error'); }
  }

  const theme = getTheme();
  const shareLink = `${location.origin}/#t=${encodeURIComponent(S.api.token)}`;
  const storeText = h('p', { class: 'muted' });
  const about = h('dl', { class: 'info' });
  const paintInfo = () => {
    const s = S.sys;
    storeText.textContent = t('Catálogo oficial do CardputerZero · {n} apps em cache.', { n: S.apps.length });
    clear(about).append(
      h('dt', null, t('Dispositivo')), h('dd', null, s?.hostname || t('—')),
      h('dt', null, t('Endereço')), h('dd', { class: 'mono' }, location.host),
      h('dt', null, t('Sistema')), h('dd', null, s?.os || t('—')),
      h('dt', null, 'Kernel'), h('dd', { class: 'mono' }, s?.kernel || t('—')),
      h('dt', null, 'cpzd'), h('dd', { class: 'mono' }, s?.cpzd || t('—')),
      h('dt', null, t('BlackLight')), h('dd', { class: 'mono' }, window.CPZ_VERSION),
      h('dt', null, t('Autor')), h('dd', null, h('a', { href: 'https://github.com/rwr0n1n', target: '_blank', rel: 'noopener' }, 'rwr0n1n', ic('link', 13))));
  };
  paintInfo();
  const offs = [on('sys', paintInfo), on('store', paintInfo)];
  clear(root);
  root.append(h('div', { class: 'page device-page' },
    h('div', { class: 'page-head' }, h('h1', null, t('Dispositivo')), mobile ? null : h('p', { class: 'muted' }, t('Rede, energia, loja e preferências'))),
    h('div', { class: 'settings' },
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, ic('wifi', 18), 'Wi-Fi'), h('span', { class: 'spacer' }),
          h('button', { class: 'btn btn-sm', onclick: () => scan(true) }, ic('refresh', 15), t('Procurar'))),
        nets),
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, ic('screen', 18), t('Abrir noutro aparelho'))),
        h('div', { class: 'qr-box' },
          h('img', { class: 'qr-img', src: S.api.url('/api/qr.svg', { data: shareLink }), alt: t('QR para abrir o BlackLight'), width: 168, height: 168 }),
          h('div', { class: 'stack' },
            h('p', null, t('Aponta a câmara do telemóvel para o código. Abre o BlackLight já ligado a este CPZ, sem escrever nada.')),
            h('p', { class: 'muted small' }, t('O código dá acesso total ao CPZ: mostra-o só a quem confias.')),
            h('button', { class: 'btn btn-sm', onclick: () => copyText(shareLink).then(() => toast(t('Endereço copiado'), 'ok')) }, ic('copy', 15), t('Copiar endereço'))))),
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, ic('power', 18), t('Energia'))),
        h('div', { class: 'stack' },
          h('button', { class: 'setting-btn', onclick: () => power('sys.restart_launcher', t('Reiniciar o launcher?'), t('O APPLaunch volta ao menu inicial.'), t('Reiniciar')) },
            ic('refresh', 18), h('span', null, h('strong', null, t('Reiniciar o launcher')), h('small', { class: 'muted' }, t('Rápido. Útil se o menu ficar preso.')))),
          h('button', { class: 'setting-btn', onclick: () => power('sys.reboot', t('Reiniciar o CPZ?'), t('A ligação cai durante cerca de um minuto.'), t('Reiniciar')) },
            ic('power', 18), h('span', null, h('strong', null, t('Reiniciar o CPZ')), h('small', { class: 'muted' }, t('Volta sozinho em cerca de um minuto.')))),
          h('button', { class: 'setting-btn danger-text', onclick: () => power('sys.poweroff', t('Desligar o CPZ?'), t('Para voltar a ligar tens de usar o botão do CPZ.'), t('Desligar')) },
            ic('power', 18), h('span', null, h('strong', null, t('Desligar')), h('small', { class: 'muted' }, t('Só volta com o botão físico.')))))),
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, ic('store', 18), t('Loja'))),
        storeText,
        h('button', { class: 'btn', onclick: async () => { toast(t('A atualizar o catálogo…')); await loadStore(true); toast(t('Catálogo atualizado: {n} apps', { n: S.apps.length }), 'ok'); } }, ic('refresh', 16), t('Atualizar catálogo agora'))),
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, ic('globe', 18), t('Idioma'))),
        h('select', { class: 'input select', 'aria-label': t('Idioma'), onchange: (e) => setLang(e.target.value) },
          h('option', { value: 'auto', selected: getLangSetting() === 'auto' }, t('Automático ({lang})', { lang: (LANGS.find((l) => l[0] === detect()) || ['', 'English'])[1] })),
          LANGS.map(([code, name]) => h('option', { value: code, selected: getLangSetting() === code }, name))),
        h('p', { class: 'muted small' }, t('Em automático, a app segue o idioma do teu telemóvel ou computador.'))),
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, ic('sun', 18), t('Aparência'))),
        h('div', { class: 'seg seg-lg' }, [['auto', t('Automático'), 'auto'], ['light', t('Claro'), 'sun'], ['dark', t('Escuro'), 'moon']].map(([v, l, i]) =>
          h('button', { class: theme === v ? 'on' : '', onclick: (e) => { setTheme(v); e.currentTarget.parentNode.querySelectorAll('button').forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); } }, ic(i, 15), l)))),
      helpPanel(),
      h('section', { class: 'panel panel-support' },
        h('div', { class: 'panel-head' }, h('h2', null, ic('heart', 18), t('Apoiar o projeto'))),
        h('p', null, t('O BlackLight é grátis e de código aberto. Foi desenhado e testado pelo rwr0n1n em hardware real, com a ajuda de ferramentas de IA.')),
        h('p', { class: 'muted small' }, t('Se te dá jeito, um café ajuda a pagar o hardware, o servidor do chat e as ferramentas de IA, e a manter novas apps a sair.')),
        h('div', { class: 'row gap wrap' },
          h('a', { class: 'btn primary', href: 'https://ko-fi.com/rwr0n1n', target: '_blank', rel: 'noopener' }, ic('heart', 16), t('Pagar-me um café')),
          h('a', { class: 'btn ghost', href: 'https://github.com/rwr0n1n', target: '_blank', rel: 'noopener' }, ic('star', 16), t('Dar uma estrela no GitHub')))),
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, h('h2', null, ic('device', 18), t('Sobre'))),
        about,
        h('button', { class: 'btn ghost danger-text', onclick: async () => {
          if (await confirmDialog(t('Esquecer este CPZ?'), t('Vais precisar do endereço com o código para voltar a ligar.'), t('Esquecer'), true)) forget();
        } }, ic('x', 16), t('Esquecer este CPZ'))))));
  scan();
  S.api.call('sys.info').then((i) => { S.sys = i; paintInfo(); }).catch(() => {});
  return () => offs.forEach((f) => f());
}
