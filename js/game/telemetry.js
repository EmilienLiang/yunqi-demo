// 埋点客户端。
//   本地：最近 500 条留在 localStorage 'yq.telemetry'（window.__game.telemetry() 可读），不联网。
//   上报：index.html 里在 main.js 之前设置 window.YQ_CONFIG = { telemetry: { endpoint: 'https://…', format: 'tls' | 'json' } } 才会联网。
//     发布包由 release.py 按 game/qa/telemetry_config.json 写入；开发目录的 index.html 不配置、不联网。
//     攒批：队列满 10 条、或距上次发送满 5 秒、或页面转入后台时发一批；发不出去的留在队列（localStorage 'yq.tq'，最多 300 条，
//     超了丢最旧的），下次打开页面先补发。断网、5xx、408、429 按退避重试（5 秒、15 秒、1 分钟、2 分钟、5 分钟）；
//     其余 4xx（数据格式不被接受）这一批永远发不出去，直接丢掉，丢掉的条数由下一条 hb / leave 的 dropped 带上。
//     「一批事件 → 一次请求」在 FORMATS 里，换上报方式只需加一种格式。
//   公共字段：t（毫秒时间戳）uid（匿名设备号）sid（这次打开页面）seq（本次从 0 递增）ch（首次带来这个用户的渠道）
//     visit（第几次打开）build（构建号）e（事件名）path（页面路径，主站 /，预览通道 /next/）；调试访问（地址栏有调试参数）另带 dbg: 1；
//     预览通道（deploy_tos.py --prefix 上传、index.html 里有 window.YQ_CHANNEL）另带 chan（如 next），报告默认排除。
//   每条事件都是一层「键 → 字符串/数字/布尔」：键只用字母、数字、下划线；没有值的字段不出现（不发 null）。
//   第一条 pv 由 index.html 里的一小段内联脚本在加载引擎之前发出，它建好 window.YQ_T（uid/sid/seq/队列），这里接着用。
//   任何异常都不影响游戏：全部 try/catch，不 await 网络，不在渲染帧里做重活（存盘、发送都放到定时器里）。
const LOG_KEY = 'yq.telemetry', LOG_MAX = 500;
const Q_KEY = 'yq.tq', Q_MAX = 300;
const BATCH = 10, EVERY = 5000, CHUNK = 50;
const BACKOFF = [5000, 15000, 60000, 120000, 300000];
const HB_EVERY = 60;
const ERR_MAX = 20, ASSET_MAX = 30;
// 与 js/util.js 的 parseParams 一致：地址栏出现这些参数即视为调试访问
export const DEBUG_PARAMS = ['beat', 'auto', 'speed', 'choices', 'presel', 'mute', 'story', 'manifest', 'reset', 'fps', 'title', 'hold', 'duo', 'duok', 'far', 'clipbuf'];

