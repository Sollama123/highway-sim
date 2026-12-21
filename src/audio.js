// Procedural vehicle audio for the highway sim. Everything is synthesized with the
// Web Audio API — no audio files. The AudioContext is created lazily in resume() so
// browser autoplay policy is respected; every other method is a no-op before that.

const MASTER_GAIN = 0.5;
const SMOOTH = 0.05; // default AudioParam glide in seconds

const clamp = (v, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);

export class GameAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    // All populated in _build(); null until resume().
    this.master = null;
    this.noiseBuf = null;
    this.engine = null;
    this.screech = null;
    this.turbo = null;
    this.wind = null;
    this.reverse = null;
  }

  get ready() {
    return this.ctx !== null;
  }

  // Call from a user gesture (click/keydown). Idempotent; also un-suspends the context.
  resume() {
    if (!this.ctx) {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this._build();
    }
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }

  _build() {
    const ctx = this.ctx;

    // master -> compressor -> destination keeps engine + screech + crash from clipping.
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : MASTER_GAIN;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 20;
    comp.ratio.value = 6;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;
    this.master.connect(comp).connect(ctx.destination);

    this.noiseBuf = this._makeNoise(2);

    this._buildEngine();
    this._buildScreech();
    this._buildTurbo();
    this._buildWind();
    this._buildReverse();
  }

  // 2 s of white noise, independent L/R channels — the one buffer every noise voice shares.
  _makeNoise(seconds) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const buf = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  _noise() {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    return src;
  }

  _buildEngine() {
    const ctx = this.ctx;

    // tanh soft clip: adds exhaust grit and normalises output near ±1.
    const n = 1024;
    const curve = new Float32Array(n);
    const drive = 2.4;
    const norm = Math.tanh(drive);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(drive * x) / norm;
    }

    const pre = ctx.createGain();
    pre.gain.value = 0.55;
    const shaper = ctx.createWaveShaper();
    shaper.curve = curve;
    shaper.oversample = '2x';
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 500;
    lp.Q.value = 1.1;
    const gain = ctx.createGain();
    gain.gain.value = 0.11;
    pre.connect(shaper).connect(lp).connect(gain).connect(this.master);

    // 4-cylinder stack. Firing frequency f = rpm/60*2 is only ~30 Hz at idle, so the
    // f saw is mostly rumble; the 2f/3f saws carry the audible pitch. At redline
    // (f ≈ 267 Hz) the stack screams through the opened lowpass.
    const specs = [
      ['square', 0.5, 0.3], // sub-octave rumble
      ['sawtooth', 1, 0.42],
      ['sawtooth', 2, 0.55], // perceived fundamental
      ['sawtooth', 3, 0.22], // upper partial for bite
    ];
    const oscs = specs.map(([type, mult, level]) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = 20 * mult;
      const g = ctx.createGain();
      g.gain.value = level;
      osc.connect(g).connect(pre);
      osc.start();
      return { osc, mult };
    });

    this.engine = { oscs, lp, gain };
  }

  _buildScreech() {
    const ctx = this.ctx;
    const src = this._noise();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1700;
    bp.Q.value = 5;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(bp).connect(gain).connect(this.master);
    src.start();
    this.screech = { gain };
  }

  _buildTurbo() {
    const ctx = this.ctx;
    const src = this._noise();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900;
    bp.Q.value = 1.4;
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0;
    src.connect(bp).connect(noiseGain).connect(this.master);
    src.start();

    // Faint spool whistle on top of the rush.
    const whistle = ctx.createOscillator();
    whistle.type = 'sine';
    whistle.frequency.value = 1700;
    const whistleGain = ctx.createGain();
    whistleGain.gain.value = 0;
    whistle.connect(whistleGain).connect(this.master);
    whistle.start();

    this.turbo = { noiseGain, whistle, whistleGain };
  }

  _buildWind() {
    const ctx = this.ctx;
    const src = this._noise();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 350;
    lp.Q.value = 0.7;
    const gain = ctx.createGain();
    gain.gain.value = 0.02;
    src.connect(lp).connect(gain).connect(this.master);
    src.start();
    this.wind = { gain };
  }

  _buildReverse() {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = 800;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    osc.connect(gain).connect(this.master);
    osc.start();
    this.reverse = { osc, gain };
  }

  // Per-frame mixer. `dt` is intentionally unused: every value glides on the audio
  // clock via setTargetAtTime, so frame hitches (up to 0.1 s) never click or zipper.
  update(state, dt) {
    if (!this.ctx || !state) return;
    const t = this.ctx.currentTime;

    const rpm = clamp(state.rpm, 0, 8000);
    const throttle = clamp(state.throttle, 0, 1);
    const speed = clamp(state.speed, 0, 90);
    const boost = clamp(state.boost, 0, 1);
    const slip = clamp(state.slip, 0, 1);
    const reversing = !!state.reversing;

    // --- engine ---
    const f = Math.max(rpm, 600) / 30; // floor ≈ 20 Hz so saw/square never sit at DC
    const cutoff = Math.min(
      2600,
      500 + 1500 * (rpm / 8000) * (0.45 + 0.55 * throttle) + 600 * throttle,
    );
    const e = this.engine;
    for (const { osc, mult } of e.oscs) osc.frequency.setTargetAtTime(f * mult, t, 0.04);
    e.lp.frequency.setTargetAtTime(cutoff, t, 0.06);
    e.gain.gain.setTargetAtTime(0.11 + 0.13 * throttle + 0.05 * (rpm / 8000), t, SMOOTH);

    // --- tire screech: silent below 15 % slip, up to 0.22 at full slide ---
    const screech = slip < 0.15 ? 0 : 0.22 * ((slip - 0.15) / 0.85);
    this.screech.gain.gain.setTargetAtTime(screech, t, SMOOTH);

    // --- turbo ---
    this.turbo.noiseGain.gain.setTargetAtTime(0.14 * boost, t, 0.06);
    this.turbo.whistle.frequency.setTargetAtTime(1700 + 1700 * boost, t, 0.06);
    this.turbo.whistleGain.gain.setTargetAtTime(0.025 * boost, t, 0.06);

    // --- wind / road roar: 0.02 at rest, 0.12 at 90 m/s ---
    this.wind.gain.gain.setTargetAtTime(0.02 + 0.1 * (speed / 90), t, 0.08);

    // --- reversing gear whine (pitch tracks speed) ---
    this.reverse.gain.gain.setTargetAtTime(reversing ? 0.025 : 0, t, 0.06);
    this.reverse.osc.frequency.setTargetAtTime(800 + speed * 30, t, 0.06);
  }

  // Turbo blow-off "psshh": noise burst through a downward-sweeping bandpass.
  blowOff(strength = 1) {
    if (!this.ctx) return;
    const s = clamp(strength, 0, 1);
    if (s < 0.02) return;
    const t = this.ctx.currentTime;

    const src = this._noise();
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(3200 + 1800 * s, t);
    bp.frequency.exponentialRampToValueAtTime(650, t + 0.38);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.42 * s, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);

    src.connect(bp).connect(g).connect(this.master);
    src.start(t, Math.random() * 1.4);
    src.stop(t + 0.52);
    src.onended = () => {
      src.disconnect();
      bp.disconnect();
      g.disconnect();
    };
  }

  // Metallic crash: 55 -> 35 Hz sine thump plus a filtered noise burst.
  crash(strength = 1) {
    if (!this.ctx) return;
    const s = clamp(strength, 0, 1);
    if (s < 0.02) return;
    const t = this.ctx.currentTime;

    const thump = this.ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(55, t);
    thump.frequency.exponentialRampToValueAtTime(35, t + 0.22);
    const tg = this.ctx.createGain();
    tg.gain.setValueAtTime(0.0001, t);
    tg.gain.linearRampToValueAtTime(0.85 * s, t + 0.006);
    tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
    thump.connect(tg).connect(this.master);

    const src = this._noise();
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 0.8;
    bp.frequency.setValueAtTime(1500 + 800 * s, t);
    bp.frequency.exponentialRampToValueAtTime(400, t + 0.3);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.linearRampToValueAtTime(0.6 * s, t + 0.008);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.36);
    src.connect(bp).connect(ng).connect(this.master);

    thump.start(t);
    thump.stop(t + 0.45);
    src.start(t, Math.random() * 1.4);
    src.stop(t + 0.45);
    // Both sources end together; disconnecting from the noise source frees the whole burst.
    src.onended = () => {
      thump.disconnect();
      tg.disconnect();
      src.disconnect();
      bp.disconnect();
      ng.disconnect();
    };
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (!this.ctx) return;
    this.master.gain.setTargetAtTime(this.muted ? 0 : MASTER_GAIN, this.ctx.currentTime, 0.04);
  }
}
