// 环境声：由“层”拼出来（房间底噪、风、竹叶、鸟、虫、人群、水、茶炉、风铃、车马、更梆、远处犬吠、丝竹拨弦……）。
// 每个 amb id = 若干层 + 参数（见文末 AMB），覆盖 asset_plan.json 的 23 个 amb id。随机事件由前瞻调度器排进 WebAudio 时间线。
import { SFX } from './sfx.js?v=202611300549-abab0f';


/** 卡普拉斯-斯特朗拨弦（离线生成，按采样率与音高缓存）：2.4 秒，衰减到约 -50 dB */
const PLUCKS = new Map();
function pluckBuffer(ctx, f) {
  const key = ctx.sampleRate + ':' + f.toFixed(2);
  if (PLUCKS.has(key)) return PLUCKS.get(key);
  const sr = ctx.sampleRate, len = Math.floor(sr * 2.4), N = Math.max(2, Math.round(sr / f));
  const buf = ctx.createBuffer(1, len, sr), y = buf.getChannelData(0);
  const ring = new Float32Array(N);
  for (let i = 0; i < N; i++) ring[i] = Math.random() * 2 - 1;
  const decay = Math.pow(10, -50 / 20 / (2.4 * f));     // 每过一个周期的衰减
  let p = 0, prev = 0;
  for (let n = 0; n < len; n++) {
    const cur = ring[p];
    const v = (cur + prev) * 0.5 * decay;
    prev = cur; ring[p] = v; y[n] = cur * 0.5;
    p = (p + 1) % N;
  }
  for (let n = 0; n < 64; n++) y[n] *= n / 64;            // 起音去咔哒
  PLUCKS.set(key, buf);
  return buf;
}

const R = (a, b) => a + Math.random() * (b - a);

function base(A, fade, opts = {}) {
  const c = A.ctx, t = c.currentTime;
  const out = c.createGain();
  out.gain.setValueAtTime(0.0001, t);
  out.gain.exponentialRampToValueAtTime(opts.level || 1, t + Math.max(0.05, fade));
  // 闷（门窗紧闭）：整体低通；大屋子：送混响
  let head = out;
  if (opts.muffle) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = opts.muffle; f.connect(out); head = f; }
  out.connect(A.ambBus);
  if (opts.room) { const s = c.createGain(); s.gain.value = opts.room; out.connect(s); s.connect(A.sfxSend); }
  const nodes = [], timers = [];
  const loopNoise = (kind, dest, rate = 1) => {
    const s = c.createBufferSource(); s.buffer = A.noise[kind]; s.loop = true; s.playbackRate.value = rate;
    s.connect(dest); s.start(t, R(0, 3)); nodes.push(s); return s;
  };
  const F = (type, f, q, dest) => { const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q != null) b.Q.value = q; b.connect(dest); return b; };
  const G = (v, dest) => { const g = c.createGain(); g.gain.value = v; g.connect(dest); return g; };
  const P = (pan, dest) => { if (!c.createStereoPanner) return dest; const p = c.createStereoPanner(); p.pan.value = pan; p.connect(dest); return p; };
  const every = (minGap, maxGap, fn) => {
    let next = c.currentTime + R(minGap * 0.3, maxGap);
    const id = setInterval(() => {
      while (next < c.currentTime + 1.2) { try { fn(next); } catch (e) { /* */ } next += R(minGap, maxGap); }
    }, 250);
    timers.push(id);
  };
  // 参数缓慢漂移：用 setTargetAtTime（指数逼近，曲线永远连续）而不是线性坡道——
  // 定时器被拖慢（页面卡顿、切后台、加速测试）时线性坡道会被排到过去、参数瞬间跳变，Biquad 可能失稳（Chrome 报 “state is bad”）
  const drift = (param, lo, hi, minT, maxT) => {
    let next = c.currentTime;
    const id = setInterval(() => {
      if (next < c.currentTime) next = c.currentTime;
      while (next < c.currentTime + 1.5) { const d = R(minT, maxT); param.setTargetAtTime(R(lo, hi), next, d / 3); next += d; }
    }, 300);
    timers.push(id);
  };
  const stop = (f = 2) => {
    const tt = c.currentTime;
    out.gain.cancelScheduledValues(tt);
    out.gain.setValueAtTime(out.gain.value, tt);
    out.gain.exponentialRampToValueAtTime(0.0001, tt + Math.max(0.05, f));
    timers.forEach(clearInterval);
    setTimeout(() => { nodes.forEach(n => { try { n.stop(); } catch (e) { /* */ } }); try { out.disconnect(); } catch (e) { /* */ } }, f * 1000 + 200);
  };
  // 让 SFX 的声音进环境声总线
  const fx = { ctx: c, noise: A.noise, sfxBus: head, sfxSend: A.sfxSend };
  return { A, c, out: head, root: out, loopNoise, F, G, P, every, drift, stop, fx, nodes, timers };
}