const W = typeof window !== 'undefined' ? window : {};
const PAGE_PATH = (() => { try { return W.location.pathname || null; } catch (e) { return null; } })();
const CHAN = (() => { try { return W.YQ_CHANNEL ? String(W.YQ_CHANNEL).replace(/[^\w-]/g, '').slice(0, 16) || null : null; } catch (e) { return null; } })();
const lsGet = k => { try { return W.localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { W.localStorage.setItem(k, v); return true; } catch (e) { return false; } };
const rid = n => { let s = ''; while (s.length < n) s += 'abcdefghijklmnopqrstuvwxyz0123456789'[(Math.random() * 36) | 0]; return s; };

/** 渠道名：只留字母、数字、下划线、连字符，最长 32 */
export function cleanChannel(v) { const s = String(v || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32); return s || null; }

/** 与内联脚本相同的约定（没有内联脚本时由这里建立，比如本地测试页） */
function makeState() {
  let uid = lsGet('yq.uid');
  if (!uid) { uid = rid(12); lsSet('yq.uid', uid); }
  let q = null; try { q = new URLSearchParams(W.location.search); } catch (e) { /* */ }
  const chNow = q ? cleanChannel(q.get('ch')) : null;
  let ch = cleanChannel(lsGet('yq.ch'));
  if (!ch && chNow) { ch = chNow; lsSet('yq.ch', ch); }
  if (!lsGet('yq.first')) lsSet('yq.first', String(Date.now()));
  const visit = (parseInt(lsGet('yq.visits'), 10) || 0) + 1;
  lsSet('yq.visits', String(visit));
  const dbg = q && DEBUG_PARAMS.some(k => q.has(k)) ? 1 : 0;
  let queue = []; try { queue = JSON.parse(lsGet(Q_KEY) || '[]') || []; } catch (e) { queue = []; }
  return { uid, sid: rid(10), seq: 0, ch, visit, dbg, q: queue, busy: new Set() };
}

const T = W.YQ_T || (W.YQ_T = makeState());
if (!(T.busy instanceof Set)) T.busy = new Set();
if (!Array.isArray(T.q)) T.q = [];

const cfg = () => { try { return (W.YQ_CONFIG && W.YQ_CONFIG.telemetry) || {}; } catch (e) { return {}; } };

// ---------------------------------------------------------------- 上报格式：一批事件 → 一次请求 { url, body, headers }
// 两种格式都只带 Content-Type: text/plain（「简单请求」，跨域不触发预检；不要加任何自定义请求头，加了就会触发预检）。
// json：POST 一个 JSON 数组（本地假收集端用）。
// tls：火山引擎日志服务的网页直写接口（地址里带 TopicId 和 ProjectId，不需要鉴权）。请求体 { Source: 'web', Logs: [ {键: 字符串}, … ] }，
//   每个值都必须是字符串（数字、布尔会被拒，400 InvalidArgumentsTypes），所以逐个 String()；来访 IP 和接收时间由服务端自己加。
//   单次请求上限 5 MiB、最多 10000 条，CHUNK=50 远在其内。
const TEXT = { 'Content-Type': 'text/plain;charset=UTF-8' };
export function stringify(ev) { const o = {}; for (const k in ev) o[k] = String(ev[k]); return o; }
export const FORMATS = {
  json: (batch, c) => ({ url: c.endpoint, body: JSON.stringify(batch), headers: TEXT }),
  tls: (batch, c) => ({ url: c.endpoint, body: JSON.stringify({ Source: 'web', Logs: batch.map(stringify) }), headers: TEXT }),
};
export function encode(batch, c) {
  const f = FORMATS[c.format || 'json'];
  return f ? f(batch, c) : null;
}
/** 请求体字节数（UTF-8） */
export function byteLength(str) { try { return new TextEncoder().encode(str).length; } catch (e) { return unescape(encodeURIComponent(str)).length; } }

/** 拍平成一层：键只留字母数字下划线；嵌套对象展开成「父键_子键」，数组用逗号连起来；null/undefined 不出现 */
export function flat(obj, prefix = '', out = {}) {
  for (const [k0, v] of Object.entries(obj || {})) {
    const k = (prefix ? prefix + '_' : '') + String(k0).replace(/[^A-Za-z0-9_]/g, '_');
    if (v == null) continue;
    if (typeof v === 'string' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'number') { if (Number.isFinite(v)) out[k] = v; }
    else if (Array.isArray(v)) out[k] = v.map(x => (x != null && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(',');
    else if (typeof v === 'object') flat(v, k, out);
    else out[k] = String(v);
  }
  return out;
}

// ---------------------------------------------------------------- 本地记录与队列（存盘放到定时器里）
let log = null;
const getLog = () => { if (!log) { try { log = JSON.parse(lsGet(LOG_KEY) || '[]') || []; } catch (e) { log = []; } } return log; };
let saveTimer = 0;
function saveSoon() { if (!saveTimer) saveTimer = setTimeout(saveNow, 1000); }
function saveNow() {
  clearTimeout(saveTimer); saveTimer = 0;
  try {
    const l = getLog();
    if (l.length > LOG_MAX) l.splice(0, l.length - LOG_MAX);
    lsSet(LOG_KEY, JSON.stringify(l));
    if (T.q.length > Q_MAX) T.q.splice(0, T.q.length - Q_MAX);
    if (cfg().endpoint || T.q.length) lsSet(Q_KEY, JSON.stringify(T.q));
  } catch (e) { /* */ }
}

// ---------------------------------------------------------------- 发送
let lastSend = 0, flushTimer = 0;
function flushSoon() { if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = 0; flush(false); }, 0); }
/** 发一次请求，结果分三种：'ok' 送达；'drop' 服务端明确不收（4xx，除 408/429），这批永远发不出去；'retry' 断网、5xx、408、429，稍后再试 */
export function outcome(status) {
  if (status >= 200 && status < 300) return 'ok';
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return 'drop';
  return 'retry';
}
function send(req) {
  try {
    const n = byteLength(req.body);
    if (typeof fetch === 'function') {
      // keepalive：页面转入后台或关掉后浏览器继续发完（总量上限约 64KB）
      return fetch(req.url, { method: 'POST', body: req.body, headers: req.headers || {}, keepalive: n < 60000, credentials: 'omit', mode: 'cors' })
        .then(r => outcome(r.status), () => 'retry');
    }
    // 没有 fetch 的老浏览器：只有不需要自定义请求头的格式才能用 sendBeacon（它带不了请求头，也拿不到结果，交出去就算送达）
    const h = req.headers || {}, keys = Object.keys(h);
    if (navigator.sendBeacon && keys.every(k => k.toLowerCase() === 'content-type') && /^text\/plain/.test(h[keys[0]] || 'text/plain')) {
      return Promise.resolve(navigator.sendBeacon(req.url, new Blob([req.body], { type: 'text/plain;charset=UTF-8' })) ? 'ok' : 'retry');
    }
  } catch (e) { /* */ }
  return Promise.resolve('retry');
}
/** leaving：页面转入后台/关闭时，不看退避，能发的都发（keepalive 请求在页面关掉后由浏览器继续发完） */
function flush(leaving) {
  try {
    const c = cfg();
    if (!c.endpoint) return;
    const now = Date.now();
    if (!leaving && now < (T.retryAt || 0)) return;
    const pend = T.q.filter(ev => !T.busy.has(ev));
    if (!pend.length) return;
    lastSend = now;
    let bytes = 0;
    for (let i = 0; i < pend.length; i += CHUNK) {
      const chunk = pend.slice(i, i + CHUNK);
      const req = encode(chunk, c);
      if (!req) return;
      bytes += byteLength(req.body);
      if (leaving && bytes > 60000) break;              // keepalive 总量上限约 64KB，剩下的下次打开再补
      chunk.forEach(ev => T.busy.add(ev));
      send(req).then(res => {
        chunk.forEach(ev => T.busy.delete(ev));
        if (res === 'ok' || res === 'drop') {
          for (const ev of chunk) { const k = T.q.indexOf(ev); if (k >= 0) T.q.splice(k, 1); }
          if (res === 'drop') T.dropped = (T.dropped || 0) + chunk.length;      // 下一条 hb / leave 带上
          T.fails = 0; T.retryAt = 0;
          saveSoon();
        } else {
          T.fails = (T.fails || 0) + 1;
          T.retryAt = Date.now() + BACKOFF[Math.min(T.fails, BACKOFF.length) - 1];
        }
      }).catch(() => {});
    }
  } catch (e) { /* */ }
}

// ---------------------------------------------------------------- 记一条
export function track(name, data = {}) {
  try {
    if (name === 'finish') finished = true;
    const ev = flat(Object.assign({ t: Date.now(), uid: T.uid, sid: T.sid, seq: T.seq++, ch: T.ch || null, visit: T.visit || 1, build: W.YQ_BUILD || null, e: name, path: PAGE_PATH, chan: CHAN }, data));
    if (T.dbg) ev.dbg = 1;
    const l = getLog();
    l.push(ev);
    if (l.length > LOG_MAX + 50) l.splice(0, l.length - LOG_MAX);
    if (cfg().endpoint) {
      T.q.push(ev);
      if (T.q.length > Q_MAX) T.q.splice(0, T.q.length - Q_MAX);
      if (T.q.length - T.busy.size >= BATCH) flushSoon();
    }
    saveSoon();
    const g = W.__game;
    if (g && typeof g.onTrack === 'function') { try { g.onTrack(ev); } catch (e) { /* */ } }
    return ev;
  } catch (e) { return null; }
}

/** 显卡串（WebGL 的 UNMASKED_RENDERER_WEBGL，取不到就用 RENDERER）；用游戏已有的 WebGL 上下文，只取一次 */
let gpuCache;
export function gpuString(gl) {
  if (gpuCache !== undefined) return gpuCache;
  gpuCache = null;
  try {
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const v = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      gpuCache = v ? String(v).slice(0, 120) : null;
    }
  } catch (e) { gpuCache = null; }
  return gpuCache;
}

