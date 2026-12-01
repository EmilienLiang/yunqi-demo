// 通用小工具：数学、缓动、补间、可取消的等待（Flow）、字幕拆分与估时。

/** 等素材时「入戏中」提示出现前的宽限（毫秒）：短于它的等待不闪提示；节与节之间等待超过它才记一条埋点 wait */
export const LOAD_HINT_MS = 400;
export const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
/**
 * 高潮镜头缓冲策略开关：解锁后摘掉地址停止缓冲（park / resumePreload）、每场最先播的镜头优先缓冲（prime）、开播前等缓冲（clipReady）。
 * 这几项只能在 iPhone 真机上确认，放在开关后面：
 *   地址参数 ?clipbuf=1 / ?clipbuf=0 优先（对照用，算调试访问）；
 *   其次发布包里的 YQ_CONFIG.clipBuffer（release.py --clip-buffer 写入 true）；
 *   预览通道（deploy_tos.py --prefix 上传，页面里有 YQ_CHANNEL）默认开；其余默认关——关着时镜头的下载与播放和 202612011716 线上版本一致。
 */
export function clipBufferOn() {
  try {
    const q = new URLSearchParams(location.search).get('clipbuf');
    if (q === '1' || q === '0') return q === '1';
    const c = window.YQ_CONFIG && window.YQ_CONFIG.clipBuffer;
    if (typeof c === 'boolean') return c;
    return !!window.YQ_CHANNEL;
  } catch (e) { return false; }
}
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));

export const ease = {
  linear: t => t,
  inSine: t => 1 - Math.cos((t * Math.PI) / 2),
  outSine: t => Math.sin((t * Math.PI) / 2),
  inOutSine: t => -(Math.cos(Math.PI * t) - 1) / 2,
  inCubic: t => t * t * t,
  outCubic: t => 1 - Math.pow(1 - t, 3),
  inOutCubic: t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outQuart: t => 1 - Math.pow(1 - t, 4),
  inOutQuart: t => (t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2),
  outExpo: t => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  inOutExpo: t => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2),
  outBack: t => { const c1 = 1.4, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
};

export function hexToRGB(hex, fallback = [1, 0.75, 0.45]) {
  if (typeof hex !== 'string') return fallback;
  let h = hex.trim().replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16);
  if (Number.isNaN(n) || h.length !== 6) return fallback;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// 平滑的一维值噪声，用于手持感、烛火闪烁
function hash1(n) { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }
export function noise1(x) {
  const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
  return lerp(hash1(i), hash1(i + 1), u);
}
export function fbm1(x, oct = 3) {
  let a = 0.5, s = 0, n = 0;
  for (let i = 0; i < oct; i++) { s += a * noise1(x); n += a; x *= 2.03; a *= 0.5; }
  return s / n;
}

export class Aborted extends Error { constructor() { super('aborted'); this.name = 'Aborted'; } }
export const isAbort = e => e && e.name === 'Aborted';

/**
 * Flow：导演用的“游戏时钟”等待。所有等待都按游戏时间（受 speed 与暂停影响）计时，
 * abort() 会让所有挂起的等待抛出 Aborted，用于跳转/回标题时干净地打断演出协程。
 */