// ---------------------------------------------------------------- 层
const L = {
  /** 房间底噪 */
  room(b, { level = 0.05, lp = 240 } = {}) {
    b.loopNoise('brown', b.G(level, b.F('lowpass', lp, 0.5, b.out)));
    b.loopNoise('pink', b.G(level * 0.12, b.F('bandpass', 1300, 0.4, b.out)));
  },
  /** 风：带阵势 */
  wind(b, { level = 0.06, lo = 320, hi = 780, gust = [1.8, 4.5] } = {}) {
    const g = b.G(level, b.out);
    const bp = b.F('bandpass', 500, 0.9, g);
    b.loopNoise('pink', bp);
    b.drift(bp.frequency, lo, hi, 1.5, 4);
    b.drift(g.gain, level * 0.35, level * 1.6, gust[0], gust[1]);
  },
  /** 叶子沙沙（竹叶、落叶），随风起伏 */
  leaves(b, { level = 0.02, hp = 2800 } = {}) {
    const g = b.G(level, b.out);
    b.loopNoise('white', b.F('highpass', hp, 0.5, g));
    b.drift(g.gain, level * 0.3, level * 1.5, 1.2, 3.5);
  },
  /** 鸟：几声啁啾组成一句 */
  birds(b, { rate = [3, 9], level = 0.025, pitch = 1, far = false } = {}) {
    const dest = far ? b.F('lowpass', 3500, 0.5, b.G(0.6, b.out)) : b.out;
    b.every(rate[0], rate[1], t => {
      const n = Math.round(R(2, 5)), pan = R(-0.8, 0.8), base = R(2800, 4600) * pitch;
      for (let i = 0; i < n; i++) {
        const tt = t + i * R(0.08, 0.16), d = R(0.04, 0.09);
        const e = b.c.createGain(); e.gain.setValueAtTime(0.0001, tt); e.gain.exponentialRampToValueAtTime(level * R(0.5, 1), tt + 0.01); e.gain.exponentialRampToValueAtTime(0.0001, tt + d);
        e.connect(b.P(pan, dest));
        const o = b.c.createOscillator(); const f = base * R(0.9, 1.15);
        o.frequency.setValueAtTime(f, tt); o.frequency.exponentialRampToValueAtTime(f * R(0.7, 1.4), tt + d);
        o.connect(e); o.start(tt); o.stop(tt + d + 0.02);
      }
    });
  },
  /** 一声晨鸟（长一点的哨音） */
  dawnBird(b, { rate = [6, 14], level = 0.03 } = {}) {
    b.every(rate[0], rate[1], t => {
      const pan = R(-0.6, 0.6);
      for (let i = 0; i < 2; i++) {
        const tt = t + i * 0.32, d = 0.26;
        const e = b.c.createGain(); e.gain.setValueAtTime(0.0001, tt); e.gain.exponentialRampToValueAtTime(level, tt + 0.04); e.gain.exponentialRampToValueAtTime(0.0001, tt + d);
        e.connect(b.P(pan, b.out));
        const o = b.c.createOscillator(); o.frequency.setValueAtTime(2600 - i * 200, tt); o.frequency.linearRampToValueAtTime(3300 - i * 300, tt + d * 0.5); o.frequency.linearRampToValueAtTime(2400, tt + d);
        o.connect(e); o.start(tt); o.stop(tt + d + 0.02);
      }
    });
  },
  /** 虫鸣 */
  insects(b, { level = 0.01, rate = [0.8, 2.6] } = {}) {
    const g = b.G(level, b.out);
    b.every(rate[0], rate[1], t => {
      const f = R(4200, 4800), n = Math.round(R(3, 7)), pan = R(-0.7, 0.7);
      for (let i = 0; i < n; i++) {
        const tt = t + i * 0.055;
        const o = b.c.createOscillator(); o.frequency.value = f;
        const e = b.c.createGain(); e.gain.setValueAtTime(0.0001, tt); e.gain.exponentialRampToValueAtTime(1, tt + 0.008); e.gain.exponentialRampToValueAtTime(0.0001, tt + 0.04);
        o.connect(e); e.connect(b.P(pan, g)); o.start(tt); o.stop(tt + 0.05);
      }
    });
  },
  /** 人群：几路共振峰滤波的噪声 + 音节起伏；swell 为一阵一阵涌过 */
  crowd(b, { level = 0.5, voices = 6, lp = 2300, near = false, laugh = 0, swell = 0 } = {}) {
    const master = b.F('lowpass', lp, 0.5, b.G(level, b.out));
    if (swell) b.drift(master.frequency, lp * 0.4, lp * 1.2, 2, 5);
    const ids = [];
    for (let v = 0; v < voices; v++) {
      const vg = b.c.createGain(); vg.gain.value = 0.0001;
      vg.connect(b.P(R(-0.85, 0.85), master));
      // 共振峰：Q 不要太高、移动不要太快（高 Q + 快速调频会让 Biquad 失稳，Chrome 会报 “state is bad”）
      const f1 = b.F('bandpass', R(350, 750), near ? 3 : 3.5, vg), f2 = b.F('bandpass', R(1100, 2100), 4, vg);
      const src = b.loopNoise(near ? 'white' : 'pink', f1); src.connect(f2);
      b.drift(f1.frequency, 300, 850, 0.25, 0.55);
      b.drift(f2.frequency, 1000, 2300, 0.25, 0.55);
      let next = b.c.currentTime + R(0, 2);
      const amp = R(0.08, 0.2) * (near ? 0.6 : 1);
      ids.push(setInterval(() => {
        while (next < b.c.currentTime + 1.2) {
          if (Math.random() < 0.2) { vg.gain.setTargetAtTime(0.0001, next, 0.08); next += R(0.6, 2.4); continue; }
          const d = R(0.12, 0.28);
          vg.gain.setTargetAtTime(amp * R(0.4, 1), next, 0.03);
          vg.gain.setTargetAtTime(amp * 0.15, next + d * 0.6, 0.04);
          next += d;
        }
      }, 250));
    }
    b.timers.push(...ids);
    if (laugh) b.every(laugh, laugh * 2.5, t => SFX.crowd_laugh(b.fx, { t0: t, gain: 0.25, dur: R(0.8, 1.4) }));
  },
  /** 水：拍岸 / 细流 / 瀑布 */
  water(b, { kind = 'lap', level = 0.05 } = {}) {
    if (kind === 'fall') { b.loopNoise('pink', b.G(level, b.F('lowpass', 1800, 0.5, b.out))); b.loopNoise('white', b.G(level * 0.2, b.F('bandpass', 3000, 0.6, b.out))); return; }
    if (kind === 'trickle') {
      b.loopNoise('pink', b.G(level * 0.4, b.F('bandpass', 1400, 1, b.out)));
      b.every(0.08, 0.25, t => {
        const f = R(700, 2000), d = R(0.03, 0.07);
        const e = b.c.createGain(); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(level * 0.5, t + 0.004); e.gain.exponentialRampToValueAtTime(0.0001, t + d);
        e.connect(b.out); const o = b.c.createOscillator(); o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 1.5, t + d); o.connect(e); o.start(t); o.stop(t + d + 0.02);
      });
      return;
    }
    const waveG = b.G(level, b.out);
    b.loopNoise('brown', b.F('lowpass', 520, 0.6, waveG));
    const lfo = b.c.createOscillator(); lfo.frequency.value = 0.18;
    const lg = b.c.createGain(); lg.gain.value = level * 0.7; lfo.connect(lg); lg.connect(waveG.gain); lfo.start(); b.nodes.push(lfo);
    b.every(2.4, 5.5, t => {
      const d = R(0.5, 1.0);
      const e = b.c.createGain(); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(level * R(0.6, 1.4), t + d * 0.3); e.gain.exponentialRampToValueAtTime(0.0001, t + d);
      e.connect(b.F('bandpass', R(800, 1600), 1.4, b.out));
      const s = b.c.createBufferSource(); s.buffer = b.A.noise.pink; s.connect(e); s.start(t, R(0, 3)); s.stop(t + d + 0.05);
    });
  },
  /** 茶炉细沸 */
  kettle(b, { level = 0.03 } = {}) {
    b.loopNoise('pink', b.G(level * 0.5, b.F('bandpass', 2200, 1.2, b.out)));
    b.every(0.05, 0.18, t => {
      const f = R(300, 900), d = R(0.02, 0.05);
      const e = b.c.createGain(); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(level * R(0.2, 0.6), t + 0.003); e.gain.exponentialRampToValueAtTime(0.0001, t + d);
      e.connect(b.out); const o = b.c.createOscillator(); o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 1.8, t + d); o.connect(e); o.start(t); o.stop(t + d + 0.02);
    });
  },
  /** 风铃 */
  chimes(b, { rate = [5, 12], level = 0.5 } = {}) {
    b.every(rate[0], rate[1], t => SFX.bells(b.fx, { t0: t, gain: 0.25 * level, f: R(2800, 3600), count: Math.round(R(2, 4)) }));
  },
  /** 车厢：车轮滚过、马蹄、木头吱嘎 */
  carriage(b, { level = 0.5, hooves = true } = {}) {
    const g = b.G(level * 0.12, b.out);
    const am = b.G(0.6, g);
    const lfo = b.c.createOscillator(); lfo.frequency.value = 2.3; const lg = b.G(0.35, am.gain); lfo.connect(lg); lfo.start(); b.nodes.push(lfo);
    b.loopNoise('brown', b.F('lowpass', 220, 0.7, am));
    if (hooves) b.every(0.5, 0.62, t => { SFX.wood(b.fx, { t0: t, f: 150, body: 1150, q: 3, click: 0.15, gain: 0.22 * level }); SFX.wood(b.fx, { t0: t + 0.13, f: 130, body: 880, q: 3, click: 0.1, gain: 0.18 * level }); });
    b.every(3, 8, t => SFX.wood_creak(b.fx, { t0: t, gain: 0.35 * level }));
    b.every(2, 6, t => SFX.carriage_bump(b.fx, { t0: t, gain: 0.15 * level }));
  },
  /** 远处马蹄、车声 */
  hooves(b, { rate = [8, 18], level = 0.4 } = {}) { b.every(rate[0], rate[1], t => SFX.carriage_roll(b.fx, { t0: t, gain: 0.25 * level, dur: R(3, 5) })); },
  /** 更梆（夜里的打更声） */
  clapper(b, { rate = [14, 30], level = 0.5 } = {}) {
    b.every(rate[0], rate[1], t => SFX.wood(b.fx, { t0: t, count: 2, gap: 0.5, f: 0, body: 900, q: 14, click: 0.3, ring: 0.2, muffle: 2400, gain: 0.25 * level, send: 0.6 }));
  },
  /** 远处犬吠（很轻、很远） */
  dog(b, { rate = [12, 26], level = 0.02 } = {}) {
    const dest = b.F('lowpass', 1200, 0.6, b.G(1, b.out));
    b.every(rate[0], rate[1], t => {
      for (let i = 0; i < Math.round(R(1, 3)); i++) {
        const tt = t + i * R(0.35, 0.5);
        const e = b.c.createGain(); e.gain.setValueAtTime(0.0001, tt); e.gain.exponentialRampToValueAtTime(level, tt + 0.02); e.gain.exponentialRampToValueAtTime(0.0001, tt + 0.16);
        e.connect(dest);
        const o = b.c.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(R(380, 480), tt); o.frequency.exponentialRampToValueAtTime(R(250, 300), tt + 0.15);
        const f = b.F('bandpass', 700, 2, e); o.connect(f); o.start(tt); o.stop(tt + 0.18);
      }
    });
  },
  /** 远处丝竹：卡普拉斯-斯特朗拨弦，五声音阶，很轻 */
  plucks(b, { rate = [0.5, 1.4], level = 0.035 } = {}) {
    const scale = [293.66, 329.63, 369.99, 440, 493.88, 587.33, 659.26];
    const dest = b.F('lowpass', 2600, 0.5, b.G(1, b.out));
    if (b.root) { const s = b.c.createGain(); s.gain.value = 0.5; dest.connect(s); s.connect(b.A.sfxSend); }
    // 拨弦在 JS 里离线算好（卡普拉斯-斯特朗，按音高缓存）：WebAudio 里带 DelayNode 的反馈环路最短只能 128 帧（≈2.9 ms），
    // 344 Hz 以上的音全变成同一个音高；而且环路里的低通若有峰值会发散（Chrome 报 “BiquadFilterNode: state is bad”）
    b.every(rate[0], rate[1], t => {
      const f = scale[Math.floor(Math.random() * scale.length)] * (Math.random() < 0.3 ? 0.5 : 1);
      const s = b.c.createBufferSource(); s.buffer = pluckBuffer(b.c, f);
      const out = b.G(level * R(0.7, 1), dest);
      s.connect(out); s.start(t);
      s.onended = () => { try { out.disconnect(); } catch (er) { /* */ } };
    });
  },
  /** 油灯细响 */
  lamp(b, { rate = [0.6, 2.2], level = 0.02 } = {}) {
    b.every(rate[0], rate[1], t => {
      const e = b.c.createGain(); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(level, t + 0.002); e.gain.exponentialRampToValueAtTime(0.0001, t + 0.02);
      e.connect(b.F('bandpass', R(2500, 5000), 2, b.out));
      const s = b.c.createBufferSource(); s.buffer = b.A.noise.white; s.connect(e); s.start(t, R(0, 3)); s.stop(t + 0.03);
    });
  },
  /** 窗纸被风吹得轻鼓 */
  windowPaper(b, { rate = [4, 9], level = 0.6 } = {}) {
    b.every(rate[0], rate[1], t => { SFX.wood(b.fx, { t0: t, f: 60, body: 140, q: 3, click: 0, muffle: 400, dec: 0.2, gain: 0.25 * level }); SFX.paper_rustle(b.fx, { t0: t + 0.05, gain: 0.15 * level }); });
  },
  /** 偶发事件：远处脚步、压低的说话、首饰、扇子、衣料、门 */
  events(b, { steps = 0, whisper = 0, jewelry = 0, fan = 0, cloth = 0, door = 0, creak = 0, level = 0.5 } = {}) {
    if (steps) b.every(steps, steps * 2.2, t => SFX.footsteps_far(b.fx, { t0: t, gain: 0.5 * level, count: Math.round(R(3, 6)) }));
    if (whisper) b.every(whisper, whisper * 2.2, t => SFX.crowd_whisper(b.fx, { t0: t, gain: 0.35 * level, dur: R(1.2, 2.2) }));
    if (jewelry) b.every(jewelry, jewelry * 2.4, t => SFX.jade_clink(b.fx, { t0: t, gain: 0.3 * level }));
    if (fan) b.every(fan, fan * 2.2, t => SFX.silk_swish(b.fx, { t0: t, gain: 0.25 * level }));
    if (cloth) b.every(cloth, cloth * 2.2, t => SFX.cloth_rustle(b.fx, { t0: t, gain: 0.25 * level }));
    if (door) b.every(door, door * 2.2, t => SFX.door_slam_far(b.fx, { t0: t, gain: 0.3 * level }));
    if (creak) b.every(creak, creak * 2.2, t => SFX.wood_creak(b.fx, { t0: t, gain: 0.2 * level, muffle: 2400 }));
  },
};

