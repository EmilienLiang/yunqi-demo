// 素材加载与释放：纹理按场景引用计数，配音按场预取，视频元素统一管理（同时解码 ≤ 2）。
const T = window.YQThree;
import { withBuild, revalidate } from './data.js?v=202612022117-90e54c';
import { assetFail } from './game/telemetry.js?v=202612022117-90e54c';
const LOG = '[云绮传]';

// 下载重试（贴图、配音在这里；JSON 在 data.js；共用 net.js 的间隔与超时）
import { RETRY_GAPS, RETRY_TIMEOUT, fetchRetry } from './net.js?v=202612022117-90e54c';
export { fetchRetry };

/**
 * 视频、音乐元素：出 error 时把同一地址重设一次再试（每个地址只重试一次）；再失败才算失败。
 * shouldPlay()：重设后要不要接着播（不传则按出错前是否在播）。onFinal：最终失败时调用。
 */
export function watchMedia(el, assets, kind, { shouldPlay = null, onFinal = null } = {}) {
  if (!el || el._yqWatch) return;
  el._yqWatch = true;
  el.addEventListener('playing', () => { el._yqPlaying = true; });
  el.addEventListener('pause', () => { el._yqPlaying = false; });
  el.addEventListener('error', () => {
    const src = el.getAttribute('src');
    if (!src) return;                         // 主动清空地址时的 error 不算
    if (el._yqRetried !== src) {
      el._yqRetried = src;
      const play = shouldPlay ? null : el._yqPlaying;
      setTimeout(() => {
        if (el.getAttribute('src') !== src) return;   // 期间已经换了别的地址
        try { el.src = src; el.load(); } catch (e) { /* */ }
        const want = shouldPlay ? shouldPlay() : play;
        if (want) { try { const p = el.play(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* */ } }
      }, RETRY_GAPS[0]);
      return;
    }
    try { onFinal && onFinal(); } catch (e) { /* */ }
    if (assets) assets.noteFail(src, kind + ' error');
  });
}

export class Assets {
  constructor(manifest, base) {
    this.m = manifest || {};
    this.base = base || 'assets/';
    this.tex = new Map();       // url -> { tex, promise, refs:Set(sceneKey) }
    this.vo = new Map();        // id -> { buf: ArrayBuffer|null, promise, audio: AudioBuffer|null }
    this.failed = new Set();
    this.failedAt = new Map();  // url -> 贴图最终失败的时刻（30 秒内再用到直接当失败，不再重试）
    this.loader = new T.ImageLoader();
    // 发布包的 manifest 带 hashes（release.py 写入：素材相对路径 → 内容摘要）：素材地址带自己的摘要 ?h=，
    // 发新版时只有内容变了的文件换地址，其余继续用缓存；没有摘要的（开发目录、清单外的路径）退回 ?v=构建号
    this.hashes = (this.m.hashes && typeof this.m.hashes === 'object') ? this.m.hashes : null;
  }
  url(src) {
    if (/^(https?:|data:|blob:)/.test(src)) return src;
    if (src.startsWith('/')) return withBuild(src);
    const h = this.hashes && this.hashes[src];
    return h ? this.base + src + '?h=' + h : withBuild(this.base + src);
  }
  plate(id) { return (this.m.plates || {})[id] || null; }
  sprite(id) { return (this.m.sprites || {})[id] || null; }
  hand(id) { return (this.m.hands || {})[id] || null; }
  mirror(id) { return (this.m.mirrors || {})[id] || null; }
  clip(id) { return (this.m.clips || {})[id] || null; }
  music(id) { return (this.m.music || {})[id] || null; }
  voMeta(id) { return (this.m.vo || {})[id] || null; }
  ui(id) { const u = (this.m.ui || {})[id]; return u ? this.url(typeof u === 'string' ? u : u.src) : null; }

  noteFail(url, why) {
    if (this.failed.has(url)) return;
    this.failed.add(url);
    console.info(LOG, '素材加载失败（已跳过）：', url, why || '');
    assetFail(url, why);
  }

  /** 读一张图：失败或 20 秒没回音就重试（间隔 0.6 秒、2 秒），共 3 次 */
  loadImage(url) {
    return new Promise((resolve, reject) => {
      let attempt = 0;
      const go = () => {
        let done = false;
        const fail = why => {
          if (done) return; done = true; clearTimeout(timer);
          if (attempt < RETRY_GAPS.length) setTimeout(go, RETRY_GAPS[attempt++]);
          else reject(why);
        };
        const timer = setTimeout(() => fail('timeout'), RETRY_TIMEOUT);
        this.loader.load(url, img => { if (done) return; done = true; clearTimeout(timer); resolve(img); }, undefined, () => fail('error'));
      };
      go();
    });
  }

  /** 加载纹理（不生成 mipmap；预乘 alpha 上传，边缘不出黑边） */
  texture(src, owner = 'misc') {
    if (!src) return Promise.resolve(null);
    const url = this.url(src);
    let rec = this.tex.get(url);
    if (rec) { rec.refs.add(owner); return rec.promise; }
    // 刚彻底失败过（3 次都没下下来）的贴图：30 秒内再用到直接返回失败，免得每次都多等两三秒
    const failedAt = this.failedAt.get(url);
    if (failedAt != null && performance.now() - failedAt < 30000) return Promise.resolve(null);
    rec = { tex: null, refs: new Set([owner]), promise: null };
    rec.promise = new Promise(resolve => {
      this.loadImage(url).then(img => {
        const t = new T.Texture(img);
        t.colorSpace = T.NoColorSpace;
        t.generateMipmaps = false;
        t.minFilter = T.LinearFilter;
        t.magFilter = T.LinearFilter;
        t.wrapS = t.wrapT = T.ClampToEdgeWrapping;
        t.premultiplyAlpha = true;
        t.needsUpdate = true;
        t.userData.w = img.naturalWidth || img.width;
        t.userData.h = img.naturalHeight || img.height;
        const st = meanColor(img);
        t.userData.lum = st ? st.lum : null;
        t.userData.mean = st ? st.mean : null;
        rec.tex = t;
        resolve(t);
      }, why => { this.noteFail(url, why); this.failedAt.set(url, performance.now()); this.tex.delete(url); resolve(null); });
    });
    this.tex.set(url, rec);
    return rec.promise;
  }
  /** 立即取已加载纹理（没加载好返回 null） */
  peek(src) { const r = src && this.tex.get(this.url(src)); return r ? r.tex : null; }

  /** 释放不再被 keep 集合中任何 owner 引用的纹理 */
  release(keepOwners) {
    let n = 0;
    for (const [url, rec] of this.tex) {
      for (const o of [...rec.refs]) if (!keepOwners.has(o) && o !== 'ui') rec.refs.delete(o);
      if (rec.refs.size === 0) {
        if (rec.tex) rec.tex.dispose();
        this.tex.delete(url); n++;
      }
    }
    for (const [id, v] of this.vo) if (!keepOwners.has(v.owner)) this.vo.delete(id);
    return n;
  }

  /** 配音：先取 ArrayBuffer，解码交给音频引擎（需要 AudioContext） */
  fetchVO(id, owner) {
    const meta = this.voMeta(id);
    if (!meta || !meta.src) return Promise.resolve(null);
    let rec = this.vo.get(id);
    if (rec) { rec.owner = owner || rec.owner; return rec.promise; }
    rec = { buf: null, audio: null, owner, promise: null };
    const url = this.url(meta.src);
    // 配音会整体重录（同名换内容）：开发目录每次向服务器确认；发布包靠地址里的构建号（含文件内容摘要）换地址，直接用缓存。
    // 时长一律以解码后的真实时长为准
    rec.promise = fetchRetry(url, 'arrayBuffer', revalidate())
      .then(b => { rec.buf = b; return rec; })
      .catch(e => { this.noteFail(url, e && e.message); return null; });
    this.vo.set(id, rec);
    return rec.promise;
  }

  /** 收集一场戏要用的素材 */
  collectScene(story, sceneN, selected) { return this.collectBeats(story, story.beatsOfScene(sceneN), selected); }
  /** 收集若干节要用的素材（底图、人物静帧、手、镜、配音；视频与高潮镜头只记名字，不预载） */
  collectBeats(story, bids, selected) {
    const out = { plates: new Set(), images: new Set(), vo: new Set(), videos: new Set(), clips: new Set() };
    for (const bid of bids) {
      const b = story.beat(bid);
      const bgs = typeof b.bg === 'string' ? [b.bg] : [story.resolveBg(b.bg, selected)];
      for (const bg of bgs) { const p = this.plate(bg); if (p && p.src) out.plates.add(p.src); }
      for (const st of b.steps || []) {
        if (st.t === 'clip') out.clips.add(st.clip);
        for (const l of stepLines(st)) {
          if (l.id) out.vo.add(l.id);
          for (const s of [l.stage, ...(l.cues || []).map(c => c.stage)]) {
          if (!s) continue;
          for (const c of s.chars || []) {
            const sp = this.sprite(c.look); if (!sp) continue;
            // 远景且有全身立绘：预载全身静帧（不播视频）
            if ((c.dist || 'mid') === 'far' && sp.full && sp.full.src) { out.images.add(sp.full.src); continue; }
            const ex = sp.exprs || {};
            const src = ex[c.expr || 'neutral'] || ex.neutral || Object.values(ex)[0];
            if (src) out.images.add(src);
            if (sp.video) out.videos.add(c.look);
          }
          if (s.hand && s.hand.sprite) { const h = this.hand(s.hand.sprite); if (h) out.images.add(h.src); }
          if (s.mirror) { const mm = this.mirror(s.mirror); if (mm) out.images.add(mm.src); }
          if (s.bg) { const pp = this.plate(s.bg); if (pp && pp.src) out.plates.add(pp.src); }
          }
        }
      }
    }
    return out;
  }

  /** 预加载一场：纹理 + 配音；返回 Promise（全部完成或失败都 resolve） */
  preloadScene(story, sceneN, selected, onProgress) {
    return this.loadNeed(this.collectScene(story, sceneN, selected), 'scene:' + sceneN, onProgress).promise;
  }
  /**
   * 预加载一节（进场、节与节之间都只等这一节的素材；一场其余的由导演在后台接着下）。
   * 返回 { promise, total, ready }：ready = 调用时已经在缓存里的个数（封面期间先下过、或后台已经下完的）
   */
  preloadBeat(story, sceneN, bid, selected, onProgress) {
    return this.loadNeed(this.collectBeats(story, [bid], selected), 'scene:' + sceneN, onProgress);
  }
  /** 这个素材已经在内存里（贴图已建好、配音已取到） */
  loaded(kind, key) {
    if (kind === 'vo') { const r = this.vo.get(key); return !!(r && r.buf); }
    const r = this.tex.get(this.url(key)); return !!(r && r.tex);
  }
  loadNeed(need, owner, onProgress) {
    const jobs = [];
    let ready = 0;
    for (const s of [...need.plates, ...need.images]) { if (this.loaded('tex', s)) ready++; jobs.push(this.texture(s, owner)); }
    for (const id of need.vo) { if (this.loaded('vo', id)) ready++; jobs.push(this.fetchVO(id, owner)); }
    let done = 0;
    const total = jobs.length;
    if (onProgress) jobs.forEach(j => j.then(() => { done++; onProgress(done / (total || 1)); }));
    return { promise: Promise.all(jobs).then(() => need), total, ready, need };
  }
}

/** 图像平均亮度与平均颜色（0..1，取中间 9:16 区域，缩到 24×32 采样），用于背景的自动曝光与白平衡中和 */
function meanColor(img) {
  try {
    const c = document.createElement('canvas'); c.width = 24; c.height = 32;
    const g = c.getContext('2d', { willReadFrequently: true });
    const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    g.drawImage(img, w * 0.125, 0, w * 0.75, h, 0, 0, 24, 32);
    const d = g.getImageData(0, 0, 24, 32).data;
    let s = 0, n = 0; const m = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 8) continue; s += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255; m[0] += d[i] / 255; m[1] += d[i + 1] / 255; m[2] += d[i + 2] / 255; n++; }
    return n ? { lum: s / n, mean: m.map(v => v / n) } : null;
  } catch (e) { return null; }
}

