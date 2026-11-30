// 素材加载与释放：纹理按场景引用计数，配音按场预取，视频元素统一管理（同时解码 ≤ 2）。
const T = window.YQThree;
import { withBuild } from './data.js?v=202611301229-dd31d9';
const LOG = '[云绮传]';

export class Assets {
  constructor(manifest, base) {
    this.m = manifest || {};
    this.base = base || 'assets/';
    this.tex = new Map();       // url -> { tex, promise, refs:Set(sceneKey) }
    this.vo = new Map();        // id -> { buf: ArrayBuffer|null, promise, audio: AudioBuffer|null }
    this.failed = new Set();
    this.loader = new T.ImageLoader();
  }
  url(src) { return /^(https?:|data:|blob:)/.test(src) ? src : withBuild(src.startsWith('/') ? src : this.base + src); }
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
  }

  /** 加载纹理（不生成 mipmap；预乘 alpha 上传，边缘不出黑边） */
  texture(src, owner = 'misc') {
    if (!src) return Promise.resolve(null);
    const url = this.url(src);
    let rec = this.tex.get(url);
    if (rec) { rec.refs.add(owner); return rec.promise; }
    rec = { tex: null, refs: new Set([owner]), promise: null };
    rec.promise = new Promise(resolve => {
      this.loader.load(url, img => {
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
      }, undefined, () => { this.noteFail(url); this.tex.delete(url); resolve(null); });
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
    // no-cache：配音文件会整体重录（同名换内容），每次向服务器确认；时长一律以解码后的真实时长为准
    rec.promise = fetch(url, { cache: 'no-cache' }).then(r => (r.ok ? r.arrayBuffer() : Promise.reject(r.status)))
      .then(b => { rec.buf = b; return rec; })
      .catch(e => { this.noteFail(url, e); return null; });
    this.vo.set(id, rec);
    return rec.promise;
  }

  /** 收集一场戏要用的素材 */
  collectScene(story, sceneN, selected) {
    const out = { plates: new Set(), images: new Set(), vo: new Set(), videos: new Set(), clips: new Set() };
    for (const bid of story.beatsOfScene(sceneN)) {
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
    const owner = 'scene:' + sceneN;
    const need = this.collectScene(story, sceneN, selected);
    const jobs = [];
    for (const s of need.plates) jobs.push(this.texture(s, owner));
    for (const s of need.images) jobs.push(this.texture(s, owner));
    for (const id of need.vo) jobs.push(this.fetchVO(id, owner));
    let done = 0;
    const total = jobs.length || 1;
    jobs.forEach(j => j.then(() => { done++; onProgress && onProgress(done / total); }));
    return Promise.all(jobs).then(() => need);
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
