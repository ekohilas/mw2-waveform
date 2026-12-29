// The soundtrack: plays a part of it in a loop, and tells the page where it is.
//
// While the sound is on, it is the page's clock, so the picture can't drift
// away from it. With the sound off, the page keeps its own time.

export const LENGTH = 432432 / 48000;            // seconds, as long as the 270 drawings
const FADE = 0.03;                               // seconds, against clicks

export class Soundtrack {
  on = false;
  buffer = null;
  #ctx = null; #source = null; #gain = null; #lead = 0; #loop = [0, LENGTH]; #from = 0; #since = 0;

  /** `loudest`: where the loudest sample belongs, 0..1. A decoder may add some silence at the start, which this finds. */
  async load(url, loudest) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`fetch ${res.url}: ${res.status}`);
    this.buffer = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await res.arrayBuffer());
    const parts = [...Array(this.buffer.numberOfChannels).keys()].map((c) => this.buffer.getChannelData(c));
    this.samples = parts[0].map((v, i) => parts.reduce((sum, p) => sum + p[i], 0) / parts.length);
    let top = 0;
    for (let i = 1; i < this.samples.length; i++) if (Math.abs(this.samples[i]) > Math.abs(this.samples[top])) top = i;
    const lead = top / this.buffer.sampleRate - loudest * LENGTH;
    this.#lead = Math.abs(lead) < 0.12 ? lead : 0;
  }

  /** Call from a tap: browsers don't let a page make a sound before one. */
  allow() {
    if (navigator.audioSession) navigator.audioSession.type = 'playback';   // or an iPhone's silent switch mutes it
    this.#ctx ??= new AudioContext();
    this.#ctx.resume();
  }

  /** Play from `at`, looping over [from, to]. A loop without length is silence. */
  play(at, loop) {
    this.stop();
    this.#loop = loop;
    this.#from = Math.min(Math.max(at, loop[0]), loop[1]);
    if (!this.on || !this.buffer || loop[1] - loop[0] < 0.1) return;
    const ctx = this.#ctx, gain = this.#gain = ctx.createGain(), source = this.#source = ctx.createBufferSource();
    source.buffer = this.buffer;
    source.loop = true;
    source.loopStart = loop[0] + this.#lead;
    source.loopEnd = loop[1] + this.#lead;
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(1, ctx.currentTime + FADE);
    source.connect(gain).connect(ctx.destination);
    source.start(0, this.#from + this.#lead);
    this.#since = ctx.currentTime;
  }

  stop() {
    if (!this.#source) return;
    const end = this.#ctx.currentTime + FADE;
    this.#gain.gain.cancelScheduledValues(0);
    this.#gain.gain.setTargetAtTime(0, this.#ctx.currentTime, FADE / 4);
    this.#source.stop(end);
    this.#source = null;
  }

  /** Whether the sound is running, and so is the clock to go by. */
  get running() { return !!this.#source && this.#ctx.state === 'running'; }

  /** What is heard now, in seconds of the clip. */
  get time() {
    const [a, b] = this.#loop, late = this.#ctx.outputLatency || this.#ctx.baseLatency || 0;
    const t = this.#from + Math.max(0, this.#ctx.currentTime - this.#since - late);
    return t < b ? t : a + (t - a) % (b - a);
  }

  /** n samples around t, `seconds` wide in all, or null before the sound has arrived. */
  around(t, seconds, n) {
    if (!this.buffer) return null;
    const rate = this.buffer.sampleRate, first = (t + this.#lead - seconds / 2) * rate, step = seconds * rate / (n - 1);
    return Float32Array.from({ length: n }, (_, i) => this.samples[Math.round(first + i * step)] || 0);
  }
}
