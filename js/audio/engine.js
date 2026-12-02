// 声音引擎（WebAudio）。
//   master ← 压限器
//     ├ 音乐总线 ← 闪避（人声出现时压低）← 两个交替的 <audio>（交叉淡化、循环处也交叉淡化以免 mp3 循环缝）
//     ├ 人声总线 ← 配音（narr/thought 干声贴耳；self/speech 送房间混响）
//     ├ 音效总线 ← 合成音效 + 环境声（环境声在选择时压低）
//     └ 混响回路 ← 程序生成的房间脉冲响应
import { SFX, resolveSfx } from './sfx.js?v=202612022117-90e54c';
import { watchMedia, fetchRetry } from '../assets.js?v=202612022117-90e54c';
import { AMBIENCE, resolveAmb } from './ambience.js?v=202612022117-90e54c';

const LOG = '[云绮传]';

export class AudioEngine {
  constructor(assets, settings) {
    this.assets = assets;
    this.settings = Object.assign({ music: 0.75, voice: 1, sfx: 0.85 }, settings || {});
    this.muted = false;
    this.ctx = null;
    this.unlocked = false;
    this.level = 0;
    this.warned = new Set();
    this.decoded = new Map();     // vo id -> AudioBuffer
    this.voices = new Set();
    this.musicId = null;
    this.ambId = null;
    this.amb = null;
    this.choice = false;
  }

