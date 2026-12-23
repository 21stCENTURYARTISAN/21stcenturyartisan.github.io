// Playable hero sequencer: 4 channels x 16 steps.
//
// The beat is already running when the page opens: all 4 channels are on and the
// MASTER is muted. It runs on a silent clock (no AudioContext), and switching the
// master on is the user gesture that browsers require before sound; audio then joins at the current
// position in the bar.
//
// WRITING THE WELCOME BEAT: open the page with ?beat=edit, write it in the grid,
// press COPY BEAT and paste the result over INTRO below.
//
// Every edit is saved in the visitor's browser, on the normal page too. RESET BEAT
// moves the current beat to a list that PREVIOUS BEAT cycles through, so no beat is
// ever overwritten.

(function () {
  'use strict';

  /* Drums: x = hit, X = accent, . = rest. Hats also: o = open, O = open accent. Bass: note name, "!" = accent, . = rest.
     fx: 0 to 100. rev / dly are sends; cut / res are the bass filter. */
  const INTRO = {
    bpm: 124,
    swing: 0,          // 0 to 0.5 of a step, applied to every second step
    kick:  'X...X...X...X...',
    snare: '....X.......x...',
    hats:  '..o...oxx.o..xox',
    bass:  '. D2 . . . . B2 . . C3 . . . . D3 .',
    fx: {
      kick:  { rev: 0,  dly: 0 },
      snare: { rev: 10, dly: 0 },
      hats:  { rev: 37, dly: 61 },
      bass:  { cut: 13, res: 0, rev: 40, dly: 45 }
    }
  };

  const CHANNELS = ['kick', 'snare', 'hats', 'bass'];
  const STEPS = 16, LOOKAHEAD = 0.1, DRAFT_KEY = 'gur_beat_draft', OLD_KEY = 'gur_beat_old';
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const KNOBS = { kick: ['rev', 'dly'], snare: ['rev', 'dly'], hats: ['rev', 'dly'], bass: ['cut', 'res', 'rev', 'dly'] };
  const KNOB_NAME = { cut: 'filter cutoff', res: 'filter resonance', rev: 'reverb', dly: 'delay' };
  const NEUTRAL = { cut: 50, res: 25, rev: 0, dly: 0 };
  const LOW_NOTE = 24, HIGH_NOTE = 60;
  const LEVEL = { kick: 0.95, snare: 0.55, hats: 0.3, bass: 0.5 };

  const box = document.getElementById('playBox');
  if (!box) return;
  const EDIT = new URLSearchParams(location.search).get('beat') === 'edit';
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const $ = id => document.getElementById(id);

  /* ─── Beat data: each step is { v: 0 | 1 | 2, n: midi note, o: open hat } */
  const noteName = n => NAMES[n % 12] + (Math.floor(n / 12) - 1);
  function noteNumber(s) {
    const m = /^([A-G]#?)(\d)$/.exec(s);
    return m ? NAMES.indexOf(m[1]) + (Number(m[2]) + 1) * 12 : 33;
  }
  function parse(b) {
    const out = { bpm: b.bpm, swing: b.swing || 0, fx: {} };
    CHANNELS.forEach(c => {
      out.fx[c] = {};
      KNOBS[c].forEach(k => {
        const v = b.fx && b.fx[c] && b.fx[c][k];
        out.fx[c][k] = Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : NEUTRAL[k];
      });
      const cells = c === 'bass' ? b[c].trim().split(/\s+/) : b[c].split('');
      out[c] = Array.from({ length: STEPS }, (_, i) => {
        const s = cells[i] || '.';
        if (s === '.') return { v: 0, n: 33, o: false };
        return c === 'bass'
          ? { v: s.endsWith('!') ? 2 : 1, n: noteNumber(s.replace('!', '')) }
          : { v: s === s.toUpperCase() ? 2 : 1, n: 0, o: s.toLowerCase() === 'o' };
      });
    });
    return out;
  }
  function serialize() {
    const out = { bpm: beat.bpm, swing: beat.swing };
    CHANNELS.forEach(c => {
      out[c] = c === 'bass'
        ? beat[c].map(s => s.v ? noteName(s.n) + (s.v === 2 ? '!' : '') : '.').join(' ')
        : beat[c].map(s => (s.o ? '.oO' : '.xX')[s.v]).join('');
    });
    out.fx = beat.fx;
    return out;
  }
  function loadStart() {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY));
      if (d) return parse(d);
    } catch (e) { /* no usable draft */ }
    return parse(INTRO);
  }
  let beat = loadStart();

  /* ─── Audio ──────────────────────────────────────────────────────────── */
  const channelOn = { kick: true, snare: true, hats: true, bass: true };
  let sound = false;           // the master mute; always starts muted
  let ctx = null, master, noise, room, reverb, delay, openHat, live = false, offset = 0, sleepTimer = 0;
  const gain = {}, input = {}, send = {};
  const wall = () => performance.now() / 1000;
  const now  = () => live ? ctx.currentTime + offset : wall();

  function buildAudio() {
    // Lets iPhones play with the ring switch on silent (iOS 17+).
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* ignore */ }
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10; comp.ratio.value = 4;
    comp.attack.value = 0.004;  comp.release.value = 0.12;
    master = ctx.createGain();
    master.gain.value = 0;
    // Soft ceiling: a visitor can switch every step on, and it must not clip.
    const ceiling = ctx.createWaveShaper();
    ceiling.curve = Float32Array.from({ length: 1025 }, (_, i) => Math.tanh((i / 512 - 1) * 1.2) * 0.95);
    master.connect(comp).connect(ceiling).connect(ctx.destination);
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    room = ctx.createBuffer(2, Math.round(ctx.sampleRate * 1.9), ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const r = room.getChannelData(ch);
      for (let i = 0; i < r.length; i++) {
        const x = i / r.length;
        r[i] = (Math.random() * 2 - 1) * Math.exp(-6 * x) * (1 - x);
      }
    }
    CHANNELS.forEach(c => {
      gain[c] = ctx.createGain();
      gain[c].gain.value = channelOn[c] ? 1 : 0;
      gain[c].connect(master);
    });
    freshInputs();
    ctx.onstatechange = syncState;
  }
  function filter(type, hz) {
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = hz; f.Q.value = 0;
    return f;
  }
  // One reverb and one tempo-synced delay (dotted eighth), shared by all channels.
  function buildFx() {
    if (reverb) { reverb.out.disconnect(); delay.out.disconnect(); }
    const conv = ctx.createConvolver();
    conv.buffer = room;
    reverb = { in: filter('highpass', 260), out: ctx.createGain() };
    reverb.in.connect(conv).connect(reverb.out).connect(master);
    const line = ctx.createDelay(2), back = ctx.createGain(), hp = filter('highpass', 220), lp = filter('lowpass', 4200);
    line.delayTime.value = delayTime();
    back.gain.value = 0.45;
    delay = { in: ctx.createGain(), out: ctx.createGain(), line };
    delay.in.connect(line).connect(hp).connect(lp).connect(delay.out).connect(master);
    lp.connect(back).connect(line);
    CHANNELS.forEach(c => {
      if (send[c]) { gain[c].disconnect(send[c].rev); gain[c].disconnect(send[c].dly); }
      send[c] = { rev: ctx.createGain(), dly: ctx.createGain() };
      send[c].rev.gain.value = sendLevel(c, 'rev');
      send[c].dly.gain.value = sendLevel(c, 'dly');
      gain[c].connect(send[c].rev).connect(reverb.in);
      gain[c].connect(send[c].dly).connect(delay.in);
    });
  }
  const delayTime = () => stepLen() * 3;
  const fxNow = (c, k) => c === 'bass' && sweep && k in sweep ? sweep[k] : beat.fx[c][k];
  const sendLevel = (c, k) => Math.pow(fxNow(c, k) / 100, 1.5) * (k === 'rev' ? 3.6 : 0.8);
  function applyFx() {
    if (!ctx) return;
    CHANNELS.forEach(c => ['rev', 'dly'].forEach(k =>
      send[c][k].gain.setTargetAtTime(sendLevel(c, k), ctx.currentTime, 0.02)));
    delay.line.delayTime.setTargetAtTime(delayTime(), ctx.currentTime, 0.05);
  }
  // Drops notes and echo tails left on a paused context, so they cannot sound late.
  function freshInputs() {
    buildFx();
    openHat = null;
    CHANNELS.forEach(c => {
      if (input[c]) input[c].disconnect();
      input[c] = ctx.createGain();
      input[c].gain.value = LEVEL[c];
      input[c].connect(gain[c]);
    });
  }
  function syncState() {
    const running = ctx.state === 'running';
    if (running === live) return;
    if (running) { freshInputs(); offset = wall() - ctx.currentTime; }
    live = running;
  }
  function wake() {
    clearTimeout(sleepTimer);
    if (!ctx) buildAudio();
    if (ctx.state !== 'running') ctx.resume().then(syncState, () => {});
    else syncState();
  }
  function sleepSoon() {
    clearTimeout(sleepTimer);
    sleepTimer = setTimeout(() => { if (ctx && !(playing && sound)) ctx.suspend(); }, 400);
  }
  function applyGains() {
    if (!ctx) return;
    master.gain.setTargetAtTime(sound && playing ? 0.45 : 0, ctx.currentTime, 0.006);
    CHANNELS.forEach(c => gain[c].gain.setTargetAtTime(channelOn[c] ? 1 : 0, ctx.currentTime, 0.006));
  }

  function env(t, peak, decay, dest) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.0015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    g.connect(dest);
    return g;
  }
  function noiseHit(t, peak, decay, type, freq, dest) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter();
    s.buffer = noise; f.type = type; f.frequency.value = freq;
    s.connect(f).connect(env(t, peak, decay, dest));
    s.start(t, Math.random() * 0.5); s.stop(t + decay + 0.02);
  }
  function tone(t, type, from, to, sweep, peak, decay, dest) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + sweep);
    o.connect(env(t, peak, decay, dest));
    o.start(t); o.stop(t + decay + 0.02);
  }
  const voice = {
    kick(t, a, out) {
      tone(t, 'sine', 190, 47, 0.075, a, 0.38, out);
      noiseHit(t, a * 0.25, 0.012, 'highpass', 2500, out);
    },
    snare(t, a, out) {
      tone(t, 'triangle', 250, 175, 0.04, a * 0.6, 0.12, out);
      noiseHit(t, a * 0.8, 0.19, 'highpass', 1500, out);
    },
    hats(t, a, out, s) {
      if (openHat) {                             // any hat closes the open one
        openHat.gain.setValueAtTime(1, t);
        openHat.gain.linearRampToValueAtTime(0, t + 0.006);
        openHat = null;
      }
      if (!s.o) { noiseHit(t, a, 0.055, 'highpass', 8000, out); return; }
      openHat = ctx.createGain();
      openHat.connect(out);
      noiseHit(t, a * 0.85, 0.42, 'highpass', 7000, openHat);
    },
    bass(t, a, out, s, len) {
      const hz = 440 * Math.pow(2, (s.n - 69) / 12);
      const fx = beat.fx.bass, open = Math.pow(2, (fxNow('bass', 'cut') - 50) / 20);
      const f1 = ctx.createBiquadFilter(), f2 = ctx.createBiquadFilter(), g = ctx.createGain();
      [f1, f2].forEach((f, i) => {
        f.type = 'lowpass'; f.Q.value = i ? fx.res * 0.2 : 1;
        f.frequency.setValueAtTime(Math.min(12000, (a > 0.9 ? 2200 : 1100) * open), t);
        f.frequency.exponentialRampToValueAtTime(Math.max(60, 180 * open), t + 0.2);
      });
      a *= 1 - fx.res * 0.004;                   // a sharp peak is louder
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(a, t + 0.004);
      g.gain.setValueAtTime(a, t + len * 0.8);
      g.gain.linearRampToValueAtTime(0, t + len);
      f1.connect(f2).connect(g).connect(out);
      [['sawtooth', 1, 0.6], ['square', 0.5, 0.35]].forEach(([type, mul, lvl]) => {
        const o = ctx.createOscillator(), l = ctx.createGain();
        o.type = type; o.frequency.value = hz * mul; l.gain.value = lvl;
        o.connect(l).connect(f1);
        o.start(t); o.stop(t + len + 0.02);
      });
    }
  };

  /* ─── Transport ──────────────────────────────────────────────────────── */
  let playing = false, step = 0, nextTime = 0, timer = 0, frame = 0;
  let shown = -1, drawQueue = [];
  const stepLen = () => 60 / beat.bpm / 4;

  /* BREAK: from the next bar line, 8 bars without the kick. Bass CUT and DLY climb
     from their knob settings to 100 at the start of bar 8, then fall back to them
     by the end of it, so the kick returns on the original sound. */
  const BREAK_BARS = 8;
  let breakArmed = false, breakStep = -1, sweep = null;   // breakStep: -1 = no break
  function advanceBreak() {
    if (breakStep >= 0 && ++breakStep >= BREAK_BARS * STEPS) breakStep = -1;
    if (step === 0 && breakArmed) {
      breakArmed = false;
      breakStep = breakStep < 0 ? 0 : -1;                 // armed during a break = end it
    }
    if (breakStep < 0) { sweep = null; return; }
    const bar = breakStep / STEPS, top = BREAK_BARS - 1;
    const amount = bar <= top ? bar / top : BREAK_BARS - bar;
    const rise = v => v + (100 - v) * amount;
    sweep = { cut: rise(beat.fx.bass.cut), dly: rise(beat.fx.bass.dly) };
  }
  function clearBreak() {
    breakArmed = false; breakStep = -1; sweep = null;
    showBreak(-1, null); applyFx();
  }

  function schedule() {
    const t0 = now(), len = stepLen();
    // Behind (tab was asleep): skip forward in tempo instead of bursting.
    while (nextTime < t0 - 0.05) { nextTime += len; step = (step + 1) % STEPS; }
    while (nextTime < t0 + LOOKAHEAD) {
      const t = nextTime + (step % 2 ? beat.swing * len : 0);
      advanceBreak();
      if (live) {
        send.bass.dly.gain.setTargetAtTime(sendLevel('bass', 'dly'), Math.max(ctx.currentTime, t - offset), 0.02);
        CHANNELS.forEach(c => {
          const s = beat[c][step];
          if (s.v && !(c === 'kick' && sweep)) voice[c](Math.max(ctx.currentTime, t - offset), s.v === 2 ? 1 : 0.68, input[c], s, len * 0.95);
        });
      }
      drawQueue.push({ step, t, breakStep, sweep });
      nextTime += len;
      step = (step + 1) % STEPS;
    }
  }
  function draw() {
    const t = now() - (live ? ctx.outputLatency || 0 : 0);
    let hit = -1, q = null;
    while (drawQueue.length && drawQueue[0].t <= t) { q = drawQueue.shift(); hit = q.step; }
    if (hit >= 0 && hit !== shown) {
      showStep(hit);
      showBreak(q.breakStep, q.sweep);
      if (!q.sweep && live && sound && channelOn.kick && beat.kick[hit].v) pulse(beat.kick[hit].v);
    }
    frame = requestAnimationFrame(draw);
  }
  function showStep(i) {
    CHANNELS.forEach(c => {
      if (shown >= 0) cells[c][shown].classList.remove('is-now');
      if (i >= 0) cells[c][i].classList.add('is-now');
    });
    shown = i;
  }
  function start(fromTop) {
    if (playing) return;
    playing = true;
    if (fromTop) step = 0;
    if (sound) wake();
    if (ctx) freshInputs();
    nextTime = now() + 0.05;
    drawQueue = [];
    timer = setInterval(schedule, 25);
    frame = requestAnimationFrame(draw);
    applyGains(); refresh();
  }
  function stop() {
    if (!playing) return;
    playing = false;
    clearInterval(timer); cancelAnimationFrame(frame);
    drawQueue = [];
    showStep(-1);
    clearBreak();
    applyGains(); refresh();
    if (ctx) sleepSoon();
  }
  function showBreak(at, values) {
    const on = at >= 0;
    box.classList.toggle('is-break', on);
    $('playBreak').classList.toggle('is-armed', breakArmed);
    $('playBreak').setAttribute('aria-pressed', on || breakArmed ? 'true' : 'false');
    $('playBreakBar').textContent = on ? (Math.floor(at / STEPS) + 1) + '/' + BREAK_BARS : '';
    ['cut', 'dly'].forEach(k =>
      box.querySelector('[data-ch="bass"] .k-' + k).style.setProperty('--v', values ? values[k] : beat.fx.bass[k]));
  }
  function toggleBreak() {
    breakArmed = !breakArmed;
    if (!playing) start(true);
    $('playBreak').classList.toggle('is-armed', breakArmed);
    $('playBreak').setAttribute('aria-pressed', breakArmed || breakStep >= 0 ? 'true' : 'false');
  }
  function setSound(on) {
    sound = on;
    float.classList.add('is-compact');      // the entry note has done its job
    if (on) { wake(); if (!playing) start(true); }
    applyGains(); refresh();
    if (ctx && !on) sleepSoon();
  }
  function toggleChannel(c) {
    channelOn[c] = !channelOn[c];
    applyGains(); refresh();
  }

  /* ─── Page glow ──────────────────────────────────────────────────────── */
  const glow = document.createElement('div');
  glow.className = 'play-glow';
  glow.setAttribute('aria-hidden', 'true');
  document.body.appendChild(glow);
  function pulse(v) {
    if (calm.matches || !glow.animate) return;
    const len = Math.min(420, 60000 / beat.bpm * 0.85);
    glow.animate([{ opacity: v === 2 ? 1 : 0.65 }, { opacity: 0 }], { duration: len, easing: 'ease-out' });
    if (!float.hidden) float.animate([{ transform: 'scale(1.1)' }, { transform: 'none' }], { duration: len, easing: 'ease-out' });
  }

  /* ─── UI ─────────────────────────────────────────────────────────────── */
  const cells = {}, dials = [], keys = [], float = $('playFloat');
  let masterVisible = true, picked = 0;       // picked = the bass step the keys edit

  CHANNELS.forEach(c => {
    const row = box.querySelector('[data-ch="' + c + '"]');
    const wrap = row.querySelector('.play-steps');
    cells[c] = beat[c].map((_, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'play-step'; b.tabIndex = i ? -1 : 0;
      b.dataset.i = i;
      wrap.appendChild(b);
      return b;
    });
    row.querySelector('.play-ch').addEventListener('click', () => toggleChannel(c));
    bindSteps(c, wrap);
    KNOBS[c].forEach(k => row.querySelector('.play-knobs').appendChild(makeKnob(c, k)));
  });
  NAMES.forEach((name, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = name;
    b.className = 'play-key' + (name.length > 1 ? ' is-black' : '');
    b.addEventListener('click', () => setNote(Math.floor(beat.bass[picked].n / 12) * 12 + i));
    $('playKeys').appendChild(b);
    keys.push(b);
  });
  $('playOctDown').addEventListener('click', () => setNote(beat.bass[picked].n - 12));
  $('playOctUp').addEventListener('click', () => setNote(beat.bass[picked].n + 12));

  function makeKnob(c, k) {
    const el = document.createElement('div');
    el.className = 'play-knob k-' + k;
    el.tabIndex = 0;
    el.setAttribute('role', 'slider');
    el.setAttribute('aria-label', c + ' ' + KNOB_NAME[k]);
    el.setAttribute('aria-valuemin', 0); el.setAttribute('aria-valuemax', 100);
    el.innerHTML = '<i></i><span>' + k.toUpperCase() + '</span>';
    const show = () => {
      el.style.setProperty('--v', beat.fx[c][k]);
      el.setAttribute('aria-valuenow', beat.fx[c][k]);
    };
    const set = v => {
      beat.fx[c][k] = Math.round(Math.min(100, Math.max(0, v)));
      show(); applyFx(); saveDraft();
    };
    let drag = null;
    el.addEventListener('pointerdown', e => {
      if (e.button) return;
      e.preventDefault(); el.focus({ preventScroll: true }); el.setPointerCapture(e.pointerId);
      drag = { y: e.clientY, x: e.clientX, v: beat.fx[c][k] };
    });
    el.addEventListener('pointermove', e => {
      if (drag) set(drag.v + (drag.y - e.clientY + e.clientX - drag.x) * 0.8);
    });
    ['pointerup', 'pointercancel'].forEach(n => el.addEventListener(n, () => { drag = null; }));
    el.addEventListener('dblclick', () => set(NEUTRAL[k]));
    el.addEventListener('keydown', e => {
      const d = { ArrowUp: 5, ArrowRight: 5, ArrowDown: -5, ArrowLeft: -5, PageUp: 20, PageDown: -20, Home: -100, End: 100 }[e.key];
      if (d) { e.preventDefault(); set(beat.fx[c][k] + d); }
    });
    dials.push(show);
    return el;
  }

  function paintCell(c, i) {
    const s = beat[c][i], b = cells[c][i];
    b.classList.toggle('is-on', s.v > 0);
    b.classList.toggle('is-acc', s.v === 2);
    b.setAttribute('aria-pressed', s.v ? 'true' : 'false');
    const name = !s.v ? '' : c === 'bass' ? noteName(s.n) : s.o ? 'open' : '';
    b.textContent = s.v && s.o ? 'OPEN' : name;
    b.classList.toggle('is-open', s.v > 0 && !!s.o);
    if (c === 'bass') { b.classList.toggle('is-picked', i === picked); if (i === picked) paintKeys(); }
    b.setAttribute('aria-label', (c + ' ' + (i + 1) + ' ' + name).trim());
  }
  function paintKeys() {
    const s = beat.bass[picked];
    keys.forEach((b, i) => {
      const on = s.v > 0 && s.n % 12 === i;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $('playNote').textContent = (picked + 1) + ': ' + (s.v ? noteName(s.n) : '-');
  }
  function pick(i) {
    const old = picked;
    picked = i;
    paintCell('bass', old); paintCell('bass', i);
  }
  function setNote(n) {
    const s = beat.bass[picked];
    if (n < LOW_NOTE || n > HIGH_NOTE) return;
    s.n = n;
    if (!s.v) s.v = 1;
    paintCell('bass', picked); saveDraft();
  }
  // Cell state: 0 off, 1 on, 2 accent, 3 open hat, 4 open hat accent.
  const stateOf = s => s.v && s.o ? s.v + 2 : s.v;
  function setCell(c, i, state) {
    const v = state > 2 ? state - 2 : state;
    const s = beat[c][i];
    if (c === 'bass' && v && !s.v) {           // a new note takes the pitch before it
      for (let k = 1; k <= STEPS; k++) {
        const p = beat.bass[(i - k + STEPS) % STEPS];
        if (p.v) { s.n = p.n; break; }
      }
    }
    s.v = v; s.o = state > 2;
    paintCell(c, i); saveDraft();
  }
  function transpose(i, d) {
    const s = beat.bass[i];
    if (!s.v) return;
    s.n = Math.min(HIGH_NOTE, Math.max(LOW_NOTE, s.n + d));
    paintCell('bass', i); saveDraft();
  }
  // Hats go closed > open > off. ?beat=edit adds accents to every channel.
  function nextState(c, i) {
    const s = stateOf(beat[c][i]);
    if (c === 'hats') return EDIT ? (s + 1) % 5 : [1, 3, 3, 0, 0][s];
    return EDIT ? (s + 1) % 3 : (s ? 0 : 1);
  }

  function bindSteps(c, wrap) {
    let drag = null;
    const at = e => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      return el && el.parentNode === wrap ? Number(el.dataset.i) : -1;
    };
    wrap.addEventListener('pointerdown', e => {
      const i = at(e);
      if (i < 0 || e.button) return;
      if (c === 'bass' && i !== picked) {        // first click on a note only picks it
        pick(i);
        if (beat.bass[i].v) return;
      }
      drag = { value: nextState(c, i), before: beat[c].map(s => ({ v: s.v, n: s.n, o: s.o })) };
      setCell(c, i, drag.value);
    });
    window.addEventListener('pointermove', e => {
      if (!drag) return;
      const i = at(e);
      if (i >= 0 && stateOf(beat[c][i]) !== drag.value) setCell(c, i, drag.value);
    });
    window.addEventListener('pointerup', () => { drag = null; });
    window.addEventListener('pointercancel', () => {   // the touch became a page scroll
      if (!drag) return;
      beat[c] = drag.before; drag = null;
      beat[c].forEach((_, i) => paintCell(c, i)); saveDraft();
    });
    wrap.addEventListener('click', e => {              // keyboard / screen reader only
      if (e.detail === 0 && e.target.dataset.i) {
        const i = Number(e.target.dataset.i);
        if (c === 'bass' && i !== picked) { pick(i); if (beat.bass[i].v) return; }
        setCell(c, i, nextState(c, i));
      }
    });
    wrap.addEventListener('keydown', e => {
      const i = Number(e.target.dataset.i);
      const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      const pitch = { ArrowUp: 1, ArrowDown: -1 }[e.key];
      if (move) {
        e.preventDefault();
        const to = cells[c][(i + move + STEPS) % STEPS];
        cells[c].forEach(b => { b.tabIndex = -1; });
        to.tabIndex = 0; to.focus();
      } else if (pitch && c === 'bass') { e.preventDefault(); transpose(i, pitch); }
    });
    if (EDIT && c === 'bass') wrap.addEventListener('wheel', e => {
      const i = at(e);
      if (i >= 0 && beat.bass[i].v) { e.preventDefault(); transpose(i, e.deltaY < 0 ? 1 : -1); }
    }, { passive: false });
  }

  function refresh() {
    box.classList.toggle('is-playing', playing);
    box.classList.toggle('is-sound', sound);
    [$('playMaster'), float].forEach(b => b.setAttribute('aria-checked', sound ? 'true' : 'false'));
    CHANNELS.forEach(c => {
      const row = box.querySelector('[data-ch="' + c + '"]');
      row.classList.toggle('is-live', channelOn[c]);
      row.querySelector('.play-ch').setAttribute('aria-checked', channelOn[c] ? 'true' : 'false');
    });
    float.hidden = !playing || masterVisible;
  }
  function refreshAll() {
    picked = Math.max(0, beat.bass.findIndex(s => s.v));
    dials.forEach(show => show());
    applyFx();
    CHANNELS.forEach(c => beat[c].forEach((_, i) => paintCell(c, i)));
    $('playTempo').value = beat.bpm;
    $('playTempoOut').textContent = beat.bpm;
    $('playSwing').value = Math.round(beat.swing * 100);
    refresh();
  }
  function saveDraft() {
    const s = serialize();
    $('playCode').textContent = JSON.stringify(s, null, 2);
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(s)); } catch (e) { /* private mode */ }
  }

  $('playToggle').addEventListener('click', () => playing ? stop() : start(true));
  $('playBreak').addEventListener('click', toggleBreak);
  $('playMaster').addEventListener('click', () => setSound(!sound));

  let old = [];
  try { old = JSON.parse(localStorage.getItem(OLD_KEY)) || []; } catch (e) { /* none */ }
  if (!Array.isArray(old)) old = [];
  const introText = JSON.stringify((() => {
    const now = beat; beat = parse(INTRO);
    const s = serialize(); beat = now;
    return s;
  })());
  function swapBeat(next, putBack) {
    const cur = JSON.stringify(serialize());
    if (cur !== introText && !old.some(o => JSON.stringify(o) === cur)) putBack(JSON.parse(cur));
    old = old.slice(-30);
    beat = parse(next);
    try { localStorage.setItem(OLD_KEY, JSON.stringify(old)); } catch (e) { /* private mode */ }
    $('playPrev').hidden = !old.length;
    refreshAll(); saveDraft();
  }
  $('playReset').addEventListener('click', () => swapBeat(INTRO, b => old.push(b)));
  $('playPrev').addEventListener('click', () => { if (old.length) swapBeat(old.pop(), b => old.unshift(b)); });
  $('playPrev').hidden = !old.length;
  $('playTempo').addEventListener('input', e => {
    beat.bpm = Number(e.target.value);
    $('playTempoOut').textContent = beat.bpm; applyFx(); saveDraft();
  });
  $('playSwing').addEventListener('input', e => { beat.swing = Number(e.target.value) / 100; saveDraft(); });
  float.addEventListener('click', () => setSound(!sound));

  if (EDIT) {
    $('playEdit').hidden = false;
    $('playCopy').addEventListener('click', async e => {
      const b = e.currentTarget;
      try { await navigator.clipboard.writeText($('playCode').textContent); b.textContent = 'COPIED'; }
      catch (err) { b.textContent = 'SELECT THE TEXT BELOW'; }
      setTimeout(() => { b.textContent = 'COPY BEAT'; }, 1600);
    });
  }

  // TRY DEMO: the full browser synth in a new tab, with this beat in the link.
  // The part after # never leaves the browser. Read by the demo (importSiteBeat).
  const demo = $('playDemo'), demoUrl = demo.href.split('#')[0];
  const linkBeat = () => {
    const b = serialize();
    b.off = CHANNELS.filter(c => !channelOn[c]);
    demo.href = demoUrl + '#beat=' + encodeURIComponent(JSON.stringify(b));
  };
  ['pointerdown', 'focus', 'click'].forEach(ev => demo.addEventListener(ev, linkBeat));
  demo.addEventListener('click', () => { if (sound) setSound(false); });   // never play over it

  // Background tabs throttle timers, so pause there and pick up on return.
  let resumeOnShow = false;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { resumeOnShow = playing; stop(); }
    else if (resumeOnShow) { resumeOnShow = false; start(false); }
  });

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(es => { masterVisible = es[es.length - 1].isIntersecting; refresh(); }).observe($('playMaster'));
  }

  box.hidden = false;
  refreshAll();
  $('playCode').textContent = JSON.stringify(serialize(), null, 2);
  if (document.hidden) resumeOnShow = true; else start(true);
})();
