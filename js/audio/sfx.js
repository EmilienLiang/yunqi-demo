// 参数化音效合成器（不下载任何素材）。
// 按“家族”建模：木/敲击、吱呀摩擦、金属/铃/玉、陶瓷、纸、衣料、脚步、液体、呼吸/心跳/人声、人群、车马、火、风。
// 每个 id = [家族, 参数]，见文末 TABLE（覆盖 asset_plan.json 的 95 个 sfx id + 界面音）。
// 原则：做得尽量像；拿不准的宁可轻。
const R = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];

// ---------------------------------------------------------------- 基本件
function bus(A, life, { pan = 0, send = 0, lp = 0, hp = 0, gain = 1 } = {}) {
  const c = A.ctx;
  const g = c.createGain(); g.gain.value = gain;
  let last = g;
  if (hp) { const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = hp; last.connect(f); last = f; }
  if (lp) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; last.connect(f); last = f; }
  if (pan && c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan)); last.connect(p); last = p; }
  last.connect(A.sfxBus);
  let s = null;
  if (send) { s = c.createGain(); s.gain.value = send; last.connect(s); s.connect(A.sfxSend); }
  setTimeout(() => { try { g.disconnect(); s && s.disconnect(); } catch (e) { /* */ } }, (life + 3) * 1000);
  return g;
}
function noise(A, kind, t0, dur, dest, rate = 1) {
  const s = A.ctx.createBufferSource();
  s.buffer = A.noise[kind]; s.loop = true; s.playbackRate.value = rate;
  s.connect(dest); s.start(t0, R(0, 3)); s.stop(t0 + dur + 0.05);
  return s;
}
function filt(A, type, f, q, dest) {
  const b = A.ctx.createBiquadFilter(); b.type = type; b.frequency.value = f;
  if (q != null) b.Q.value = q;
  b.connect(dest); return b;
}
function env(A, t0, a, peak, d, dest) {
  const g = A.ctx.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + Math.max(0.001, a));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + a + Math.max(0.005, d));
  g.connect(dest); return g;
}
/** 包络：给出一串 [时间, 值] 的线性段 */
function shape(A, pts, dest) {
  const g = A.ctx.createGain();
  g.gain.setValueAtTime(0, pts[0][0]);
  for (const [t, v] of pts) g.gain.linearRampToValueAtTime(v, t);
  g.connect(dest); return g;
}
function tone(A, type, f0, f1, t0, dur, dest) {
  const o = A.ctx.createOscillator(); o.type = type;
  o.frequency.setValueAtTime(f0, t0);
  if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t0 + dur);
  o.connect(dest); o.start(t0); o.stop(t0 + dur + 0.05);
  return o;
}
function strike(A, t0, freqs, amps, decays, dest, amp = 1) {
  const nyq = A.ctx.sampleRate * 0.45;
  freqs.forEach((f, i) => {
    if (!amps[i] || f >= nyq) return;          // 超过奈奎斯特的分音直接不要
    if (!decays[i]) return;
    const e = env(A, t0, 0.0015, amps[i] * amp, decays[i], dest);
    tone(A, 'sine', f, null, t0, decays[i] + 0.05, e);
  });
}
function burst(A, t0, kind, type, f, q, a, peak, d, dest) {
  const e = env(A, t0, a, peak, d, dest);
  noise(A, kind, t0, a + d + 0.02, filt(A, type, f, q, e));
}

// ---------------------------------------------------------------- 家族
const F = {};

/** 木头：敲门、木器相碰、闷响、落地、匣子。f 胸腔低频，body 木腔共鸣，click 木头表面的脆 */
F.wood = (A, o) => {
  const n = o.count || o.n || 1, t0 = o.t0;
  const out = bus(A, n * (o.gap || 0.3) + 1.5, { send: o.send ?? 0.25, lp: o.muffle || 0, pan: o.pan || 0, gain: (o.gain ?? 1) * 0.85 });
  for (let i = 0; i < n; i++) {
    const t = t0 + i * (o.gap || 0.32) * R(0.92, 1.08);
    const v = (o.decay ? Math.pow(o.decay, i) : 1) * (i === n - 1 && n > 1 ? 0.85 : 1) * R(0.9, 1.05);
    if (o.f) { const e = env(A, t, 0.002, 0.9 * v * (o.thump ?? 1), o.dec || 0.11, out); tone(A, 'sine', o.f, o.f * 0.6, t, (o.dec || 0.11) + 0.02, e); }
    if (o.click ?? 0.5) burst(A, t, 'white', 'bandpass', o.clickF || 1000, 1.1, 0.001, (o.click ?? 0.5) * v, 0.04, out);
    if (o.body) burst(A, t, 'pink', 'bandpass', o.body * R(0.95, 1.05), o.q || 6, 0.002, 0.8 * v, o.ring || 0.15, out);
  }
};

/** 吱呀：粘滑摩擦（门轴、木座、车厢）；scrape=true 为拖拽刮擦 */
F.creak = (A, o) => {
  const t0 = o.t0, dur = o.dur || 1.2;
  const out = bus(A, dur + 1, { send: o.send ?? 0.22, lp: o.muffle || 0, gain: 0.3 * (o.gain ?? 1) });
  const g = A.ctx.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(0.8, t0 + Math.min(0.15, dur * 0.2));
  for (let k = 1; k < 6; k++) g.gain.linearRampToValueAtTime(R(0.35, 0.9), t0 + dur * k / 6);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  if (o.scrape) {
    g.connect(out);
    const b = filt(A, 'bandpass', o.res ? o.res[0] : 900, 2.5, g);
    noise(A, 'white', t0, dur, b);
    const am = A.ctx.createGain(); am.gain.value = 0.5; am.connect(out);
    const lfo = A.ctx.createOscillator(); lfo.frequency.value = R(18, 30); lfo.connect(am.gain); lfo.start(t0); lfo.stop(t0 + dur);
    noise(A, 'pink', t0, dur, filt(A, 'bandpass', (o.res ? o.res[1] : 1800), 3, am));
    return;
  }
  const ws = A.ctx.createWaveShaper();
  const curve = new Float32Array(256); for (let i = 0; i < 256; i++) { const x = i / 128 - 1; curve[i] = Math.tanh(x * 3); }
  ws.curve = curve;
  for (const f of o.res || [680, 1450, 2600]) ws.connect(filt(A, 'bandpass', f * R(0.95, 1.05), 9, out));
  g.connect(ws);
  const osc = A.ctx.createOscillator(); osc.type = 'sawtooth';
  const [a, b, c] = o.rate || [24, 55, 34];
  osc.frequency.setValueAtTime(a * R(0.85, 1.15), t0);
  osc.frequency.linearRampToValueAtTime(b * R(0.9, 1.1), t0 + dur * 0.45);
  osc.frequency.linearRampToValueAtTime(c * R(0.9, 1.1), t0 + dur);
  osc.connect(g); osc.start(t0); osc.stop(t0 + dur + 0.05);
};