/** amb 配方：[层名, 参数] 列表 + 整体选项（muffle 低通、room 混响送量、level 总电平） */
const AMB = {
  amb_wedding_room: { o: { muffle: 0 }, l: [['room', { level: 0.045 }], ['birds', { rate: [7, 16], level: 0.012, far: true }], ['events', { steps: 14, whisper: 18, level: 0.35 }]] },
  amb_courtyard_dusk: { l: [['wind', { level: 0.07 }], ['leaves', { level: 0.02, hp: 3000 }], ['birds', { rate: [9, 20], level: 0.01, far: true, pitch: 0.85 }], ['events', { door: 20, level: 0.5 }]] },
  amb_gate_street: { l: [['crowd', { level: 0.22, voices: 5, lp: 1300 }], ['hooves', { rate: [8, 16], level: 0.5 }], ['wind', { level: 0.03 }], ['room', { level: 0.03, lp: 400 }]] },
  amb_hall: { o: { room: 0.35 }, l: [['room', { level: 0.06, lp: 200 }], ['events', { cloth: 6, creak: 14, level: 0.6 }]] },
  amb_bamboo_day: { l: [['leaves', { level: 0.028, hp: 2600 }], ['wind', { level: 0.045 }], ['birds', { rate: [2.5, 7], level: 0.02 }]] },
  amb_bamboo_night: { l: [['leaves', { level: 0.022, hp: 2600 }], ['wind', { level: 0.04, gust: [2.5, 6] }], ['insects', { level: 0.012 }], ['events', { creak: 16, level: 0.5 }]] },
  amb_room_night: { l: [['room', { level: 0.04 }], ['lamp', { level: 0.015 }], ['windowPaper', { rate: [5, 11], level: 0.6 }], ['insects', { level: 0.006, rate: [1.5, 4] }]] },
  amb_boudoir_crowd: { l: [['room', { level: 0.04 }], ['crowd', { level: 0.3, voices: 5, near: true, lp: 3200 }], ['events', { jewelry: 4, cloth: 5, level: 0.6 }]] },
  amb_room_morning: { l: [['room', { level: 0.04 }], ['birds', { rate: [2.5, 6], level: 0.018 }], ['crowd', { level: 0.08, voices: 3, lp: 700 }]] },
  amb_street_day: { l: [['crowd', { level: 0.45, voices: 8, lp: 2400 }], ['hooves', { rate: [6, 12], level: 0.6 }], ['events', { steps: 5, level: 0.5 }]] },
  amb_teahouse: { l: [['room', { level: 0.04 }], ['kettle', { level: 0.03 }], ['crowd', { level: 0.12, voices: 5, lp: 900 }], ['chimes', { rate: [7, 16], level: 0.5 }]] },
  amb_carriage_night: { l: [['carriage', { level: 0.9 }], ['clapper', { rate: [16, 30], level: 0.6 }], ['insects', { level: 0.004 }]] },
  amb_carriage_day: { l: [['carriage', { level: 0.9 }], ['crowd', { level: 0.16, voices: 5, lp: 1100 }]] },
  amb_alley_dusk: { l: [['wind', { level: 0.05 }], ['crowd', { level: 0.12, voices: 5, lp: 1200, laugh: 9 }], ['dog', { rate: [14, 30], level: 0.015 }]] },
  amb_garden_party: { l: [['crowd', { level: 0.2, voices: 6, lp: 1600, laugh: 8 }], ['water', { kind: 'fall', level: 0.025 }], ['plucks', { rate: [0.45, 1.3], level: 0.03 }]] },
  amb_garden_quiet: { l: [['water', { kind: 'trickle', level: 0.03 }], ['birds', { rate: [3, 8], level: 0.016 }], ['crowd', { level: 0.04, voices: 4, lp: 600 }]] },
  amb_auction: { o: { room: 0.25 }, l: [['crowd', { level: 0.32, voices: 8, lp: 2200, laugh: 14 }], ['events', { fan: 3.5, cloth: 5, level: 0.7 }]] },
  amb_night_market: { l: [['crowd', { level: 0.5, voices: 9, lp: 2000, swell: 1, laugh: 7 }], ['carriage', { level: 0.6, hooves: false }]] },
  amb_lake: { l: [['water', { kind: 'lap', level: 0.05 }], ['wind', { level: 0.03 }], ['crowd', { level: 0.06, voices: 3, lp: 900 }]] },
  amb_bridge_wind: { l: [['wind', { level: 0.09, lo: 280, hi: 900, gust: [1.2, 3.5] }], ['leaves', { level: 0.012, hp: 3500 }], ['water', { kind: 'lap', level: 0.035 }]] },
  amb_sickroom: { l: [['room', { level: 0.025, lp: 180 }], ['insects', { level: 0.004, rate: [2, 5] }], ['wind', { level: 0.012, lo: 200, hi: 400 }]] },
  amb_dawn: { l: [['room', { level: 0.02 }], ['dawnBird', { rate: [6, 14], level: 0.022 }]] },
  amb_room_shut: { o: { muffle: 650 }, l: [['room', { level: 0.07, lp: 300 }], ['events', { steps: 9, whisper: 12, level: 0.9 }]] },
  // 旧样例与通用名
  room_quiet: { l: [['room', { level: 0.05 }], ['events', { creak: 14, level: 0.4 }]] },
  room_night: { l: [['room', { level: 0.045 }], ['insects', { level: 0.01 }]] },
  night_bamboo: { l: [['leaves', { level: 0.02 }], ['wind', { level: 0.06 }], ['insects', { level: 0.008 }]] },
  wind: { l: [['wind', { level: 0.07 }], ['leaves', { level: 0.015 }]] },
  street_murmur: { l: [['crowd', { level: 0.5, voices: 6 }], ['room', { level: 0.04, lp: 380 }]] },
  rain: { l: [['rain', { level: 1 }]] },
  rain_heavy: { l: [['rain', { level: 1.6 }]] },
  lake: { l: [['water', { kind: 'lap', level: 0.05 }], ['wind', { level: 0.015 }]] },
};
L.rain = (b, { level = 1 } = {}) => {
  b.loopNoise('white', b.G(0.07 * level, b.F('lowpass', 7000, 0.4, b.F('highpass', 500, 0.5, b.out))));
  b.loopNoise('pink', b.G(0.06 * level, b.F('lowpass', 900, 0.5, b.out)));
  b.every(0.03, 0.12 / level, t => {
    const e = b.c.createGain(); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(R(0.01, 0.05), t + 0.001); e.gain.exponentialRampToValueAtTime(0.0001, t + R(0.01, 0.03));
    e.connect(b.F('bandpass', R(2000, 6500), 2, b.out));
    const s = b.c.createBufferSource(); s.buffer = b.A.noise.white; s.connect(e); s.start(t, R(0, 3)); s.stop(t + 0.05);
  });
};

const ALIAS = {
  room: 'room_quiet', room_day: 'room_quiet', indoor: 'room_quiet', quiet: 'room_quiet', night: 'room_night',
  bamboo: 'night_bamboo', street: 'street_murmur', market: 'street_murmur', crowd: 'street_murmur', water: 'lake',
};

export function resolveAmb(id) {
  const key = AMB[id] ? id : ALIAS[id];
  const rec = key && AMB[key];
  if (!rec) return null;
  return (A, fade) => {
    const b = base(A, fade, rec.o || {});
    for (const [name, p] of rec.l) { try { L[name](b, p); } catch (e) { console.warn('[云绮传] 环境声层出错', name, e); } }
    return b;
  };
}
export const AMBIENCE = AMB;
export const AMB_IDS = Object.keys(AMB);