export class Flow {
  constructor() { this.waits = new Set(); this.gen = 0; this.paused = false; }
  update(dt) {
    if (this.paused) return;
    for (const w of [...this.waits]) {
      if (w.t !== Infinity) { w.t -= dt; if (w.t <= 0) { this.waits.delete(w); w.resolve(); } }
    }
  }
  wait(sec) {
    const gen = this.gen;
    return new Promise((resolve, reject) => {
      if (sec <= 0) { resolve(); return; }
      const w = { t: sec, resolve, reject, gen };
      this.waits.add(w);
    });
  }
  /** 把外部 Promise 包起来：abort 时立刻抛出 */
  race(p) {
    const gen = this.gen;
    return new Promise((resolve, reject) => {
      const w = { t: Infinity, resolve: () => {}, reject, gen };
      this.waits.add(w);
      Promise.resolve(p).then(v => { if (this.waits.delete(w)) resolve(v); }, e => { if (this.waits.delete(w)) reject(e); });
    });
  }
  /** 等待时长，或被 signal（可多次触发的事件源）提前唤醒 */
  waitOr(sec, signal) {
    return this.race(new Promise(res => {
      let done = false;
      const fin = v => { if (!done) { done = true; off && off(); res(v); } };
      const off = signal ? signal.once(() => fin('signal')) : null;
      this.wait(sec).then(() => fin('time'), () => {});
    }));
  }
  check(gen) { if (gen !== this.gen) throw new Aborted(); }
  abort() {
    this.gen++;
    for (const w of [...this.waits]) { this.waits.delete(w); w.reject(new Aborted()); }
  }
}

/** 极简信号：once(cb) 返回取消函数；emit() 触发所有监听 */
export class Signal {
  constructor() { this.fns = new Set(); }
  once(fn) { const w = v => { this.fns.delete(w); fn(v); }; this.fns.add(w); return () => this.fns.delete(w); }
  on(fn) { this.fns.add(fn); return () => this.fns.delete(fn); }
  emit(v) { for (const f of [...this.fns]) f(v); }
}

/** 补间系统：按游戏时间推进，返回 Promise。 */
export class Tweens {
  constructor() { this.list = []; }
  to(target, props, dur, easeFn = ease.inOutSine, opts = {}) {
    if (opts.kill !== false) this.kill(target, Object.keys(props));
    return new Promise(resolve => {
      const from = {};
      for (const k in props) from[k] = target[k];
      const tw = { target, props, from, dur: Math.max(1e-4, dur), t: 0, ease: easeFn, resolve, onUpdate: opts.onUpdate, delay: opts.delay || 0 };
      if (dur <= 0 && !tw.delay) { for (const k in props) target[k] = props[k]; resolve(); return; }
      this.list.push(tw);
    });
  }
  kill(target, keys) {
    this.list = this.list.filter(tw => {
      if (tw.target !== target) return true;
      if (!keys) { tw.resolve(); return false; }
      for (const k of keys) delete tw.props[k];
      if (Object.keys(tw.props).length === 0) { tw.resolve(); return false; }
      return true;
    });
  }
  update(dt) {
    if (!this.list.length) return;
    const done = [];
    for (const tw of this.list) {
      if (tw.delay > 0) { tw.delay -= dt; if (tw.delay > 0) continue; }
      tw.t += dt;
      const k = clamp(tw.t / tw.dur), e = tw.ease(k);
      for (const p in tw.props) tw.target[p] = tw.from[p] + (tw.props[p] - tw.from[p]) * e;
      tw.onUpdate && tw.onUpdate(e);
      if (k >= 1) done.push(tw);
    }
    if (done.length) {
      this.list = this.list.filter(t => !done.includes(t));
      for (const tw of done) tw.resolve();
    }
  }
}

// ---------------------------------------------------------------- 字幕
const SENT_END = /[。？！?!…]/;
const CLOSERS = '”’」』）)》';