/** 金属/铃/玉：不谐和分音；bounce 为落地弹跳；n 为连击次数 */
F.metal = (A, o) => {
  const t0 = o.t0, f = o.f || 2100;
  const ratios = o.ratios || [1, 2.76, 5.4, 8.93];
  const amps = o.amps || [0.5, 0.3, 0.18, 0.08];
  const decs = (o.decays || [1.2, 0.7, 0.4, 0.25]).map(d => d * (o.len || 1));
  const out = bus(A, 3 + (o.n || 1) * 0.3, { send: o.send ?? 0.3, lp: o.muffle || 0, pan: o.pan ?? R(-0.15, 0.15), gain: 0.32 * (o.gain ?? 1) });
  const times = o.bounce ? [0, 0.2, 0.34, 0.44, 0.51, 0.56] : Array.from({ length: o.n || 1 }, (_, i) => i === 0 ? 0 : i * (o.spread || 0.12) * R(0.7, 1.3));
  const vols = o.bounce ? [1, 0.55, 0.36, 0.22, 0.13, 0.08] : times.map((_, i) => (i === 0 ? 1 : R(0.35, 0.8)));
  times.forEach((dt, i) => {
    const t = t0 + dt, ff = f * R(0.985, 1.015);
    strike(A, t, ratios.map(r => ff * r), amps, decs.map(d => d * (o.bounce ? 0.4 + vols[i] : 1)), out, vols[i]);
    if (o.beat) strike(A, t, [ff * 1.004], [amps[0] * 0.6], [decs[0]], out, vols[i]);
    burst(A, t, 'white', 'highpass', Math.min(9000, ff * 1.8), 0.7, 0.0008, (o.tick ?? 0.3) * vols[i], 0.012, out);
    if (o.damp) { /* 被手掌握住：已经由很短的 decays 表达 */ }
  });
  if (o.thud) { const e = env(A, t0, 0.002, o.thud, 0.1, out); tone(A, 'sine', 140, 80, t0, 0.12, e); }
};

/** 陶瓷/瓷器：set 放下、shatter 摔碎、roll 碎片打转 */
F.ceramic = (A, o) => {
  const t0 = o.t0, kind = o.kind || 'set';
  const out = bus(A, 3, { send: o.send ?? 0.25, lp: o.muffle || 0, gain: 0.6 * (o.gain ?? 1) });
  if (kind === 'set') {
    const f = o.f || 2600;
    burst(A, t0, 'white', 'bandpass', f * 0.9, 1.5, 0.001, 0.6, 0.03, out);
    strike(A, t0, [f, f * 1.47, f * 2.31], [0.25, 0.14, 0.07], [0.18, 0.12, 0.08], out, o.ring ?? 1);
    const e = env(A, t0, 0.002, 0.4 * (o.heavy ?? 0.5), 0.08, out); tone(A, 'sine', 160, 110, t0, 0.1, e);
    if (o.n > 1) F.ceramic(A, { ...o, n: o.n - 1, t0: t0 + R(0.12, 0.2), gain: (o.gain ?? 1) * 0.6 });
  } else if (kind === 'shatter') {
    const e = env(A, t0, 0.002, 0.8, 0.12, out);
    tone(A, 'sine', 130, 70, t0, 0.14, e);
    burst(A, t0, 'white', 'bandpass', o.f || 2600, 0.6, 0.001, 1.0, 0.09, out);
    strike(A, t0, [1830, 2970, 4420, 6100].map(x => x * (o.pitch || 1)), [0.4, 0.3, 0.22, 0.12], [0.28, 0.2, 0.14, 0.1], out, 0.8);
    const N = o.shards || 30;
    for (let i = 0; i < N; i++) {
      const k = Math.random(), t = t0 + 0.02 + k * k * (o.spreadT || 0.95);
      const a = (1 - k) * R(0.15, 0.4), ff = R(3000, 9500) * (o.pitch || 1);
      strike(A, t, [ff, ff * R(1.3, 1.6)], [a, a * 0.5], [R(0.03, 0.12), R(0.02, 0.07)], out);
      if (Math.random() < 0.4) burst(A, t, 'white', 'highpass', 4500, 0.7, 0.001, a * 0.5, 0.015, out);
    }
  } else if (kind === 'roll') {
    // 一片碎瓷打着转滚两圈：越来越快、越来越轻的细碎触地
    let t = t0, gap = o.slow || 0.11, v = 0.5;
    for (let i = 0; i < (o.ticks || 16); i++) {
      const ff = (o.f || 5200) * R(0.9, 1.1);
      strike(A, t, [ff, ff * 1.5], [v * 0.4, v * 0.2], [0.03, 0.02], out);
      burst(A, t, 'white', 'bandpass', o.surface || 3000, 2, 0.001, v * 0.25, 0.015, out);
      t += gap; gap *= o.accel || 0.86; v *= 0.9;
    }
  }
};

/** 纸：翻动、揉、折、戳破、展开；grains 为沙沙颗粒数 */
F.paper = (A, o) => {
  const t0 = o.t0, dur = o.dur || 0.5;
  const out = bus(A, dur + 1.5, { send: o.send ?? 0.08, gain: 0.45 * (o.gain ?? 1) });
  const [lo, hi] = o.band || [2400, 5200];
  for (let i = 0; i < (o.grains || 7); i++) burst(A, t0 + R(0, dur), 'white', 'bandpass', R(lo, hi), o.q || 0.9, R(0.004, 0.02), R(0.15, 0.5) * (o.crisp || 1), R(0.03, 0.1), out);
  if (o.bed !== 0) burst(A, t0 + 0.04, 'pink', 'highpass', 900, 0.5, dur * 0.2, 0.15 * (o.bed || 1), dur * 0.6, out);
  if (o.snap) burst(A, t0 + dur, 'white', 'highpass', 2200, 0.7, 0.002, 0.6 * o.snap, 0.05, out);
  if (o.tear) { const g = shape(A, [[t0 + dur * 0.5, 0], [t0 + dur * 0.55, 0.5], [t0 + dur * 0.9, 0.3], [t0 + dur, 0]], out); noise(A, 'white', t0 + dur * 0.5, dur * 0.5, filt(A, 'bandpass', 3500, 1.5, g)); }
  if (o.roller) F.wood(A, { t0: t0 + dur, f: 0, body: 700, click: 0.3, gain: 0.4 });
};

