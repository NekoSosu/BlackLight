// Relatórios de problemas e reparação do sistema de pacotes do CPZ.
// Os relatórios vão para as Issues do GitHub do BlackLight (a lista de
// correções), com um diagnóstico sem tokens, palavras-passe nem IPs.
import { t } from './i18n.js';
import { h, ic, toast, dialog, copyText } from './util.js';
import { S, privCall, Cancelled, loadInstalled } from './state.js';

export const REPO = 'https://github.com/rwr0N1N/blacklight';
const MAX_URL = 7500;

const DPKG_RE = /dpkg was interrupted|dpkg --configure -a|dpkg foi interrompido/i;
export const isDpkgBroken = (msg) => DPKG_RE.test(String(msg || ''));

async function diag() {
  try { return await S.api.call('diag.report', {}, 30000); }
  catch (e) { return { error: e.message }; }
}

function browserInfo() {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '?';
  const br = (ua.match(/(Firefox|Edg|OPR|SamsungBrowser|Chrome|Safari)\/[\d.]+/) || ['?'])[0];
  return `${br} · ${os} · ${S.layout} · ${document.documentElement.lang || ''} · ${innerWidth}×${innerHeight}`;
}

function buildBody({ what, steps, context, d }) {
  const sys = d?.system || {};
  const lines = [
    '### What happened', what || '_(no description)_', '',
    steps ? '### Steps to reproduce\n' + steps + '\n' : '',
    context ? '### Error shown\n```\n' + context + '\n```\n' : '',
    '### Environment',
    `- BlackLight: ${d?.blacklight || window.CPZ_VERSION}`,
    `- CPZ: ${[sys.model, sys.os, sys.kernel].filter(Boolean).join(' · ') || '?'}`,
    `- Browser: ${browserInfo()}`,
    `- Package system: ${d?.dpkg_ok === false ? '⚠️ needs repair (dpkg interrupted)' : 'ok'}`,
    d?.apps ? `- Apps: ${Object.entries(d.apps).map(([k, v]) => `${k} ${v}`).join(', ')}` : '',
    d?.blackbox?.paragem_anterior ? `- Previous BlackLight stop: ${d.blackbox.paragem_anterior}` : '',
    '',
  ];
  const bad = ['reinicio-sem-fecho-limpo', 'falha-do-servico'].includes(d?.blackbox?.paragem_anterior);
  if (bad && d.blackbox.analise?.length) lines.push('<details open><summary>Analysis of the last unexpected restart</summary>\n\n```\n' + d.blackbox.analise.slice(0, 40).join('\n') + '\n```\n</details>');
  if (d?.blackbox?.cauda?.length) lines.push('<details><summary>BlackLight black box (last events)</summary>\n\n```\n' + d.blackbox.cauda.slice(-14).join('\n') + '\n```\n</details>');
  if (d?.log?.length) lines.push('<details><summary>BlackLight log (errors, last 24 h)</summary>\n\n```\n' + d.log.join('\n') + '\n```\n</details>');
  if (d?.dpkg_audit?.length) lines.push('\n```\n' + d.dpkg_audit.join('\n') + '\n```');
  return lines.filter((x) => x !== '').join('\n');
}

function issueUrl(title, body) {
  let b = body;
  let url;
  for (;;) {
    url = `${REPO}/issues/new?labels=bug&title=${encodeURIComponent(title)}&body=${encodeURIComponent(b)}`;
    if (url.length <= MAX_URL || b.length < 400) return url;
    b = b.slice(0, Math.floor(b.length * 0.8)) + '\n…';   // corta o fim (o log) até caber
  }
}

// Abre o formulário de relatório. context = texto do erro que o utilizador viu.
export async function openBugReport({ context = '', title = '' } = {}) {
  const what = h('textarea', { class: 'input', rows: 4, placeholder: t('O que aconteceu? O que esperavas que acontecesse?') });
  const steps = h('textarea', { class: 'input', rows: 3, placeholder: t('Passos para repetir (opcional)') });
  const pre = h('pre', { class: 'diag-pre' }, t('A recolher informação do CPZ…'));
  const body = h('div', { class: 'stack bug-form' },
    h('p', { class: 'muted' }, t('Os relatórios vão para a lista de correções do BlackLight no GitHub. Junta um diagnóstico do CPZ sem palavras-passe, tokens nem endereços.')),
    context ? h('p', { class: 'bug-ctx' }, ic('x', 14), context) : null,
    h('label', { class: 'field' }, h('span', null, t('Descrição')), what),
    h('label', { class: 'field' }, h('span', null, t('Passos')), steps),
    h('details', { class: 'diag' }, h('summary', null, t('Ver o diagnóstico que vai ser enviado')), pre));
  let d = null;
  diag().then((x) => { d = x; pre.textContent = JSON.stringify(x, null, 2); });
  setTimeout(() => what.focus(), 60);
  const act = await dialog({
    title: t('Reportar um problema'), body,
    actions: [
      { label: t('Cancelar'), value: false },
      { label: t('Copiar'), value: 'copy' },
      { label: t('Abrir no GitHub'), kind: 'primary', value: 'gh' },
    ],
  });
  if (!act) return;
  if (!d) d = await diag();
  const report = buildBody({ what: what.value.trim(), steps: steps.value.trim(), context, d });
  const ttl = title || (what.value.trim().split('\n')[0].slice(0, 70)) || (context ? context.slice(0, 70) : 'Bug report');
  if (act === 'copy') {
    await copyText(`# ${ttl}\n\n${report}`);
    toast(t('Relatório copiado. Podes colá-lo no GitHub, no chat ou onde preferires.'), 'ok', 5000);
  } else {
    window.open(issueUrl(ttl, report), '_blank', 'noopener');
  }
}

// Reparação do dpkg/apt (instalação interrompida)
export async function repairPackages({ ask = true } = {}) {
  if (ask) {
    const ok = await dialog({
      title: t('Reparar o sistema de pacotes'),
      body: t('Uma instalação ficou a meio no CPZ (por exemplo, uma atualização interrompida) e o sistema não deixa instalar mais nada até ser terminada. O BlackLight pode terminá-la agora. Pode demorar alguns minutos.'),
      actions: [{ label: t('Cancelar'), value: false }, { label: t('Reparar'), kind: 'primary', value: true }],
    });
    if (!ok) return false;
  }
  toast(t('A reparar… não desligues o CPZ.'), 'info', 8000);
  try {
    await privCall('sys.repair', {}, 1800000);
    toast(t('Reparado. Já podes instalar apps outra vez.'), 'ok', 6000);
    loadInstalled();
    return true;
  } catch (e) {
    if (e instanceof Cancelled) return false;
    toast(t('A reparação falhou: {msg}', { msg: e.message }), 'error', 8000,
      { label: t('Reportar'), onClick: () => openBugReport({ context: e.message, title: 'Repair failed' }) });
    return false;
  }
}

// Aviso de erro com o botão certo: "Reparar" se o dpkg estiver interrompido, senão "Reportar"
export function errorToast(msg, title = '') {
  if (isDpkgBroken(msg)) {
    toast(t('O sistema de pacotes do CPZ precisa de ser reparado.'), 'error', 10000, { label: t('Reparar'), onClick: () => repairPackages() });
  } else {
    toast(msg, 'error', 7000, { label: t('Reportar'), onClick: () => openBugReport({ context: msg, title }) });
  }
}