/** 按句号/问号/感叹号拆句，再合并成 ≤max 字的小段；超长单句在逗号处再拆。 */
export function splitSubs(text, max = 36) {
  if (!text) return [''];
  const sents = [];
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    cur += ch;
    if (SENT_END.test(ch)) {
      while (i + 1 < text.length && (SENT_END.test(text[i + 1]) || CLOSERS.includes(text[i + 1]))) cur += text[++i];
      sents.push(cur); cur = '';
    }
  }
  if (cur) sents.push(cur);
  const pieces = [];
  for (const s of sents) {
    if (s.length <= max) { pieces.push(s); continue; }
    // 逗号处切开，尽量均衡
    // 不用后行断言（iOS 16.4 以下不支持）
    const parts = [];
    let buf = '';
    for (const ch of s) { buf += ch; if ('，、；：,;:'.includes(ch)) { parts.push(buf); buf = ''; } }
    if (buf) parts.push(buf);
    let acc = '';
    for (const p of parts) {
      if ((acc + p).length > max && acc) { pieces.push(acc); acc = p; } else acc += p;
    }
    if (acc) pieces.push(acc);
  }
  // 仍超长的硬切
  const hard = [];
  for (const p of pieces) {
    if (p.length <= max) hard.push(p);
    else for (let i = 0; i < p.length; i += max) hard.push(p.slice(i, i + max));
  }
  // 合并过短的相邻段
  const out = [];
  for (const p of hard) {
    if (out.length && (out[out.length - 1] + p).length <= max && out[out.length - 1].length < 12) out[out.length - 1] += p;
    else out.push(p);
  }
  return out.length ? out : [text];
}

/** 缺配音时按字数估时（秒）。中文朗读约 4.2–4.6 字/秒，标点处停顿。 */
export function estimateDuration(text, kind = 'narr') {
  const t = String(text || '');
  const chars = (t.match(/[㐀-鿿]/g) || []).length + (t.replace(/[㐀-鿿\s]/g, '').length * 0.4);
  const big = (t.match(/[。？！?!…]/g) || []).length;
  const small = (t.match(/[，、；：,;:]/g) || []).length;
  const rate = kind === 'thought' ? 3.9 : kind === 'narr' ? 4.3 : 4.6;
  return Math.max(1.6, 0.45 + chars / rate + big * 0.3 + small * 0.14);
}

export function haptic(pattern) {
  // 还没有过用户手势时浏览器会拦下并在控制台打警告（自动测试里常见），这时不调
  try { const ua = navigator.userActivation; if (navigator.vibrate && (!ua || ua.hasBeenActive)) navigator.vibrate(pattern); } catch (e) { /* 不支持就算了 */ }
}

export function parseParams() {
  const q = new URLSearchParams(location.search);
  const num = (k, d) => (q.has(k) && !Number.isNaN(parseFloat(q.get(k))) ? parseFloat(q.get(k)) : d);
  return {
    beat: q.get('beat') || null,
    auto: q.get('auto') === '1',
    speed: clamp(num('speed', 1), 0.1, 32),
    choices: (q.get('choices') || '').replace(/[^0-9]/g, ''),
    presel: (q.get('presel') || '').replace(/[^0-9]/g, ''),   // 视为“已经做过”的选择（按剧情顺序），配合 ?beat 直达分支/回响
    mute: q.get('mute') === '1',
    story: q.get('story') || null,
    manifest: q.get('manifest') || null,
    reset: q.get('reset') === '1',
    fps: q.get('fps') === '1',
    title: q.get('title'),          // title=0 跳过标题页
    hold: q.get('hold') === '1',    // 自动模式下停在动作/选择处，便于截图
    duo: q.get('duo') === 'eye' ? 'eye' : 'bottom',          // 两人同框的缩小方式：bottom（以底边为锚，默认）| eye（以视平线为准，对比用）
    duoK: Math.min(0.9, Math.max(0.8, parseFloat(q.get('duok')) || 0.9)),   // bottom 方式的缩放系数（0.8–0.9）
    far: q.get('far') === 'ground' ? 'ground' : 'head',     // 远景全身立绘：head（头部大小与原远景一致，默认）| ground（脚踩地面线定尺寸，对比用）
  };
}

export const $ = (sel, root = document) => root.querySelector(sel);
export function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
export const sleep = ms => new Promise(r => setTimeout(r, ms));
const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
export function cnNum(n) {
  if (n <= 10) return CN[n];
  if (n < 20) return '十' + (n % 10 ? CN[n % 10] : '');
  return CN[Math.floor(n / 10)] + '十' + (n % 10 ? CN[n % 10] : '');
}