/** 衣料：摩挲、掠过、甩、帘子、扫帚 */
F.cloth = (A, o) => {
  const t0 = o.t0, d = o.dur || 0.55;
  const out = bus(A, d + 1, { send: o.send ?? 0.05, lp: o.muffle || 0, gain: 0.42 * (o.gain ?? 1) });
  const strokes = o.strokes || 1;
  for (let s = 0; s < strokes; s++) {
    const t = t0 + s * d * 0.9, dd = d * R(0.8, 1.1);
    const g = A.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.6, t + dd * (o.attack || 0.3));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dd);
    g.connect(out);
    const [f0, f1, f2] = o.sweep || [700, 1600, 900];
    const b = filt(A, 'bandpass', f0, o.q || 0.6, g);
    b.frequency.setValueAtTime(f0, t); b.frequency.linearRampToValueAtTime(f1, t + dd * 0.4); b.frequency.linearRampToValueAtTime(f2, t + dd);
    noise(A, o.white ? 'white' : 'pink', t, dd, filt(A, 'highpass', o.hp || 350, 0.5, b));
  }
  if (o.snap) burst(A, t0 + d * 0.8, 'white', 'bandpass', 1800, 2, 0.002, 0.4 * o.snap, 0.04, out);
  if (o.rings) for (let i = 0; i < o.rings; i++) F.wood(A, { t0: t0 + R(0, d), f: 0, body: R(900, 1300), q: 10, click: 0.2, ring: 0.06, gain: 0.25 });
};

/** 脚步：木板/石板；away/toward 远近；far 隔墙；run 跑；boots 靴；pattern 节奏 */
F.steps = (A, o) => {
  const n = o.count || o.n || 4;
  const pattern = o.pattern || null;
  let t = o.t0;
  for (let i = 0; i < n; i++) {
    let v = 1;
    if (o.away) v = 1 - i / (n + 1);
    if (o.toward) v = 0.4 + 0.6 * (i + 1) / n;
    if (pattern) v *= pattern[i % pattern.length];
    const far = o.far ? 1 : 0;
    const out = bus(A, 1, { send: o.send ?? (0.25 + far * 0.2), lp: (o.far ? 900 : o.away ? 2000 - i * 150 : 2800), pan: (o.pan || 0) + (i % 2 ? 0.1 : -0.1), gain: 0.5 * v * (o.gain ?? 1) * (o.far ? 0.5 : 1) });
    const e = env(A, t, 0.002, 0.9, o.boots ? 0.06 : 0.08, out);
    tone(A, 'sine', o.boots ? 95 : 82, 55, t, 0.09, e);
    burst(A, t, 'pink', 'lowpass', o.stone ? 1400 : 900, 0.7, 0.003, 0.7, 0.07, out);
    burst(A, t + 0.01, 'white', 'bandpass', o.boots ? 2600 : 2100, o.boots ? 2 : 1, 0.001, o.boots ? 0.4 : 0.16, 0.03, out);
    if (o.creak && Math.random() < 0.35) F.creak(A, { t0: t + 0.03, dur: 0.3, gain: 0.25 * v, muffle: 2500 });
    t += (o.gap || (o.run ? 0.27 : 0.52)) * R(0.92, 1.08) * (pattern && pattern[i % pattern.length] > 1 ? 1.3 : 1);
  }
};

/** 液体：倒水、啜饮、吞咽、晃荡、水花 */
F.liquid = (A, o) => {
  const t0 = o.t0, kind = o.kind || 'pour';
  const out = bus(A, (o.dur || 2) + 1, { send: o.send ?? 0.12, gain: 0.45 * (o.gain ?? 1) });
  if (kind === 'pour') {
    const dur = o.dur || 1.6;
    const g = shape(A, [[t0, 0], [t0 + 0.15, 0.5], [t0 + dur - 0.3, 0.5], [t0 + dur, 0]], out);
    const b = filt(A, 'bandpass', 900, 2.5, g);
    for (let k = 0; k < 12; k++) b.frequency.linearRampToValueAtTime(R(650, 1500), t0 + dur * k / 12);
    noise(A, 'white', t0, dur, filt(A, 'lowpass', 3200, 0.5, b));
    for (let i = 0; i < 40; i++) { const t = t0 + R(0.05, dur - 0.1), f = R(450, 1300), d = R(0.025, 0.06); const e = env(A, t, 0.004, R(0.04, 0.1), d, out); tone(A, 'sine', f, f * R(1.4, 1.9), t, d, e); }
  } else if (kind === 'sip') {
    const g = shape(A, [[t0, 0], [t0 + 0.05, 0.4], [t0 + 0.25, 0.25], [t0 + 0.35, 0]], out);
    noise(A, 'white', t0, 0.4, filt(A, 'bandpass', 2600, 1.5, g));
    for (let i = 0; i < 6; i++) { const t = t0 + R(0.05, 0.3), f = R(600, 1100); const e = env(A, t, 0.003, 0.08, 0.04, out); tone(A, 'sine', f, f * 1.6, t, 0.04, e); }
  } else if (kind === 'swallow') {
    const e = env(A, t0, 0.03, 0.5, 0.12, out); tone(A, 'sine', 180, 90, t0, 0.15, e);
    burst(A, t0 + 0.02, 'pink', 'bandpass', 500, 3, 0.02, 0.3, 0.1, out);
  } else if (kind === 'slosh') {
    for (let s = 0; s < 3; s++) {
      const t = t0 + s * 0.35, g = shape(A, [[t, 0], [t + 0.12, 0.45], [t + 0.35, 0]], out);
      const b = filt(A, 'bandpass', 600, 2, g); b.frequency.setValueAtTime(400, t); b.frequency.linearRampToValueAtTime(1200, t + 0.2);
      noise(A, 'pink', t, 0.36, b);
    }
  } else if (kind === 'splash') {
    burst(A, t0, 'white', 'bandpass', 1800, 0.8, 0.005, 0.6, 0.25, out);
    burst(A, t0, 'pink', 'lowpass', 600, 0.7, 0.01, 0.4, 0.2, out);
    for (let i = 0; i < 14; i++) { const t = t0 + R(0.05, 0.6), f = R(900, 2600); const e = env(A, t, 0.003, R(0.03, 0.08), 0.05, out); tone(A, 'sine', f, f * 1.7, t, 0.05, e); }
  }
};