  init() {
    if (this.ctx) return true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { console.info(LOG, '浏览器不支持 WebAudio，静音运行'); return false; }
    try { this.ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { this.ctx = new AC(); }
    const c = this.ctx;
    const G = (v = 1) => { const g = c.createGain(); g.gain.value = v; return g; };
    this.comp = c.createDynamicsCompressor();
    this.comp.threshold.value = -12; this.comp.knee.value = 8; this.comp.ratio.value = 3.5;
    this.comp.attack.value = 0.006; this.comp.release.value = 0.25;
    this.master = G(this.muted ? 0 : 1);
    this.master.connect(this.comp); this.comp.connect(c.destination);
    this.musicBus = G(this.settings.music * 0.6);
    this.musicDuck = G(1);
    this.musicBus.connect(this.musicDuck); this.musicDuck.connect(this.master);
    this.voiceBus = G(this.settings.voice);
    this.voiceBus.connect(this.master);
    this.sfxBus = G(this.settings.sfx);
    this.sfxBus.connect(this.master);
    this.ambBus = G(1); this.ambChoice = G(1);
    this.ambBus.connect(this.ambChoice); this.ambChoice.connect(this.sfxBus);
    // 房间混响
    this.reverb = c.createConvolver();
    this.reverb.buffer = makeIR(c, 1.7, 3.0);
    this.reverbOut = G(0.85);
    this.reverb.connect(this.reverbOut); this.reverbOut.connect(this.master);
    this.sfxSend = G(1); this.sfxSend.connect(this.reverb);
    // 人声电平（给角色的“说话”微动用）
    this.analyser = c.createAnalyser();
    this.analyser.fftSize = 256;
    this.voiceBus.connect(this.analyser);
    this.anaBuf = new Float32Array(this.analyser.fftSize);
    // 噪声素材
    this.noise = { white: makeNoise(c, 'white'), pink: makeNoise(c, 'pink'), brown: makeNoise(c, 'brown') };
    // 两个交替的音乐元素
    this.mus = [this.makeMusicSlot(), this.makeMusicSlot()];
    this.musIdx = 0;
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) { this.ctx.suspend && this.ctx.suspend(); this.mus.forEach(s => s.el.pause()); }
      else if (this.unlocked && !this.paused) this.resume();
    });
    return true;
  }

  makeMusicSlot() {
    const el = new Audio();
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    el.loop = false;
    const slot = { el, gain: this.ctx.createGain(), src: null, id: null, routed: false };
    // 音乐文件出错：同一地址重设一次再试；这一路仍是当前曲目才接着播
    watchMedia(el, this.assets, 'music', { shouldPlay: () => !!this.musicId && this.mus && this.mus[this.musIdx] === slot && !this.paused });
    slot.gain.gain.value = 0;
    try {
      slot.src = this.ctx.createMediaElementSource(el);
      slot.src.connect(slot.gain); slot.gain.connect(this.musicBus);
      slot.routed = true;
    } catch (e) { slot.routed = false; el.volume = 0; }
    return slot;
  }

  /** 首次点按时调用（必须在用户手势的同步调用栈里） */
  unlock() {
    // iPhone 侧边静音键：把音频会话设为「播放」类，静音键拨下时也出声（Safari 17+ 的 navigator.audioSession）。
    // window.YQ_CONFIG.audio.ignoreSilentSwitch = false 可关掉（默认开）。
    try {
      const ac = (window.YQ_CONFIG && window.YQ_CONFIG.audio) || {};
      if (ac.ignoreSilentSwitch !== false && navigator.audioSession && navigator.audioSession.type !== 'playback') navigator.audioSession.type = 'playback';
    } catch (e) { /* */ }
    if (!this.init()) return;
    const c = this.ctx;
    try { c.resume(); } catch (e) { /* */ }
    // iOS：在手势里播一个空 buffer
    try { const b = c.createBuffer(1, 1, 22050); const s = c.createBufferSource(); s.buffer = b; s.connect(c.destination); s.start(0); } catch (e) { /* */ }
    // 两个音乐元素在手势里“播一下”，以后才能自由播放
    for (const s of this.mus) {
      try { const p = s.el.play(); if (p && p.catch) p.catch(() => {}); s.el.pause(); } catch (e) { /* */ }
    }
    this.unlocked = true;
    for (const [id, rec] of this.assets.vo) if (rec.buf && !this.decoded.has(id)) this.decode(id);
  }

  resume() {
    if (!this.ctx || !this.unlocked) return;
    if (this.ctx.state !== 'running') { try { this.ctx.resume(); } catch (e) { /* */ } }
    const s = this.mus && this.mus[this.musIdx];
    if (s && this.musicId && s.el.paused && !this.paused) s.el.play().catch(() => {});
  }
  pauseAll() { this.paused = true; if (!this.ctx) return; this.ctx.suspend(); (this.mus || []).forEach(s => s.el.pause()); }
  resumeAll() { this.paused = false; this.resume(); }

  setVolume(kind, v) {
    this.settings[kind] = v;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (kind === 'music') this.musicBus.gain.setTargetAtTime(v * 0.6, t, 0.05);
    if (kind === 'voice') this.voiceBus.gain.setTargetAtTime(v, t, 0.05);
    if (kind === 'sfx') this.sfxBus.gain.setTargetAtTime(v, t, 0.05);
  }
  setMuted(m) { this.muted = m; if (this.master) this.master.gain.setTargetAtTime(m ? 0 : 1, this.ctx.currentTime, 0.05); }
  get ready() { return !!this.ctx; }

  // ---------------------------------------------------------------- 配音
  decode(id) {
    const rec = this.assets.vo.get(id);
    if (!rec || !rec.buf || !this.ctx) return Promise.resolve(null);
    if (this.decoded.has(id)) return Promise.resolve(this.decoded.get(id));
    if (rec.decoding) return rec.decoding;
    rec.decoding = new Promise(res => {
      try {
        this.ctx.decodeAudioData(rec.buf.slice(0), b => { this.decoded.set(id, b); res(b); }, () => { this.assets.noteFail(id, 'decode'); res(null); });
      } catch (e) { res(null); }
    });
    return rec.decoding;
  }

  /** 取配音时长（秒）：优先已解码的真实时长，其次 manifest 的 dur */
  voDuration(id) {
    const b = this.decoded.get(id);
    if (b) return b.duration;
    const m = this.assets.voMeta(id);
    return m && m.dur ? m.dur : null;
  }

  /**
   * 播放一句配音。返回句柄 { stop(fade), seek(t), done }；没有配音返回 null。
   * kind: narr/thought 干声；self/speech 进房间混响。
   */
  async playVO(id, kind, offset = 0) {
    if (!this.ctx || !this.unlocked) return null;
    let buf = this.decoded.get(id);
    if (!buf) {
      const rec = this.assets.vo.get(id) || (await this.assets.fetchVO(id, 'misc'));
      if (!rec) return null;
      buf = await this.decode(id);
    }
    if (!buf) return null;
    const c = this.ctx;
    const out = c.createGain();
    let tail = out;
    if (kind === 'thought') {
      out.gain.value = 0.78;
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 8200;
      out.connect(lp); tail = lp;
    }
    if (kind === 'narr' || kind === 'thought') {
      // 贴耳：一点近讲的低频
      const sh = c.createBiquadFilter(); sh.type = 'lowshelf'; sh.frequency.value = 220; sh.gain.value = 2.5;
      tail.connect(sh); tail = sh;
    }
    tail.connect(this.voiceBus);
    if (kind === 'self' || kind === 'speech') {
      const send = c.createGain(); send.gain.value = kind === 'speech' ? 0.2 : 0.14;
      out.connect(send); send.connect(this.reverb);
    }
    const h = { src: null, out, buf, startedAt: 0, offset: 0, ended: false };
    let resolveDone;
    h.done = new Promise(r => { resolveDone = r; });
    const start = (off) => {
      const s = c.createBufferSource();
      s.buffer = buf; s.connect(out);
      s.onended = () => { if (h.src === s) { h.ended = true; resolveDone(); this.voiceEnd(h); } };
      h.src = s; h.offset = off; h.startedAt = c.currentTime;
      s.start(0, Math.max(0, Math.min(buf.duration - 0.01, off)));
    };
    // 句中停顿（动作手势、无声旁白）：fade>0 时暂停与恢复各做一段很短的线性淡出/淡入，避免咔哒声
    const base = out.gain.value;
    let fading = null;            // 正在淡出、稍后才停的旧音源
    const hush = () => { try { fading && fading.stop(); } catch (e) { /* */ } fading = null; };
    h.seek = (t, fade = 0) => {
      const old = h.src; h.src = null; try { old && old.stop(); } catch (e) { /* */ }
      hush();
      const now = c.currentTime, g = out.gain;
      g.cancelScheduledValues(now);
      if (fade > 0) { g.setValueAtTime(0, now); g.linearRampToValueAtTime(base, now + fade); }
      else g.setValueAtTime(base, now);
      start(t);
    };
    h.pause = (fade = 0) => {
      const old = h.src; h.src = null;
      if (!old) return;
      if (fade > 0) {
        const now = c.currentTime, g = out.gain;
        g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(0, now + fade);
        hush(); fading = old;
        try { old.stop(now + fade + 0.01); } catch (e) { /* */ }
      } else { try { old.stop(); } catch (e) { /* */ } }
    };
    h.stop = (fade = 0.12) => {
      if (h.ended) return;
      h.ended = true;
      const t = c.currentTime;
      out.gain.setTargetAtTime(0, t, fade / 3);
      const s = h.src; h.src = null;
      setTimeout(() => { try { s && s.stop(); } catch (e) { /* */ } hush(); out.disconnect(); }, fade * 1000 + 80);
      resolveDone(); this.voiceEnd(h);
    };
    start(offset);
    this.voices.add(h);
    this.duck(true);
    return h;
  }
  voiceEnd(h) { if (this.voices.delete(h) && this.voices.size === 0) this.duck(false); }
  stopVoices(fade = 0.1) { for (const h of [...this.voices]) h.stop(fade); }

  duck(on) {
    if (!this.ctx || !this.unlocked) return;
    const t = this.ctx.currentTime;
    const base = this.choice ? 0.7 : 1;
    if (on) this.musicDuck.gain.setTargetAtTime(0.32 * base, t, 0.08);
    else this.musicDuck.gain.setTargetAtTime(base, t + 0.25, 0.55);
  }

  /** 每帧读取人声电平（0..1） */
  voiceLevel() {
    if (!this.analyser || !this.voices.size) { this.level *= 0.85; return this.level; }
    this.analyser.getFloatTimeDomainData(this.anaBuf);
    let s = 0;
    for (let i = 0; i < this.anaBuf.length; i++) s += this.anaBuf[i] * this.anaBuf[i];
    const rms = Math.sqrt(s / this.anaBuf.length);
    const v = Math.min(1, rms * 6);
    this.level += (v - this.level) * 0.35;
    return this.level;
  }

  // ---------------------------------------------------------------- 音乐
  music(id, fade = 2.6) {
    if (!id || id === this.musicId) return;
    if (id === 'stop') { this.stopMusic(fade); return; }
    const meta = this.assets.music(id);
    if (!meta) { if (!this.warned.has('music:' + id)) { this.warned.add('music:' + id); console.info(LOG, '缺音乐（静默）：' + id); } this.stopMusic(fade); return; }
    this.musicId = id;
    this.musicMeta = meta;
    if (!this.ctx || !this.unlocked) return;
    this.crossTo(this.assets.url(meta.src), fade, 0);
  }

  crossTo(url, fade, at) {
    const c = this.ctx, t = c.currentTime;
    const cur = this.mus[this.musIdx];
    this.musIdx = 1 - this.musIdx;
    const nx = this.mus[this.musIdx];
    if (nx.el.getAttribute('src') !== url) nx.el.src = url;
    const seek = () => { try { nx.el.currentTime = at; } catch (e) { /* */ } };
    if (nx.el.readyState >= 1) seek(); else nx.el.addEventListener('loadedmetadata', seek, { once: true });
    const p = nx.el.play(); if (p && p.catch) p.catch(() => {});
    this.ramp(nx, 1, fade, t);
    this.ramp(cur, 0, fade, t);
    clearTimeout(cur.stopTimer);
    cur.stopTimer = setTimeout(() => {
      if (this.mus[this.musIdx] === cur) return;
      cur.el.pause();
      // 让闲下来的那个元素先把当前曲子载好，循环接缝时不用现等
      if (this.musicId && cur.el.getAttribute('src') !== url) { cur.el.src = url; cur.el.load(); }
    }, fade * 1000 + 200);
    clearTimeout(nx.stopTimer);
    this.watchLoop();
  }

  ramp(slot, v, dur, t) {
    if (slot.routed) {
      slot.gain.gain.cancelScheduledValues(t);
      slot.gain.gain.setValueAtTime(slot.gain.gain.value, t);
      slot.gain.gain.linearRampToValueAtTime(v, t + dur);
    } else {
      // 不能接入 WebAudio 时退回 element.volume（iOS 上无效，只能硬切）
      const from = slot.el.volume, t0 = performance.now();
      const step = () => { const k = Math.min(1, (performance.now() - t0) / (dur * 1000)); slot.el.volume = from + (v * this.settings.music - from) * k; if (k < 1) requestAnimationFrame(step); };
      step();
    }
  }

  /** 按 manifest 的 loopStart/loopEnd 区间循环（成品结尾有淡出）；接缝处用另一个元素做短交叉淡化。
   *  没给区间时，在文件结尾前 2.5 秒从头淡入（mp3 本身循环有缝）。 */
  watchLoop() {
    clearInterval(this.loopTimer);
    this.loopTimer = setInterval(() => {
      if (!this.musicId || this.paused) return;
      const s = this.mus[this.musIdx];
      const m = this.musicMeta || {};
      const d = s.el.duration;
      if (!d || !isFinite(d)) return;
      const end = m.loopEnd && m.loopEnd < d ? m.loopEnd : d;
      const xf = m.loopEnd ? (m.loopXfade || 0.6) : 2.4;
      if (end > 6 && s.el.currentTime > end - xf - 0.15) this.crossTo(s.el.getAttribute('src'), xf, m.loopStart || 0);
    }, 100);
  }

  stopMusic(fade = 2.5) {
    this.musicId = null;
    if (!this.ctx || !this.unlocked) return;
    const t = this.ctx.currentTime;
    for (const s of this.mus) { this.ramp(s, 0, fade, t); clearTimeout(s.stopTimer); s.stopTimer = setTimeout(() => s.el.pause(), fade * 1000 + 200); }
    clearInterval(this.loopTimer);
  }

  // ---------------------------------------------------------------- 环境声
  setAmb(id, fade = 2.2) {
    if (id === this.ambId) return;
    if (!this.ctx || !this.unlocked) { this.ambId = id; return; }
    const old = this.amb;
    this.amb = null;
    this.ambId = id;
    if (old) old.stop(fade);
    if (!id || id === 'stop' || id === 'none' || id === 'silence') return;
    const gen = resolveAmb(id);
    if (!gen) { this.warnOnce('amb:' + id, '未知环境声 id（静默）：' + id); return; }
    this.amb = gen(this, fade);
  }
  /** 解锁后补上此前要求的环境声 */
  kick() {
    const id = this.ambId; this.ambId = null; if (id) this.setAmb(id, 1.5);
    const m = this.musicId; this.musicId = null; if (m) this.music(m, 2);
  }

  choiceMode(on) {
    this.choice = on;
    if (!this.ctx || !this.unlocked) return;
    const t = this.ctx.currentTime;
    this.ambChoice.gain.setTargetAtTime(on ? 0.42 : 1, t, 0.4);
    if (!this.voices.size) this.musicDuck.gain.setTargetAtTime(on ? 0.7 : 1, t, 0.5);
  }

  // ---------------------------------------------------------------- 音效
  sfx(id, opts = {}) {
    if (!this.ctx || !this.unlocked) return;
    const r = resolveSfx(id);
    if (!r) { this.warnOnce('sfx:' + id, '未知音效 id（静默）：' + id); return; }
    try { r.fn(this, { ...opts, count: opts.count ?? r.count, t0: this.ctx.currentTime + (opts.delay || 0) }); } catch (e) { console.warn(LOG, '音效出错', id, e); }
  }

  /** 把媒体元素接入某条总线（clip 带声用）；返回路由句柄 */
  routeElement(el, bus = 'sfx') {
    if (!this.init()) return null;
    try {
      const src = this.ctx.createMediaElementSource(el);
      const g = this.ctx.createGain();
      src.connect(g); g.connect(bus === 'music' ? this.musicBus : this.sfxBus);
      return { src, g };
    } catch (e) { return null; }
  }
  setRouteGain(r, v) { if (r && this.ctx) r.g.gain.setValueAtTime(v, this.ctx.currentTime); }

  /** 一次性播放一段音频文件（clip 的分离音轨） */
  playOneShot(url, bus = 'sfx') {
    if (!this.ctx) return null;
    const h = { stop: () => {} };
    fetchRetry(url, 'arrayBuffer').then(b => new Promise((res, rej) => this.ctx.decodeAudioData(b, res, rej))).then(buf => {
      const s = this.ctx.createBufferSource(); const g = this.ctx.createGain();
      s.buffer = buf; s.connect(g); g.connect(bus === 'music' ? this.musicBus : this.sfxBus); s.start();
      h.stop = (f = 0.3) => { g.gain.setTargetAtTime(0, this.ctx.currentTime, f / 3); setTimeout(() => { try { s.stop(); } catch (e) { /* */ } }, f * 1000 + 50); };
    }).catch(() => this.assets.noteFail(url, 'oneshot'));
    return h;
  }

  warnOnce(key, msg) { if (this.warned.has(key)) return; this.warned.add(key); console.warn(LOG, msg); }
}

