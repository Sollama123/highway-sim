/**
 * HIGHWAY // DUSK — HUD controller (ES module, zero dependencies).
 * Owns every DOM read/write for the HUD and the start overlay.
 * Every element lookup is null-safe: a missing node never throws.
 *
 * Typical use from main.js:
 *   const hud = new Hud();
 *   hud.setLoading('compiling shaders…');          // while #overlay is visible
 *   hud.hideOverlay();                             // start: overlay fades out, #hud fades in
 *   hud.showHint(12);                              // optional: auto-fade the controls hint
 *   hud.update(state);                             // every frame
 *   hud.nearMiss(mult, score, pointsLabel);        // combo pill + gold toast
 *   hud.hit(strength);                             // red toast + edge flash (ignored below 0.12)
 *   attachStart(startBtn, () => { ... });          // optional one-shot click / any-key starter
 *
 * `#hud` starts with class `hidden` in index.html; hideOverlay() removes it.
 * `#overlay` starts visible; hideOverlay() adds `.gone`, then `.hidden` 700 ms later.
 */

const IDS = [
  'hud', 'speedKmh', 'speedMph', 'gear', 'rpmBar', 'rpmText', 'nitroBar', 'camLabel',
  'fps', 'slowChip', 'combo', 'comboMult', 'score', 'toast', 'hint', 'overlay',
  'startBtn', 'loader', 'trafficCount', 'trafficChip',
];

const TOAST_MS = 1350; // keep in sync with the 1.3s toastShow keyframes in style.css
const OVERLAY_FADE_MS = 700; // overlay opacity transition is 0.6s in style.css

const clamp01 = (n) => (n < 0 ? 0 : n > 1 ? 1 : n);
const num = (v, fallback = 0) => {
  const n = +v;
  return Number.isFinite(n) ? n : fallback;
};

export class Hud {
  constructor() {
    this.el = {};
    for (const id of IDS) this.el[id] = document.getElementById(id);

    this._txt = Object.create(null); // last text written per key (skip redundant writes)
    this._mode = Object.create(null); // last class-state written per key

    this._mode.slowHidden = !!this.el.slowChip && this.el.slowChip.classList.contains('hidden');
    this._mode.comboHidden = !!this.el.combo && this.el.combo.classList.contains('hidden');
    this._mode.redline = !!this.el.rpmBar && this.el.rpmBar.classList.contains('red');

    this._overlayTimer = 0;
    this._hintTimer = 0;
    this._toastTimer = 0;
    this._toastMain = null;
    this._toastPts = null;
  }

  /** Only touches textContent when the cached value actually changed. */
  _text(key, el, value) {
    if (el && this._txt[key] !== value) {
      this._txt[key] = value;
      el.textContent = value;
    }
  }

  /** Toggles class `cls` ON when `on` is true, only when it differs from the last written value. */
  _flag(key, el, on, cls = 'hidden') {
    if (el && this._mode[key] !== on) {
      this._mode[key] = on;
      el.classList.toggle(cls, on);
    }
  }

  setLoading(text) {
    if (this.el.loader) this.el.loader.textContent = text == null ? '' : String(text);
  }

  /** Fades the start overlay out, removes it from the DOM flow, and reveals #hud. */
  hideOverlay() {
    const { hud, overlay } = this.el;
    if (hud) hud.classList.remove('hidden');
    if (overlay && !overlay.classList.contains('hidden')) {
      overlay.classList.add('gone');
      clearTimeout(this._overlayTimer);
      this._overlayTimer = setTimeout(() => {
        overlay.classList.add('hidden');
        this._overlayTimer = 0;
      }, OVERLAY_FADE_MS);
    }
  }

  /**
   * Called every frame. Performs no layout reads (no offsetWidth / getBoundingClientRect).
   * state = { speedKmh, speedMph, rpm, maxRpm, gear, fps, nitro, combo, score,
   *           cameraName, slowmo, traffic, redline }
   */
  update(state) {
    if (!state) return;
    const e = this.el;

    // Speed — if only one unit is supplied, derive the other.
    const rawKmh = +state.speedKmh;
    const rawMph = +state.speedMph;
    let kmh = Number.isFinite(rawKmh) ? rawKmh : NaN;
    let mph = Number.isFinite(rawMph) ? rawMph : NaN;
    if (Number.isNaN(kmh)) kmh = Number.isNaN(mph) ? 0 : mph * 1.609344;
    if (Number.isNaN(mph)) mph = kmh / 1.609344;
    this._text('kmh', e.speedKmh, String(Math.round(kmh)));
    this._text('mph', e.speedMph, String(Math.round(mph)));

    this._text('gear', e.gear, state.gear == null ? 'N' : String(state.gear));

    // RPM bar + numeric readout (rounded to 10s so the text changes less often).
    const maxRpm = num(state.maxRpm, 0) > 0 ? num(state.maxRpm) : 7200;
    const rpm = Math.min(maxRpm, Math.max(0, num(state.rpm)));
    if (e.rpmBar) e.rpmBar.style.transform = 'scaleX(' + (rpm / maxRpm).toFixed(3) + ')';
    this._text('rpm', e.rpmText, String(Math.round(rpm / 10) * 10));

    // Nitro bar.
    if (e.nitroBar) e.nitroBar.style.transform = 'scaleX(' + clamp01(num(state.nitro)).toFixed(3) + ')';

    this._text('cam', e.camLabel, state.cameraName == null ? 'CHASE' : String(state.cameraName));
    this._text('fps', e.fps, String(Math.max(0, Math.round(num(state.fps)))));
    this._text('traffic', e.trafficCount, String(Math.max(0, Math.round(num(state.traffic)))));

    this._flag('slowHidden', e.slowChip, !state.slowmo);

    const red = state.redline === undefined ? rpm / maxRpm > 0.93 : !!state.redline;
    this._flag('redline', e.rpmBar, red, 'red');

    const combo = num(state.combo);
    const showCombo = combo >= 2;
    this._flag('comboHidden', e.combo, !showCombo);
    if (showCombo) {
      this._text('mult', e.comboMult, String(Math.round(combo)));
      this._text('score', e.score, String(Math.max(0, Math.round(num(state.score)))));
    }
  }