/** 呼吸与人声片段：吸气、吐气、疼、喘、咳、轻笑、吹灯 */
F.breath = (A, o) => {
  const t0 = o.t0, kind = o.kind || 'out';
  const out = bus(A, 3, { send: o.send ?? 0.04, gain: 0.32 * (o.gain ?? 1), lp: o.muffle || 0 });
  const puff = (t, d, f, peak, inhale) => {
    const g = shape(A, inhale ? [[t, 0], [t + d * 0.7, peak], [t + d, 0]] : [[t, 0], [t + d * 0.15, peak], [t + d, 0]], out);
    noise(A, 'pink', t, d, filt(A, 'bandpass', f, 0.9, g));
  };
  if (kind === 'out') puff(t0, 0.7, 900, 0.5, false);
  else if (kind === 'in') puff(t0, 0.55, 1400, 0.45, true);
  else if (kind === 'pain') { puff(t0, 0.45, 2200, 0.55, true); const e = env(A, t0 + 0.15, 0.05, 0.08, 0.25, out); tone(A, 'triangle', 380, 320, t0 + 0.15, 0.3, filt(A, 'bandpass', 700, 4, e)); }
  else if (kind === 'labored') for (let i = 0; i < (o.n || 4); i++) { puff(t0 + i * 0.62, 0.28, 1500, 0.35, true); puff(t0 + i * 0.62 + 0.3, 0.3, 1000, 0.3, false); }
  else if (kind === 'cough') for (let i = 0; i < (o.n || 2); i++) { const t = t0 + i * 0.28; burst(A, t, 'pink', 'bandpass', 700, 1.2, 0.006, 0.7, 0.14, out); const e = env(A, t, 0.005, 0.2, 0.12, out); tone(A, 'sawtooth', 160, 120, t, 0.14, filt(A, 'lowpass', 900, 1, e)); }
  else if (kind === 'laugh') for (let i = 0; i < (o.n || 3); i++) { const t = t0 + i * 0.16; puff(t, 0.12, 1200, 0.4 * (1 - i * 0.2), false); }
  else if (kind === 'blow') { puff(t0, 0.45, 1100, 0.5, false); burst(A, t0 + 0.3, 'pink', 'lowpass', 300, 0.7, 0.01, 0.4, 0.15, out); }
};

/** 心跳：一两下沉闷的 lub-dub */
F.heart = (A, o) => {
  const out = bus(A, 3, { gain: 0.9 * (o.gain ?? 1), lp: 300 });
  for (let i = 0; i < (o.n || 2); i++) {
    const t = o.t0 + i * (60 / (o.bpm || 72));
    for (const [dt, a] of [[0, 1], [0.16, 0.65]]) { const e = env(A, t + dt, 0.01, a, 0.13, out); tone(A, 'sine', 62, 42, t + dt, 0.16, e); }
  }
};

/** 人群：低语、窃窃私语、倒吸气、哄笑、推搡 */
F.crowd = (A, o) => {
  const t0 = o.t0, dur = o.dur || 2.2, kind = o.kind || 'murmur';
  const out = bus(A, dur + 1, { send: o.send ?? 0.3, lp: o.lp || 2400, gain: 0.5 * (o.gain ?? 1) });
  const voices = o.voices || 6;
  for (let v = 0; v < voices; v++) {
    const pan = A.ctx.createStereoPanner ? A.ctx.createStereoPanner() : null;
    const vg = A.ctx.createGain(); vg.gain.value = 0.0001;
    if (pan) { pan.pan.value = R(-0.8, 0.8); vg.connect(pan); pan.connect(out); } else vg.connect(out);
    const f1 = filt(A, 'bandpass', R(350, 750), kind === 'whisper' ? 2 : 5, vg), f2 = filt(A, 'bandpass', R(1100, 2200), 6, vg);
    const src = noise(A, kind === 'whisper' ? 'white' : 'pink', t0, dur, f1); src.connect(f2);
    let t = t0 + R(0, 0.3);
    const amp = kind === 'whisper' ? 0.12 : R(0.1, 0.22);
    while (t < t0 + dur - 0.2) {
      const d = kind === 'laugh' ? R(0.08, 0.14) : R(0.12, 0.3);
      vg.gain.setTargetAtTime(amp * R(0.4, 1), t, 0.02);
      vg.gain.setTargetAtTime(amp * 0.12, t + d * 0.6, 0.03);
      t += d + (Math.random() < 0.15 ? R(0.2, 0.6) : 0);
    }
    vg.gain.setTargetAtTime(0.0001, t0 + dur - 0.2, 0.1);
  }
  if (kind === 'gasp') {
    const g = shape(A, [[t0, 0], [t0 + 0.35, 0.6], [t0 + 0.7, 0.2], [t0 + 1.2, 0]], out);
    noise(A, 'pink', t0, 1.3, filt(A, 'bandpass', 1600, 0.7, g));
  }
  if (kind === 'scuffle') { F.cloth(A, { t0, dur: 0.35, strokes: 3, gain: 0.8 }); F.steps(A, { t0: t0 + 0.1, n: 4, run: true, gap: 0.18, gain: 0.6 }); F.wood(A, { t0: t0 + 0.5, f: 100, body: 300, gain: 0.5 }); }
};