export function stepLines(st) {
  if (st.t === 'line') return [st];
  if (st.t === 'observe') return (st.items || []).flatMap(i => i.lines || []);
  if (st.t === 'choice') return (st.opts || []).flatMap(o => o.lines || []);
  if (st.t === 'echo') return (st.lines || []).flat();
  return [];
}

/**
 * 视频预算：同一时刻真正在播放（解码）的视频元素不超过 MAX 个。
 * 角色想播放时先 acquire，拿不到就退回静帧 + 着色器微动。
 */
export class VideoBudget {
  constructor(max = 2) { this.max = max; this.holders = new Set(); }
  acquire(h) { if (this.holders.has(h)) return true; if (this.holders.size >= this.max) return false; this.holders.add(h); return true; }
  release(h) { this.holders.delete(h); }
  get used() { return this.holders.size; }
}

/** 创建符合移动端要求的视频元素 */
export function makeVideo(url) {
  const v = document.createElement('video');
  v.muted = true;
  v.defaultMuted = true;
  v.setAttribute('muted', '');
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  v.setAttribute('webkit-playsinline', '');
  v.setAttribute('x5-playsinline', '');   // 微信/QQ 内核
  v.preload = 'auto';
  v.crossOrigin = 'anonymous';
  v.loop = false;
  v.src = url;
  return v;
}

export function destroyVideo(v) {
  if (!v) return;
  try { v.pause(); } catch (e) { /* */ }
  v.removeAttribute('src');
  try { v.load(); } catch (e) { /* */ }
}
