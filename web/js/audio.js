// Som do CPZ no PC/telemóvel: PCM s16 por WebSocket, tocado com Web Audio.
// Agenda blocos curtos (~40 ms) com um pequeno avanço para absorver falhas do Wi-Fi.
// Funciona também em páginas HTTP (não depende de AudioWorklet).
import { S } from './state.js';

const LEAD = 0.12;   // segundos de margem antes de tocar
const MAX = 0.45;    // acima disto, salta para a frente (evita atraso acumulado)

export class AudioPlayer {
  constructor() {
    this.ctx = null;
    this.gain = null;
    this.next = 0;
    this.on = false;
    this.volume = Number(localStorage.getItem('cpz.vol') ?? 0.9);
    this.off = null;
    this.cpzMuted = false;
  }

  // Sempre a melhor qualidade: 48 kHz stereo
  async start() {
    const rate = 48000;
    const ch = 2;
    this.stop();
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC({ sampleRate: rate, latencyHint: 'interactive' });
    await this.ctx.resume();
    this.gain = this.ctx.createGain();
    this.gain.gain.value = this.volume;
    this.gain.connect(this.ctx.destination);
    this.next = 0;
    this.on = true;
    this.off = S.api.on('binary', (buf) => this.feed(buf));
    const r = await S.api.keep('audio.start', { rate, ch });
    if (r) this.cpzMuted = !!r.muted;
    return r;
  }

  feed(buf) {
    if (!this.on || !this.ctx) return;
    const dv = new DataView(buf);
    if (dv.getUint8(0) !== 2) return;
    const ch = dv.getUint8(1), rate = dv.getUint32(2, true);
    const pcm = new Int16Array(buf, 6, (buf.byteLength - 6) >> 1);
    const frames = Math.floor(pcm.length / ch);
    if (!frames) return;
    const ab = this.ctx.createBuffer(ch, frames, rate);
    for (let c = 0; c < ch; c++) {
      const out = ab.getChannelData(c);
      for (let i = 0, j = c; i < frames; i++, j += ch) out[i] = pcm[j] / 32768;
    }
    const now = this.ctx.currentTime;
    if (this.next < now + 0.01 || this.next - now > MAX) this.next = now + LEAD;
    const src = this.ctx.createBufferSource();
    src.buffer = ab;
    src.connect(this.gain);
    src.start(this.next);
    this.next += ab.duration;
  }

  setVolume(v) {
    this.volume = v;
    localStorage.setItem('cpz.vol', String(v));
    if (this.gain) this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  stop() {
    if (this.off) { this.off(); this.off = null; }
    if (this.on) S.api.drop('audio.start', 'audio.stop');
    this.on = false;
    if (this.ctx) { this.ctx.close().catch(() => {}); this.ctx = null; }
  }
}

export const player = new AudioPlayer();