/** 车马：起步驶离、颠一下、停下；马的响鼻 */
F.carriage = (A, o) => {
  const t0 = o.t0, kind = o.kind || 'roll';
  if (kind === 'bump') {
    F.wood(A, { t0, f: 90, body: 260, click: 0.3, gain: 0.8, send: 0.1 });
    F.creak(A, { t0: t0 + 0.05, dur: 0.45, gain: 0.5 });
    for (let i = 0; i < 4; i++) F.metal(A, { t0: t0 + R(0.02, 0.2), f: R(2500, 4000), len: 0.2, gain: 0.15 });
    return;
  }
  if (kind === 'snort') {
    const out = bus(A, 2, { send: 0.15, gain: 0.5 * (o.gain ?? 1) });
    const g = shape(A, [[t0, 0], [t0 + 0.05, 0.7], [t0 + 0.5, 0.3], [t0 + 0.7, 0]], out);
    const b = filt(A, 'bandpass', 500, 1.5, g);
    noise(A, 'pink', t0, 0.75, b);
    const am = A.ctx.createGain(); am.gain.value = 0.4; am.connect(b);
    const lfo = A.ctx.createOscillator(); lfo.frequency.value = 28; lfo.connect(am.gain); lfo.start(t0); lfo.stop(t0 + 0.7);
    noise(A, 'white', t0, 0.7, am);
    return;
  }
  const dur = o.dur || (kind === 'stop' ? 2.6 : 4);
  const out = bus(A, dur + 1, { send: 0.1, gain: 0.5 * (o.gain ?? 1) });
  const g = A.ctx.createGain();
  const up = kind === 'stop' ? 0.2 : 0.8;
  g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.7, t0 + up);
  g.gain.setValueAtTime(0.7, t0 + dur - 0.8); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  g.connect(out);
  const am = A.ctx.createGain(); am.gain.value = 0.6; am.connect(g);
  const lfo = A.ctx.createOscillator(); lfo.frequency.setValueAtTime(2.3, t0);
  if (kind === 'stop') lfo.frequency.linearRampToValueAtTime(0.6, t0 + dur);
  const lg = A.ctx.createGain(); lg.gain.value = 0.35; lfo.connect(lg); lg.connect(am.gain); lfo.start(t0); lfo.stop(t0 + dur + 0.1);
  noise(A, 'brown', t0, dur, filt(A, 'lowpass', 220, 0.7, am));
  let gap = 0.56;
  for (let t = t0 + 0.2; t < t0 + dur - 0.3; t += gap) {
    for (const [dt, f] of [[0, 1150], [0.13, 880]]) {
      const tt = t + dt + R(-0.01, 0.01);
      burst(A, tt, 'pink', 'bandpass', f, 3, 0.001, 0.45, 0.06, g);
      const e = env(A, tt, 0.001, 0.3, 0.06, g); tone(A, 'sine', 150, 100, tt, 0.07, e);
    }
    if (kind === 'stop') gap *= 1.18;
  }
  if (Math.random() < 0.8) F.creak(A, { t0: t0 + R(0.6, dur - 1.2), dur: 0.6, gain: 0.3 });
  if (kind === 'stop') F.carriage(A, { t0: t0 + dur - 0.5, kind: 'snort', gain: 0.8 });
};

/** 火：点灯、火苗一窜 */
F.fire = (A, o) => {
  const t0 = o.t0, kind = o.kind || 'light';
  const out = bus(A, 3, { send: 0.12, gain: 0.4 * (o.gain ?? 1) });
  const d = kind === 'flare' ? 1.0 : 0.6;
  const g = shape(A, [[t0, 0], [t0 + 0.08, 0.6], [t0 + d, 0]], out);
  const b = filt(A, 'bandpass', 600, 0.8, g); b.frequency.setValueAtTime(400, t0); b.frequency.linearRampToValueAtTime(1200, t0 + 0.2);
  noise(A, 'pink', t0, d, b);
  for (let i = 0; i < (kind === 'flare' ? 18 : 6); i++) burst(A, t0 + R(0.05, d + 0.6), 'white', 'highpass', 3000, 0.7, 0.001, R(0.1, 0.3), 0.01, out);
};

/** 风：一阵 */
F.wind = (A, o) => {
  const t0 = o.t0, d = o.dur || 2.2;
  const out = bus(A, d + 1, { send: 0.05, gain: 0.4 * (o.gain ?? 1) });
  const g = shape(A, [[t0, 0], [t0 + d * 0.4, 0.7], [t0 + d, 0]], out);
  const b = filt(A, 'bandpass', 500, 0.8, g);
  b.frequency.setValueAtTime(350, t0); b.frequency.linearRampToValueAtTime(900, t0 + d * 0.4); b.frequency.linearRampToValueAtTime(400, t0 + d);
  noise(A, 'pink', t0, d, b);
  const lg = shape(A, [[t0, 0], [t0 + d * 0.45, 0.2], [t0 + d, 0]], out);
  noise(A, 'white', t0, d, filt(A, 'highpass', 3200, 0.5, lg));
};

/** 咀嚼与酥脆 */
F.chew = (A, o) => {
  const out = bus(A, 2, { gain: 0.35 * (o.gain ?? 1) });
  const crunch = o.crunch;
  for (let i = 0; i < (o.n || 4); i++) {
    const t = o.t0 + i * R(0.22, 0.3);
    burst(A, t, crunch ? 'white' : 'pink', 'bandpass', crunch ? 2800 : 900, 0.8, 0.003, crunch ? 0.6 : 0.3, crunch ? 0.08 : 0.06, out);
    if (crunch) for (let k = 0; k < 6; k++) burst(A, t + R(0, 0.06), 'white', 'highpass', 4000, 0.7, 0.001, 0.25, 0.01, out);
  }
};

/** 肚子叫 */
F.growl = (A, o) => {
  const out = bus(A, 3, { gain: 0.5 * (o.gain ?? 1), lp: 600 });
  const t0 = o.t0, d = 1.1;
  const g = shape(A, [[t0, 0], [t0 + 0.2, 0.5], [t0 + 0.7, 0.35], [t0 + d, 0]], out);
  const os = A.ctx.createOscillator(); os.type = 'sawtooth';
  os.frequency.setValueAtTime(95, t0); os.frequency.linearRampToValueAtTime(140, t0 + 0.4); os.frequency.linearRampToValueAtTime(80, t0 + d);
  const am = A.ctx.createGain(); am.gain.value = 0.5; os.connect(am); am.connect(filt(A, 'bandpass', 260, 3, g));
  const lfo = A.ctx.createOscillator(); lfo.frequency.value = 11; lfo.connect(am.gain); lfo.start(t0); lfo.stop(t0 + d);
  os.start(t0); os.stop(t0 + d + 0.05);
};

/** 呼啸而过（巴掌带风、披帛掠过） */
F.whoosh = (A, o) => {
  const t0 = o.t0, d = o.dur || 0.5;
  const out = bus(A, d + 1, { send: 0.1, gain: 0.35 * (o.gain ?? 1) });
  const g = shape(A, [[t0, 0], [t0 + d * 0.55, 0.7], [t0 + d, 0]], out);
  const b = filt(A, 'bandpass', 400, 1.2, g);
  b.frequency.setValueAtTime(300, t0); b.frequency.exponentialRampToValueAtTime(o.peak || 2400, t0 + d * 0.6); b.frequency.exponentialRampToValueAtTime(900, t0 + d);
  noise(A, 'pink', t0, d, b);
};