  /**
   * Near-miss / overtake event.
   *   mult         combo multiplier (combo pill is shown when mult >= 2)
   *   score        running score shown in the combo pill
   *   pointsLabel  optional 3rd argument:
   *                  '+150' / '150'   → headline "+ NEAR MISS ×3", points sub-pill "+150"
   *                  '+ OVERTAKE ×2'  → used verbatim as the headline
   *                  undefined        → headline "+ NEAR MISS ×3" (or "+ NEAR MISS" for mult < 2)
   *   tone         optional 4th argument: 'gold' (default), 'cyan' or 'red' toast theme
   */
  nearMiss(mult = 2, score = 0, pointsLabel, tone = 'gold') {
    const e = this.el;
    const m = Math.max(0, Math.round(num(mult)));
    const sc = Math.max(0, Math.round(num(score)));

    const showCombo = m >= 2;
    if (e.combo) {
      this._flag('comboHidden', e.combo, !showCombo);
      if (showCombo) {
        this._text('mult', e.comboMult, String(m));
        this._text('score', e.score, String(sc));
        e.combo.classList.remove('pop');
        void e.combo.offsetWidth; // reflow once per event so the 250ms pop can restart
        e.combo.classList.add('pop');
      }
    }

    let main = m >= 2 ? 'NEAR MISS ×' + m : 'NEAR MISS';
    let pts = '';
    const label = typeof pointsLabel === 'string' ? pointsLabel.trim() : '';
    if (label && /^\+?\s*\d[\d,.\s]*$/.test(label)) {
      pts = '+' + label.replace(/^\+\s*/, '');
    } else if (label) {
      main = label;
    }
    if (main[0] !== '+' && main[0] !== '-' && main[0] !== '−') main = '+ ' + main;

    this._toast(main, pts, tone === 'red' || tone === 'cyan' ? tone : 'gold');
  }

  /**
   * Crash feedback. No-op at or below 0.12 (scrapes).
   * strength 0.12..1 → red toast "CRASH −42%"; larger → "CRASH −".
   * Also restarts the red screen-edge flash (body.hit-flash).
   */
  hit(strength) {
    const s = num(strength);
    if (s <= 0.12) return;
    const label = s <= 1 ? 'CRASH −' + Math.round(s * 100) + '%' : 'CRASH −';
    this._toast(label, '', 'red');
    const body = document.body;
    if (body) {
      body.classList.remove('hit-flash');
      void body.offsetWidth; // reflow once per event so the flash can restart
      body.classList.add('hit-flash');
    }
  }

  /** Shows the controls hint; when `seconds` is a finite number >= 0 it fades out after that delay. */
  showHint(seconds) {
    const el = this.el.hint;
    if (!el) return;
    clearTimeout(this._hintTimer);
    this._hintTimer = 0;
    el.classList.remove('fade');
    const s = +seconds;
    if (seconds != null && Number.isFinite(s) && s >= 0) {
      this._hintTimer = setTimeout(() => {
        el.classList.add('fade');
        this._hintTimer = 0;
      }, s * 1000);
    }
  }

  /** Low-level toast: creates two spans once, then only swaps text and animation classes. */
  _toast(main, pts, tone) {
    const el = this.el.toast;
    if (!el) return;
    if (!this._toastMain || this._toastMain.parentNode !== el) {
      el.textContent = '';
      this._toastMain = document.createElement('span');
      this._toastMain.className = 'toast-main';
      this._toastPts = document.createElement('span');
      this._toastPts.className = 'toast-pts';
      el.append(this._toastMain, this._toastPts);
    }
    this._toastMain.textContent = main;
    this._toastPts.textContent = pts || '';
    clearTimeout(this._toastTimer);
    el.classList.remove('show', 'gold', 'red', 'cyan');
    void el.offsetWidth; // reflow once per event so the 1.3s animation restarts cleanly
    el.classList.add('show', tone);
    this._toastTimer = setTimeout(() => {
      el.classList.remove('show', 'gold', 'red', 'cyan');
      this._toastTimer = 0;
    }, TOAST_MS);
  }
}

/**
 * One-shot start trigger: fires on the button's click or on any keydown except Tab
 * (browser shortcuts with Ctrl/Meta/Alt and auto-repeat are ignored).
 * Removes both listeners before calling onStart(). Returns a cleanup() that cancels it early.
 */
export function attachStart(startBtn, onStart) {
  if (typeof onStart !== 'function') return () => {};
  let fired = false;

  const cleanup = () => {
    if (startBtn) startBtn.removeEventListener('click', onClick);
    window.removeEventListener('keydown', onKey);
  };
  const fire = (ev) => {
    if (fired) return;
    fired = true;
    cleanup();
    onStart(ev);
  };
  const onClick = (ev) => fire(ev);
  const onKey = (ev) => {
    if (ev.key === 'Tab' || ev.repeat) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    fire(ev);
  };

  if (startBtn) startBtn.addEventListener('click', onClick);
  window.addEventListener('keydown', onKey);
  return cleanup;
}
