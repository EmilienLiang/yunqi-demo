// 读取 story.json 与 manifest.json，建立索引，并给出素材缺失清单。
// 引擎是“笨”的：演出都写在数据里，这里只做索引和容错。

import { fetchRetry } from './net.js?v=202612012319-b79eba';

const LOG = '[云绮传]';

/** 发布包里 index.html 写入 window.YQ_BUILD：所有数据与素材地址带上 ?v=构建号，部署后不会命中旧缓存 */
export function withBuild(url) {
  const v = typeof window !== 'undefined' && window.YQ_BUILD;
  if (!v || !url || /^(data:|blob:)/.test(url)) return url;
  return url + (url.includes('?') ? '&' : '?') + 'v=' + v;
}

/**
 * 小文件（数据、配音）的缓存方式：开发目录（没有构建号）每次向服务器确认，改了文件马上生效；
 * 发布包里地址带构建号（构建号含全部文件内容的摘要，任何文件变了地址就变），服务器给一年长缓存，
 * 直接用缓存、不再逐个确认（慢网络下每个确认都要一个往返，配音一场几十个）。
 */
export function revalidate() {
  return typeof window !== 'undefined' && window.YQ_BUILD ? {} : { cache: 'no-cache' };
}

/** 发布包的 index.html 里已经提前发出的请求（window.YQ_PRE[相对路径] = Promise<JSON>）：取出来用一次 */
function takePre(url) {
  try { const P = typeof window !== 'undefined' && window.YQ_PRE; const p = P && P[url]; if (p) delete P[url]; return p || null; } catch (e) { return null; }
}

async function fetchJSON(url) {
  const pre = takePre(url);
  if (pre) { try { return await pre; } catch (e) { /* 提前发的那次失败了：下面照常带重试再取 */ } }
  // 断网、超时、5xx 时重试（见 net.js）；404 不重试（loadStory 会接着试下一个候选文件）
  try { return await fetchRetry(withBuild(url), 'json', revalidate()); }
  catch (e) { throw new Error(url + ' ' + (e && e.message)); }
}