/** 界面音 */
F.ui = (A, o) => {
  const t0 = o.t0, k = o.kind;
  if (k === 'tap') { const out = bus(A, 0.5, { gain: 0.16 * (o.gain ?? 1), send: 0.05 }); burst(A, t0, 'pink', 'bandpass', 1500, 6, 0.001, 0.8, 0.05, out); }
  else if (k === 'seal') {
    const out = bus(A, 1, { send: 0.12, gain: 0.5 * (o.gain ?? 1) });
    const e = env(A, t0, 0.003, 0.9, 0.13, out); tone(A, 'sine', 95, 58, t0, 0.15, e);
    burst(A, t0, 'pink', 'lowpass', 700, 0.7, 0.002, 0.6, 0.1, out);
    burst(A, t0 + 0.01, 'white', 'bandpass', 3000, 1, 0.002, 0.12, 0.06, out);
  } else if (k === 'token') {
    const out = bus(A, 3, { send: 0.4, gain: 0.16 * (o.gain ?? 1) });
    strike(A, t0, [1318.5, 1318.5 * 2.76], [0.6, 0.15], [1.6, 0.6], out);
    strike(A, t0 + 0.16, [1760, 1760 * 2.76], [0.45, 0.1], [1.9, 0.6], out);
  } else if (k === 'echo') {
    const out = bus(A, 3, { send: 0.6, gain: 0.1 * (o.gain ?? 1) });
    strike(A, t0, [987.8, 987.8 * 2.76], [0.5, 0.1], [2.2, 0.8], out);
  } else if (k === 'hold') {
    const d = o.dur || 1.0;
    const out = bus(A, d + 1, { send: 0.3, gain: 0.12 * (o.gain ?? 1) });
    const g = A.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.6, t0 + d); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.25);
    g.connect(out);
    const b = filt(A, 'bandpass', 600, 4, g);
    b.frequency.setValueAtTime(500, t0); b.frequency.exponentialRampToValueAtTime(2200, t0 + d);
    noise(A, 'pink', t0, d + 0.3, b);
  }
};