export function readTelemetry() { try { return getLog().slice(); } catch (e) { return []; } }

/**
 * 加载分解（Resource Timing 汇总，startTime 在 [from, to] 毫秒内发出的请求）：
 *   rq 请求数；rd 同一地址被请求两次以上的地址个数（预载没被复用、重复下载时会大于 0）；
 *   rb 传输字节合计（transferSize，含响应头；浏览器不给时不带）；rc 从缓存读的个数（transferSize 为 0 且有内容；不给时不带）。
 * 视频、音乐等媒体元素的请求很多浏览器不记进 Resource Timing，不在其中。
 */
export function rtSummary(from = 0, to = Infinity) {
  try {
    const es = performance.getEntriesByType('resource').filter(e => e.startTime >= from && e.startTime <= to);
    const o = { rq: es.length };
    const seen = new Map();
    for (const e of es) seen.set(e.name, (seen.get(e.name) || 0) + 1);
    o.rd = [...seen.values()].filter(v => v > 1).length;
    if (es.length && es.every(e => typeof e.transferSize === 'number')) {
      o.rb = es.reduce((a, e) => a + e.transferSize, 0);
      if (es.every(e => typeof e.decodedBodySize === 'number')) o.rc = es.filter(e => e.transferSize === 0 && e.decodedBodySize > 0).length;
    }
    return o;
  } catch (e) { return {}; }
}
/** Resource Timing 默认只留 250 条：调大（一局下来贴图、配音几百个） */
export function rtBuffer(n = 2000) { try { performance.setResourceTimingBufferSize(n); } catch (e) { /* */ } }
/** 兼容旧调用：会话号现在按「每次打开页面」算，重玩不换 */
export function newSession() {}
export function telemetryDebug() { return { uid: T.uid, sid: T.sid, seq: T.seq, ch: T.ch, visit: T.visit, dbg: T.dbg, queued: T.q.length, busy: T.busy.size, fails: T.fails || 0, retryAt: T.retryAt || 0, dropped: T.dropped || 0 }; }