/** 存在 data/story.json 就用它，否则用 dev/sample_story.json（?story=sample 强制样例） */
export async function loadStory(params) {
  const list = params.story === 'sample' ? ['dev/sample_story.json']
    : params.story ? [params.story] : ['data/story.json', 'dev/sample_story.json'];
  let lastErr;
  for (const url of list) {
    try { const json = await fetchJSON(url); return { json, url }; } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('story not found');
}

/** 存在 assets/manifest.json 就用它，否则用占位清单（?manifest=placeholder 强制占位） */
export async function loadManifest(params) {
  if (params.manifest === 'none') { console.info(LOG, '?manifest=none：不加载任何素材（测试缺素材容错）'); return { json: {}, url: null, base: 'assets/' }; }
  const list = params.manifest === 'placeholder' ? ['assets/_placeholder/manifest.json']
    : params.manifest ? [params.manifest] : ['assets/manifest.json', 'assets/_placeholder/manifest.json'];
  for (const url of list) {
    try {
      const json = await fetchJSON(url);
      const base = url.slice(0, url.lastIndexOf('/') + 1);  // src 一律相对 manifest 所在目录
      return { json, url, base };
    } catch (e) { /* 试下一个 */ }
  }
  console.warn(LOG, '没有找到 manifest.json，所有素材按缺失处理');
  return { json: {}, url: null, base: 'assets/' };
}

/** 剧情索引 */
export class Story {
  constructor(json) {
    this.raw = json;
    this.meta = json.meta || {};
    this.characters = json.characters || {};
    this.scenes = json.scenes || [];
    this.beats = json.beats || {};
    this.endings = json.endings || [];
    this.endingRule = json.endingRule || { keys: [] };
    this.sceneByN = new Map(this.scenes.map(s => [s.n, s]));
    this.choices = new Map();      // choiceId -> { beatId, opts }
    this.flags = [];               // 全部信物（按剧情顺序）
    this.order = new Map();        // beatId -> 剧情顺序（按 JSON 中的先后；用于“改选清掉其后的选择”）
    Object.keys(this.beats).forEach((bid, i) => this.order.set(bid, i));
    for (const [bid, beat] of Object.entries(this.beats)) {
      for (const st of beat.steps || []) {
        if (st.t === 'choice') {
          const id = st.id || bid;
          this.choices.set(id, { beatId: bid, opts: st.opts || [] });
          for (const o of st.opts || []) if (o.flag && !this.flags.includes(o.flag)) this.flags.push(o.flag);
        }
      }
    }
    // 顶层 flags（{choiceId: [信物0, 信物1]} 或数组）是权威清单
    if (json.flags) {
      const list = Array.isArray(json.flags) ? json.flags : Object.values(json.flags).flat();
      for (const f of list) if (f && !this.flags.includes(f)) this.flags.push(f);
    }
    this.start = this.meta.start || (this.scenes[0] && this.scenes[0].start) || Object.keys(this.beats)[0];
  }
  beat(id) { return this.beats[id] || null; }
  /** 分支 beat 的来源：兼容 {origin:{choice,opt}} 与旧版 {origin:'S05.02', option:0} */
  originOf(id) {
    const b = this.beat(id);
    if (!b || !b.origin) return null;
    if (typeof b.origin === 'object') return { choice: b.origin.choice, opt: b.origin.opt };
    return { choice: b.origin, opt: b.option };
  }
  /** 选择 id 在剧情里的先后 */
  choiceOrder(id) { const c = this.choices.get(id); return c ? this.order.get(c.beatId) ?? 0 : 0; }
  scene(n) { return this.sceneByN.get(n) || null; }
  sceneOfBeat(id) { const b = this.beat(id); return b ? this.scene(b.scene) : null; }
  actTitle(i) { return (this.meta.acts || [])[i] || ''; }
  charName(id) {
    if (id === 'self') return (this.characters.self && this.characters.self.name) || '我';
    return (this.characters[id] && this.characters[id].name) || id;
  }
  /** bg 可以是字符串，也可以是条件机位 {by, opts} */
  resolveBg(bg, selected) {
    if (!bg) return null;
    if (typeof bg === 'string') return bg;
    const i = selected[bg.by];
    return (bg.opts || [])[Number.isInteger(i) ? i : 0] || (bg.opts || [])[0] || null;
  }
  beatsOfScene(n) { return Object.entries(this.beats).filter(([, b]) => b.scene === n).map(([id]) => id); }
  /** 所有 line（含选项/回响/可观察物/结局里的） */
  *allLines() {
    for (const [bid, b] of Object.entries(this.beats)) {
      for (const st of b.steps || []) yield* linesOfStep(st, bid);
    }
    for (const e of this.endings) for (const l of e.lines || []) { yield { line: l, beat: 'END' }; for (const c of l.cues || []) yield { line: { id: l.id + '#cue', stage: c.stage, noVo: true }, beat: 'END' }; }
    for (const e of this.endings) for (const st of e.steps || []) yield* linesOfStep(st, 'END');
  }
}

function* withCues(l, bid) {
  yield { line: l, beat: bid };
  for (const c of l.cues || []) yield { line: { id: l.id + '#cue' + c.sub, stage: c.stage, noVo: true }, beat: bid };
}
function* linesOfStep(st, bid) {
  if (st.t === 'line') { yield* withCues(st, bid); return; }
  else if (st.t === 'observe') for (const it of st.items || []) for (const l of it.lines || []) yield* withCues(l, bid);
  else if (st.t === 'choice') for (const o of st.opts || []) for (const l of o.lines || []) yield* withCues(l, bid);
  else if (st.t === 'echo') for (const arr of st.lines || []) for (const l of arr || []) yield* withCues(l, bid);
}

/** 启动时核对：剧情引用的素材在 manifest 里有没有、引用是否悬空。只告警，不抛错。 */
export function audit(story, manifest) {
  const m = manifest || {};
  const miss = [];
  const dataErr = [];
  const has = (k, id) => m[k] && Object.prototype.hasOwnProperty.call(m[k], id);
  const need = (k, id, where) => { if (id && !has(k, id)) miss.push({ 类型: k, id, 位置: where }); };

  for (const e of story.endings) { if (e.bg) need('plates', e.bg, 'END'); if (e.music && e.music !== 'stop') need('music', e.music, 'END'); }
  for (const [bid, b] of Object.entries(story.beats)) {
    const bgs = typeof b.bg === 'string' ? [b.bg] : (b.bg && b.bg.opts) || [];
    for (const bg of bgs) need('plates', bg, bid);
    if (b.bg && typeof b.bg === 'object' && !story.choices.has(b.bg.by)) dataErr.push(`${bid}: 条件机位 by=${b.bg.by} 不是已知的选择`);
    if (b.enter && b.enter.music && b.enter.music !== 'stop') need('music', b.enter.music, bid);
    if (b.next && b.next !== 'END' && !story.beats[b.next]) dataErr.push(`${bid}: next=${b.next} 不存在`);
    if (!story.scene(b.scene)) dataErr.push(`${bid}: scene=${b.scene} 不在 scenes 里`);
    for (const st of b.steps || []) {
      if (st.t === 'clip') { need('clips', st.clip, bid); if (st.with && !(b.steps || []).some(x => x.t === 'line' && x.id === st.with)) dataErr.push(`${bid}: clip.with=${st.with} 不在本 beat 的句子里`); }
      if (st.t === 'echo' && !story.choices.has(st.of)) dataErr.push(`${bid}: echo.of=${st.of} 不是已知的选择`);
      if (st.t === 'choice') for (const o of st.opts || []) if (o.next && !story.beats[o.next]) dataErr.push(`${bid}: 选项 next=${o.next} 不存在`);
    }
  }
  for (const { line, beat } of story.allLines()) {
    if (!line.id) dataErr.push(`${beat}: 有一句台词没有 id`);
    else if (!line.noVo) need('vo', line.id, beat);
    if (line.kind === 'speech' && line.who && !story.characters[line.who]) dataErr.push(`${line.id}: who=${line.who} 不在 characters 里`);
    const s = line.stage;
    if (!s) continue;
    for (const c of s.chars || []) {
      need('sprites', c.look, line.id);
      if (c.look && has('sprites', c.look) && c.expr) {
        const sp = m.sprites[c.look];
        if (!sp.exprs || !sp.exprs[c.expr]) miss.push({ 类型: 'expr', id: c.look + '/' + c.expr, 位置: line.id });
      }
    }
    if (s.hand && s.hand.sprite) need('hands', s.hand.sprite, line.id);
    if (s.mirror) need('mirrors', s.mirror, line.id);
    if (s.bg) need('plates', s.bg, line.id);
    if (s.music && s.music !== 'stop') need('music', s.music, line.id);
  }
  return { miss, dataErr };
}

export function reportAudit({ miss, dataErr }) {
  const voMiss = miss.filter(x => x.类型 === 'vo');
  const other = miss.filter(x => x.类型 !== 'vo');
  if (other.length) {
    console.groupCollapsed(`${LOG} 素材缺失清单：${other.length} 项（缺图的角色不显示，缺底图用暗色兜底）`);
    console.table(other);
    console.groupEnd();
  }
  if (voMiss.length) {
    console.groupCollapsed(`${LOG} 缺配音：${voMiss.length} 句（按字数估时、静音播放）`);
    console.log(voMiss.map(x => x.id).join('\n'));
    console.groupEnd();
  }
  if (dataErr.length) {
    console.groupCollapsed(`${LOG} 数据问题：${dataErr.length} 处`);
    for (const e of dataErr) console.log(e);
    console.groupEnd();
  }
  if (!other.length && !voMiss.length && !dataErr.length) console.info(LOG, '素材与数据核对通过');
}