// ---------------------------------------------------------------- id → [家族, 参数]
// 描述来自 game/data/asset_plan.json 的 sfx[].desc
export const TABLE = {
  // 木 / 敲击
  knock: ['wood', { count: 3, f: 118, body: 240, q: 7, click: 0.5, clickF: 950, muffle: 2600, send: 0.32 }],
  knock_2: ['wood', { count: 2, f: 118, body: 240, q: 7, click: 0.5, clickF: 950, muffle: 2600, send: 0.32 }],
  knock_3: ['wood', { count: 3, f: 112, body: 230, q: 7, click: 0.45, clickF: 900, muffle: 2400, send: 0.35, gap: 0.36 }],   // 霍老夫人：稳、慢
  wood_knock: ['wood', { f: 150, body: 420, q: 8, click: 0.4, clickF: 1600, gain: 0.6, send: 0.2 }],
  coffin_thud: ['wood', { f: 70, body: 140, q: 5, click: 0.15, muffle: 700, dec: 0.22, ring: 0.3, gain: 0.9, send: 0.4 }],   // 门外棺材板，隔门发闷
  thud_far: ['wood', { f: 80, body: 200, q: 4, click: 0.1, muffle: 600, dec: 0.15, gain: 0.5, send: 0.45 }],
  land_thud: ['wood', { f: 75, body: 180, q: 3, click: 0.15, muffle: 1500, dec: 0.18, gain: 0.7, send: 0.2 }],
  box_heavy: ['wood', { f: 90, body: 260, q: 6, click: 0.4, dec: 0.16, gain: 0.8, send: 0.25 }],
  box_lid: ['wood', { count: 2, gap: 0.09, f: 0, body: 620, q: 10, click: 0.45, clickF: 1800, ring: 0.08, gain: 0.5 }],
  paddle_up: ['wood', { f: 0, body: 900, q: 12, click: 0.6, clickF: 2200, ring: 0.06, gain: 0.5, send: 0.4 }],
  gavel: ['wood', { f: 190, body: 760, q: 10, click: 0.5, clickF: 2400, ring: 0.14, gain: 0.9, send: 0.55 }],
  chopsticks: ['wood', { count: 3, gap: 0.12, f: 0, body: 2400, q: 12, click: 0.4, clickF: 3500, ring: 0.03, gain: 0.3, send: 0.1 }],
  latch: ['wood', { count: 2, gap: 0.14, f: 0, body: 900, q: 8, click: 0.6, clickF: 2600, ring: 0.05, gain: 0.5 }],
  door_close: ['wood', { f: 85, body: 220, q: 5, click: 0.3, dec: 0.16, ring: 0.2, gain: 0.7, send: 0.35 }],
  door_slam_far: ['wood', { f: 70, body: 180, q: 4, click: 0.2, muffle: 800, dec: 0.2, ring: 0.3, gain: 0.55, send: 0.6 }],
  window_shut: ['wood', { count: 2, gap: 0.08, f: 110, body: 520, q: 7, click: 0.35, gain: 0.55, send: 0.3 }],
  stool_fall: ['wood', { count: 4, gap: 0.13, decay: 0.55, f: 90, body: 300, q: 5, click: 0.3, muffle: 1400, gain: 0.6, send: 0.45 }],
  pat: ['wood', { count: 2, gap: 0.2, f: 0, body: 500, q: 1.2, click: 0.25, clickF: 1200, ring: 0.04, gain: 0.35, send: 0.05 }],
  stone_kick: ['wood', { count: 3, gap: 0.16, decay: 0.5, f: 0, body: 1800, q: 6, click: 0.6, clickF: 3000, ring: 0.03, gain: 0.45, send: 0.25 }],
  seal_press: ['ui', { kind: 'seal', gain: 1.3 }],
  mirror_set: ['metal', { f: 620, ratios: [1, 2.1, 3.7], amps: [0.35, 0.2, 0.1], decays: [0.5, 0.3, 0.2], thud: 0.5, gain: 0.7, tick: 0.2 }],
  // 吱呀 / 摩擦
  door_creak: ['creak', { dur: 1.4 }],
  door_open: ['creak', { dur: 0.9, rate: [30, 50, 40], gain: 0.8 }],
  door_rattle: ['wood', { count: 3, gap: 0.06, decay: 0.7, f: 0, body: 400, q: 6, click: 0.25, muffle: 2000, gain: 0.35, send: 0.3 }],
  wood_creak: ['creak', { dur: 0.6, rate: [20, 36, 28], res: [520, 1100, 2100], gain: 0.7 }],
  chair_drag: ['creak', { dur: 0.7, scrape: true, res: [700, 1500], gain: 0.9 }],
  brazier_kick: ['creak', { dur: 0.6, scrape: true, res: [1500, 3200], gain: 0.8 }],
  wheelchair_roll: ['creak', { dur: 1.2, rate: [16, 26, 18], res: [400, 900, 1700], gain: 0.6 }],
  bamboo_scrape: ['paper', { dur: 1.4, grains: 14, band: [2000, 5000], crisp: 0.6, bed: 1.2, gain: 0.5 }],
  bamboo_throw: ['cloth', { dur: 0.9, sweep: [1500, 4000, 2000], white: true, gain: 0.8, rings: 3 }],
  broom_sweep: ['cloth', { dur: 0.6, strokes: 3, sweep: [2000, 3500, 2500], white: true, q: 0.8, gain: 0.5 }],
  // 金属 / 铃 / 玉
  hairpin_drop: ['metal', { f: 2350, ratios: [1, 1.63, 2.33, 3.04], amps: [0.5, 0.32, 0.2, 0.1], decays: [0.45, 0.3, 0.2, 0.12], bounce: true, gain: 1.6, tick: 0.35 }],
  bell_ring: ['metal', { f: 2100, ratios: [1, 2.32, 4.25, 6.63], amps: [0.5, 0.3, 0.18, 0.08], decays: [1.8, 1.0, 0.55, 0.3], beat: true, send: 0.35 }],
  bell_half: ['metal', { f: 2100, ratios: [1, 2.32, 4.25], amps: [0.4, 0.2, 0.1], decays: [0.18, 0.1, 0.06], gain: 0.8 }],
  bell_muffle: ['metal', { f: 2000, ratios: [1, 2.32], amps: [0.3, 0.1], decays: [0.06, 0.04], muffle: 1500, gain: 0.9, tick: 0.1 }],
  bell_ghost: ['metal', { f: 2200, ratios: [1, 2.32, 4.25], amps: [0.3, 0.15, 0.06], decays: [3.0, 1.6, 0.8], send: 0.9, gain: 0.35, tick: 0.05 }],
  bells: ['metal', { f: 2600, n: 5, spread: 0.1, decays: [1.2, 0.7, 0.4, 0.25], gain: 0.6 }],
  chain_clink: ['metal', { f: 3400, n: 4, spread: 0.06, ratios: [1, 1.7, 2.9], amps: [0.3, 0.2, 0.1], decays: [0.12, 0.08, 0.05], gain: 0.5 }],
  coins_clink: ['metal', { f: 3800, n: 5, spread: 0.05, ratios: [1, 1.5, 2.6], amps: [0.3, 0.2, 0.1], decays: [0.2, 0.12, 0.06], gain: 0.5 }],
  gold_clink: ['metal', { f: 1500, n: 2, spread: 0.14, ratios: [1, 2.4, 4.1], amps: [0.45, 0.2, 0.08], decays: [0.5, 0.25, 0.12], thud: 0.4, gain: 0.7 }],
  key_clink: ['metal', { f: 3000, n: 3, spread: 0.07, ratios: [1, 1.9, 3.1], amps: [0.3, 0.2, 0.1], decays: [0.18, 0.1, 0.05], gain: 0.5 }],
  jade_clink: ['metal', { f: 3900, ratios: [1, 2.9, 5.1], amps: [0.35, 0.15, 0.06], decays: [0.35, 0.2, 0.1], n: 2, spread: 0.09, gain: 0.45 }],
  jade_bounce: ['metal', { f: 3600, ratios: [1, 2.7, 4.9], amps: [0.35, 0.18, 0.07], decays: [0.3, 0.18, 0.1], bounce: true, gain: 0.7 }],
  jade_shatter: ['ceramic', { kind: 'shatter', pitch: 1.35, shards: 22, spreadT: 0.6, gain: 0.8 }],
  spoon_clink: ['metal', { f: 3100, ratios: [1, 2.2, 3.6], amps: [0.3, 0.14, 0.06], decays: [0.25, 0.14, 0.07], n: 2, spread: 0.18, gain: 0.45 }],
  cup_tap: ['metal', { f: 2900, ratios: [1, 1.47, 2.31], amps: [0.3, 0.14, 0.07], decays: [0.3, 0.18, 0.1], n: 2, spread: 0.25, gain: 0.4 }],
  // 陶瓷
  cup_set: ['ceramic', { kind: 'set', f: 2800, heavy: 0.4, gain: 0.7 }],
  bowl_set: ['ceramic', { kind: 'set', f: 1900, heavy: 0.8, gain: 0.8 }],
  bowl_shatter: ['ceramic', { kind: 'shatter', gain: 1.0 }],
  shard_roll: ['ceramic', { kind: 'roll', f: 5200, ticks: 16, slow: 0.12, gain: 0.7 }],
  pill_roll: ['ceramic', { kind: 'roll', f: 1800, surface: 900, ticks: 14, slow: 0.09, accel: 0.93, gain: 0.35 }],
  // 纸
  paper_rustle: ['paper', { dur: 0.5, grains: 7 }],
  paper: ['paper', { dur: 0.5, grains: 7 }],
  page_turn: ['paper', { dur: 0.35, grains: 5, snap: 0.5, gain: 0.6 }],
  paper_crinkle: ['paper', { dur: 0.6, grains: 16, band: [3000, 7000], crisp: 1.3, bed: 0.4 }],
  paper_fold: ['paper', { dur: 0.45, grains: 6, snap: 0.8 }],
  paper_poke: ['paper', { dur: 0.35, grains: 3, tear: true, gain: 0.7 }],
  scroll_unroll: ['paper', { dur: 1.0, grains: 10, bed: 1.4, roller: true }],
  brush_write: ['cloth', { dur: 0.42, strokes: 3, sweep: [1400, 2000, 1600], q: 0.8, gain: 0.4, send: 0.03 }],
  // 衣料
  cloth_rustle: ['cloth', { dur: 0.55 }],
  cloth: ['cloth', { dur: 0.55 }],
  cloth_tie: ['cloth', { dur: 0.4, snap: 1, gain: 0.8 }],
  silk_swish: ['cloth', { dur: 0.32, attack: 0.5, sweep: [900, 3200, 1400], gain: 0.7 }],
  curtain_sweep: ['cloth', { dur: 0.8, sweep: [600, 1800, 800], rings: 4, gain: 0.7 }],
  slap_whoosh: ['whoosh', { dur: 0.28, peak: 3200, gain: 1.0 }],
  // 脚步
  footsteps: ['steps', { n: 4 }],
  footsteps_in: ['steps', { n: 5, toward: true, creak: true }],
  footsteps_out: ['steps', { n: 5, away: true }],
  footsteps_far: ['steps', { n: 5, far: true }],
  footsteps_run: ['steps', { n: 8, run: true, stone: true, gain: 0.9 }],
  footsteps_boots: ['steps', { n: 5, boots: true, stone: true, toward: true }],
  footsteps_suihe: ['steps', { n: 6, pattern: [0.6, 0.6, 1.1], gap: 0.36 }],         // 两轻一重
  stairs: ['steps', { n: 6, gap: 0.42, creak: true, gain: 0.9 }],
  // 液体
  pour: ['liquid', { kind: 'pour', dur: 1.6 }],
  sip: ['liquid', { kind: 'sip' }],
  swallow: ['liquid', { kind: 'swallow' }],
  water_slosh: ['liquid', { kind: 'slosh' }],
  fish_splash: ['liquid', { kind: 'splash', gain: 0.6 }],
  // 呼吸 / 身体 / 人声片段（只做气声，不做嗓音）
  breath_near: ['breath', { kind: 'out' }],
  breath_pain: ['breath', { kind: 'pain' }],
  breath_labored: ['breath', { kind: 'labored', n: 4 }],
  heartbeat: ['heart', { n: 2, bpm: 68 }],
  cough: ['breath', { kind: 'cough', n: 2 }],
  laugh_soft: ['breath', { kind: 'laugh', n: 3, gain: 0.8 }],
  blow_out: ['breath', { kind: 'blow' }],
  chew_soft: ['chew', { n: 4 }],
  pastry_crunch: ['chew', { n: 2, crunch: true }],
  stomach_growl: ['growl', {}],
  // 人群
  crowd_murmur: ['crowd', { kind: 'murmur', dur: 2.6, gain: 0.8 }],
  crowd_whisper: ['crowd', { kind: 'whisper', dur: 1.8, voices: 3, lp: 5000, gain: 0.6 }],
  crowd_gasp: ['crowd', { kind: 'gasp', dur: 1.2, voices: 0 }],
  crowd_laugh: ['crowd', { kind: 'laugh', dur: 1.6, voices: 8, gain: 0.9 }],
  scuffle: ['crowd', { kind: 'scuffle', dur: 1.0, voices: 3, gain: 0.8 }],
  // 车马
  carriage_roll: ['carriage', { kind: 'roll', dur: 4 }],
  carriage: ['carriage', { kind: 'roll', dur: 4 }],
  carriage_bump: ['carriage', { kind: 'bump' }],
  carriage_stop: ['carriage', { kind: 'stop' }],
  horse_snort: ['carriage', { kind: 'snort' }],
  // 火与风
  candle_light: ['fire', { kind: 'light' }],
  fire_flare: ['fire', { kind: 'flare' }],
  wind_gust: ['wind', { dur: 2.4 }],
  // 旧样例里用过的名字
  tea_pour: ['liquid', { kind: 'pour', dur: 1.8 }],
  footsteps_near: ['steps', { n: 4, toward: true }],
  footsteps_away: ['steps', { n: 5, away: true }],
  chair: ['wood', { f: 140, body: 520, q: 6, click: 0.4, gain: 0.5 }],
  paper_unfold: ['paper', { dur: 0.9, grains: 12, snap: 1 }],
  brush: ['cloth', { dur: 0.42, strokes: 3, sweep: [1400, 2000, 1600], q: 0.8, gain: 0.4 }],
  bell: ['metal', { f: 2100, beat: true }],
  // 界面
  ui_tap: ['ui', { kind: 'tap' }],
  ui_hover: ['ui', { kind: 'tap', gain: 0.4 }],
  ui_seal: ['ui', { kind: 'seal' }],
  ui_token: ['ui', { kind: 'token' }],
  ui_echo: ['ui', { kind: 'echo' }],
  ui_hold: ['ui', { kind: 'hold' }],
  ui_whoosh: ['whoosh', { dur: 0.7, gain: 0.85 }],
  ui_open: ['whoosh', { dur: 0.45, gain: 0.45 }],
  ui_close: ['whoosh', { dur: 0.35, gain: 0.3 }],
  ui_page: ['paper', { dur: 0.4, grains: 5, gain: 0.5 }],
};