// ---------------------------------------------------------------- 有效游玩时间（页面可见、在局内、没有暂停）
const play = { acc: 0, since: 0, on: false, inGame: false, paused: false };
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const visible = () => { try { return document.visibilityState !== 'hidden'; } catch (e) { return true; } };
function syncPlay() {
  const t = now();
  if (play.on) play.acc += t - play.since;
  play.since = t;
  play.on = play.inGame && !play.paused && visible();
}
export function playSec() { try { syncPlay(); return Math.round(play.acc / 1000); } catch (e) { return null; } }
export function setPaused(p) { try { play.paused = !!p; syncPlay(); } catch (e) { /* */ } }
export function setInGame(v) { try { play.inGame = !!v; syncPlay(); } catch (e) { /* */ } }

// ---------------------------------------------------------------- 与游戏的连接
let G = { status: () => ({}), auto: () => null, sound: () => ({}) };
let PCT = {};
let finished = false;   // 已到结局：之后的 hb / leave 进度记 100（进入下一个 beat 时清掉，例如重玩）
export function bindGame(g) { G = Object.assign(G, g || {}); }
export function setProgress(table) { PCT = table || {}; }
export function pctOf(beat) { const v = PCT[beat]; return v == null ? null : v; }
function status() {
  let s = {};
  try { s = G.status() || {}; } catch (e) { /* */ }
  const o = { beat: s.beat || null, line: s.line || null, phase: s.phase || null, pct: finished ? 100 : pctOf(s.beat), playSec: playSec() };
  // 被服务端拒收而丢掉的条数（自上次报过以后），为 0 不带
  if (T.dropped) { o.dropped = T.dropped; T.dropped = 0; }
  return o;
}

// 每个 beat 的小结：停留的有效秒数、显示过几屏字幕、其中几屏被点按跳过、手势提示到完成的毫秒数
let cur = null;
export function beatEnter(id, scene) {
  try {
    finished = false;
    syncPlay();
    const ps = play.acc / 1000;
    let auto = null, snd = {};
    try { auto = G.auto(); } catch (e) { /* */ }
    try { snd = G.sound() || {}; } catch (e) { /* */ }
    const ev = { beat: id, scene, pct: pctOf(id), playSec: Math.round(ps), auto, muted: !!snd.muted };
    // 上一个 beat 的小结（平铺）：停留的有效秒数、显示过几屏字幕、其中几屏被点按跳过、手势提示到完成的毫秒数
    if (cur) {
      ev.prevBeat = cur.beat;
      ev.prevSec = Math.round((ps - cur.p0) * 10) / 10;
      ev.prevScreens = cur.screens;
      ev.prevSkips = cur.skips;
      if (cur.advMs != null) ev.prevAdvMs = cur.advMs;
    }
    if (snd.zero && snd.zero.length) ev.vol0 = snd.zero.join(',');     // 音量拖到 0 的几路
    cur = { beat: id, p0: ps, screens: 0, skips: 0, advMs: null, advT: 0 };
    track('beat', ev);
  } catch (e) { /* */ }
}
/** 导演的阶段事件（director.phaseSig） */
export function onPhase(ev) {
  try {
    if (!cur || !ev) return;
    // 一屏：配音字幕的屏起点，或一屏无声旁白（点按旁白翻屏不算 skip）
    if ((ev.phase === 'sub' && ev.scrStart !== false) || ev.phase === 'note') cur.screens++;
    else if (ev.phase === 'advance') cur.advT = now();
    else if (ev.phase === 'advanced' && cur.advT) { cur.advMs = Math.round(now() - cur.advT); cur.advT = 0; }
  } catch (e) { /* */ }
}
export function note(kind) { try { if (cur && kind === 'skip') cur.skips++; } catch (e) { /* */ } }