// ---------------------------------------------------------------- 工具
function makeNoise(c, kind, seconds = 4) {
  const len = Math.floor(c.sampleRate * seconds);
  const buf = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (kind === 'white') d[i] = w * 0.5;
      else if (kind === 'pink') {
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
      } else { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
    }
    // 首尾交叉淡化，循环无咔嗒
    const x = Math.floor(c.sampleRate * 0.05);
    for (let i = 0; i < x; i++) { const k = i / x; d[i] = d[i] * k + d[len - x + i] * (1 - k); }
  }
  return buf;
}

/** 房间脉冲响应：早期反射 + 指数衰减的噪声尾巴，高频衰减更快 */
function makeIR(c, seconds = 1.6, decay = 3) {
  const rate = c.sampleRate, len = Math.floor(rate * seconds);
  const buf = c.createBuffer(2, len, rate);
  const pre = Math.floor(rate * 0.011);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let y = 0;
    for (let i = pre; i < len; i++) {
      const k = (i - pre) / (len - pre);
      const n = (Math.random() * 2 - 1) * Math.pow(1 - k, decay);
      const a = 0.85 - 0.7 * k;           // 越往后越“闷”
      y += a * (n - y);
      d[i] = y;
    }
    for (const [ms, g] of [[7, 0.5], [13, 0.36], [19, 0.3], [27, 0.22], [37, 0.16]]) {
      const i = pre + Math.floor(rate * ms / 1000 * (ch ? 1.07 : 1));
      if (i < len) d[i] += g * (ch ? -1 : 1);
    }
  }
  return buf;
}