const ALIAS = {
  door: 'door_creak', hinge: 'door_creak', creak: 'door_creak', hairpin: 'hairpin_drop', shatter: 'bowl_shatter',
  stamp: 'seal_press', seal: 'seal_press', tea: 'pour', steps: 'footsteps', cart: 'carriage_roll', sleeve: 'cloth_rustle',
};

/** 兼容旧接口：SFX[name](A, o) */
export const SFX = new Proxy({}, { get: (_, id) => { const r = resolveSfx(id); return r ? r.fn : undefined; } });

/** id → { fn, count }（id 可带数量后缀，如 footsteps_6） */
export function resolveSfx(id) {
  if (!id) return null;
  const mk = (key, count) => {
    const [fam, params] = TABLE[key];
    const fn = F[fam];
    return fn ? { fn: (A, o) => fn(A, { ...params, ...o, gain: (params.gain ?? 1) * (o.gain ?? 1), count: o.count ?? count ?? params.count }), count } : null;
  };
  if (TABLE[id]) return mk(id);
  if (ALIAS[id] && TABLE[ALIAS[id]]) return mk(ALIAS[id]);
  const m = /^(.*?)_(\d+)$/.exec(id);
  if (m) {
    const base = TABLE[m[1]] ? m[1] : ALIAS[m[1]];
    if (base && TABLE[base]) return mk(base, parseInt(m[2], 10));
  }
  return null;
}

export const SFX_IDS = Object.keys(TABLE);
export { F as FAMILIES, R as rand, pick, bus, noise, filt, env, shape, tone, strike, burst };