// ---------------------------------------------------------------- 错误、素材失败、WebGL 上下文
const errSeen = new Set(); let errN = 0;
function reportError(msg, src, stack) {
  try {
    const key = String(msg).slice(0, 200) + '|' + src;
    if (errSeen.has(key) || errN >= ERR_MAX) return;
    errSeen.add(key); errN++;
    track('error', { msg: String(msg).slice(0, 300), src, stack: stack ? String(stack).slice(0, 500) : null, beat: (G.status() || {}).beat || null });
  } catch (e) { /* */ }
}
let assetN = 0; const assetSeen = new Set();
/** 素材重试后仍失败（assets.noteFail 调用） */
export function assetFail(url, why) {
  try {
    const path = relPath(url);
    if (assetSeen.has(path) || assetN >= ASSET_MAX) return;
    assetSeen.add(path); assetN++;
    // 素材路径用 file（不用 path：path 是公共字段「页面路径」，事件自己的字段会盖掉公共字段）
    track('assetfail', { file: path, kind: kindOf(path), why: why == null ? null : String(why).slice(0, 120) });
  } catch (e) { /* */ }
}
function relPath(url) {
  let s = String(url || '');
  try { const u = new URL(s, W.location.href); s = u.origin === W.location.origin ? u.pathname : u.origin + u.pathname; } catch (e) { s = s.split('?')[0]; }
  const i = s.indexOf('/assets/');
  return i >= 0 ? s.slice(i + 8) : s.replace(/^\//, '');
}
function kindOf(p) {
  if (/^vo\//.test(p)) return 'vo';
  if (/^music\//.test(p)) return 'music';
  if (/\.(mp4|webm|mov)$/i.test(p)) return 'video';
  if (/\.(mp3|m4a|ogg|wav)$/i.test(p)) return 'audio';
  if (/\.(webp|png|jpe?g|avif)$/i.test(p)) return 'image';
  if (/\.json$/i.test(p)) return 'json';
  return 'other';
}

// ---------------------------------------------------------------- 启动：定时器、可见性、错误监听
let started = false, lastLeave = null, nextHb = HB_EVERY;
export function initTelemetry({ canvas } = {}) {
  if (started) return;
  started = true;
  try {
    // 内联脚本发出的 pv 也记进本地记录
    if (T.pv && !T.pvLogged) { T.pvLogged = true; getLog().push(T.pv); saveSoon(); }
    W.addEventListener('error', e => { if (e && e.message) reportError(e.message, `${(e.filename || '').split('?')[0].split('/').pop()}:${e.lineno || 0}:${e.colno || 0}`, e.error && e.error.stack); });
    W.addEventListener('unhandledrejection', e => { const r = e && e.reason; reportError('unhandledrejection: ' + ((r && r.message) || String(r)), '', r && r.stack); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') leave('hidden'); else back(); });
    W.addEventListener('pagehide', () => leave('pagehide'));
    if (canvas) {
      let lost = false, restored = false;
      canvas.addEventListener('webglcontextlost', () => { if (!lost) { lost = true; track('glost', { lost: 1 }); } });
      canvas.addEventListener('webglcontextrestored', () => { if (!restored) { restored = true; track('glost', { restored: 1 }); } });
    }
    setInterval(tick, 1000);
    setTimeout(() => flush(false), 0);       // 上次没发完的先补发
  } catch (e) { /* */ }
}
function tick() {
  try {
    syncPlay();
    if (play.acc / 1000 >= nextHb) {
      while (play.acc / 1000 >= nextHb) nextHb += HB_EVERY;
      track('hb', status());
    }
    if (T.q.length > T.busy.size && Date.now() - lastSend >= EVERY) flush(false);
  } catch (e) { /* */ }
}
function leave(reason) {
  try {
    if (!lastLeave) {
      lastLeave = { at: Date.now() };
      track('leave', Object.assign(status(), { reason }));
    }
    syncPlay();
    saveNow();
    flush(true);
  } catch (e) { /* */ }
}
function back() {
  try {
    if (!lastLeave) return;
    const away = Math.round((Date.now() - lastLeave.at) / 1000);
    lastLeave = null;
    syncPlay();
    track('back', { awaySec: away, beat: ((G.status && G.status()) || {}).beat || null });
  } catch (e) { /* */ }
}
