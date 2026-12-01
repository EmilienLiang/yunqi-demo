// 存档：本局进度（run）与跨局记录（meta）。都存在 localStorage，读写失败时退回内存。
// 预览通道（deploy_tos.py --prefix 上传，index.html 里有 window.YQ_CHANNEL）用自己的一份存档：和主站同一个域名、localStorage 共用，
// 不分开的话在预览通道玩会改掉主站的进度。设备号、埋点队列仍共用（事件里有 path / chan 区分）。
const NS = (() => { try { const c = typeof window !== 'undefined' && window.YQ_CHANNEL; return c ? 'yq.' + String(c).replace(/[^\w-]/g, '').slice(0, 16) + '.' : 'yq.'; } catch (e) { return 'yq.'; } })();
const RUN_KEY = NS + 'run.v1';
const META_KEY = NS + 'meta.v1';

function load(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; } }
function save(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch (e) { return false; } }

export function freshRun(start) {
  return {
    beat: start, selected: {}, tokens: [], seen: {}, scenes: [], finished: false,
    started: Date.now(), backlog: [],
  };
}

export class GameState {
  constructor(story) {
    this.story = story;
    this.run = this.sanitizeRun(load(RUN_KEY));
    this.meta = Object.assign({
      endings: [], tokensSeen: [], scenesReached: [], snapshots: {}, plays: 0,
      settings: { auto: true, music: 0.75, voice: 1, sfx: 0.85 },
    }, load(META_KEY) || {});
    this.meta.settings = Object.assign({ auto: true, music: 0.75, voice: 1, sfx: 0.85 }, this.meta.settings || {});
    this.migrateMeta();
    this.canSave = true;
  }

  /** 剧情数据里改了名的信物：story.flagAliases（旧名 → 新名）。换成新名并去重；不认识的名字原样留着（显示与计数只认现行信物名） */
  renameFlags(list) {
    const al = (this.story.raw && this.story.raw.flagAliases) || {};
    const out = [];
    for (const t of Array.isArray(list) ? list : []) {
      const n = al[t] || t;
      if (!out.includes(n)) out.push(n);
    }
    return out;
  }

  /** 老存档兼容（跨局记录）：已见信物、各场快照里的信物换成新名 */
  migrateMeta() {
    const m = this.meta;
    m.tokensSeen = this.renameFlags(m.tokensSeen);
    if (m.snapshots && typeof m.snapshots === 'object') {
      for (const k of Object.keys(m.snapshots)) {
        const sn = m.snapshots[k];
        if (sn && Array.isArray(sn.tokens)) sn.tokens = this.renameFlags(sn.tokens).filter(t => this.story.flags.includes(t));
      }
    }
  }

  sanitizeRun(r) {
    if (!r || typeof r !== 'object' || !this.story.beat(r.beat)) return null;
    const out = freshRun(r.beat);
    for (const [id, i] of Object.entries(r.selected || {})) {
      const c = this.story.choices.get(id);
      if (c && Number.isInteger(i) && c.opts[i]) out.selected[id] = i;
    }
    // 老存档兼容：剧情数据里改了名的信物按 story.flagAliases 换成新名；仍不认识的名字丢掉；再按已做的选择补上当前数据里的信物名（不报错、不卡住）
    out.tokens = this.renameFlags(r.tokens).filter(t => this.story.flags.includes(t));
    for (const [id, i] of Object.entries(out.selected)) {
      const c = this.story.choices.get(id), f = c && c.opts[i] && c.opts[i].flag;
      if (f && !out.tokens.includes(f)) out.tokens.push(f);
    }
    out.seen = r.seen && typeof r.seen === 'object' ? r.seen : {};
    out.scenes = Array.isArray(r.scenes) ? r.scenes : [];
    out.finished = !!r.finished;
    out.backlog = Array.isArray(r.backlog) ? r.backlog.slice(-120) : [];
    out.beat = this.resolveEntry(out.beat, out.selected);
    return out;
  }

  /** 分支 beat 与已选项不一致（读档/跳章）时，送回来源选择所在的 beat */
  resolveEntry(id, selected) {
    const o = this.story.originOf(id);
    if (o && selected[o.choice] !== o.opt) {
      const c = this.story.choices.get(o.choice);
      if (c) return c.beatId;
    }
    return id;
  }

  get hasSave() { return !!(this.run && !this.run.finished && this.run.beat); }

  newRun() {
    this.run = freshRun(this.story.start);
    this.meta.plays = (this.meta.plays || 0) + 1;
    this.persist();
    return this.run;
  }

  /** 从某场重进：恢复首次到达该场时的选择状态 */
  enterScene(n) {
    const sc = this.story.scene(n);
    if (!sc) return null;
    const snap = this.meta.snapshots[n] || { selected: {}, tokens: [] };
    this.run = freshRun(sc.start);
    this.run.selected = { ...snap.selected };
    this.run.tokens = [...snap.tokens];
    this.run.scenes = Object.keys(this.meta.snapshots).map(Number).filter(k => k < n);
    this.persist();
    return this.run;
  }

  /** 每个 beat 开始时调用 */
  reachBeat(id) {
    const r = this.run;
    r.beat = id;
    r.finished = false;
    const b = this.story.beat(id);
    let newScene = false;
    if (b && !r.scenes.includes(b.scene)) {
      r.scenes.push(b.scene);
      newScene = true;
    }
    if (b && !this.meta.scenesReached.includes(b.scene)) this.meta.scenesReached.push(b.scene);
    if (b && !this.meta.snapshots[b.scene]) this.meta.snapshots[b.scene] = { selected: { ...r.selected }, tokens: [...r.tokens] };
    this.persist();
    return newScene;
  }

  choose(choiceId, i) {
    const r = this.run;
    const c = this.story.choices.get(choiceId);
    if (!c || !c.opts[i]) return null;
    const prev = r.selected[choiceId];
    if (prev != null && prev !== i) {
      // 改选：去掉旧信物，并清掉剧情上在它之后的所有选择（旧版语义）
      const old = c.opts[prev].flag;
      r.tokens = r.tokens.filter(t => t !== old);
      const here = this.story.choiceOrder(choiceId);
      for (const k of Object.keys(r.selected)) {
        if (k !== choiceId && this.story.choiceOrder(k) > here) {
          const kc = this.story.choices.get(k);
          const f = kc && kc.opts[r.selected[k]] && kc.opts[r.selected[k]].flag;
          if (f) r.tokens = r.tokens.filter(t => t !== f);
          delete r.selected[k];
        }
      }
      const bo = this.story.order.get(c.beatId) ?? 0;
      for (const k of Object.keys(r.seen)) if ((this.story.order.get(k) ?? 0) > bo) delete r.seen[k];
    }
    r.selected[choiceId] = i;
    const flag = c.opts[i].flag;
    if (flag && !r.tokens.includes(flag)) r.tokens.push(flag);
    if (flag && !this.meta.tokensSeen.includes(flag)) this.meta.tokensSeen.push(flag);
    this.persist();
    return c.opts[i];
  }

  observe(beatId, i) {
    const r = this.run;
    r.seen[beatId] = [...new Set([...(r.seen[beatId] || []), i])];
    this.persist();
  }

  finish(endingIndex) {
    this.run.finished = true;
    if (endingIndex != null && !this.meta.endings.includes(endingIndex)) this.meta.endings.push(endingIndex);
    this.persist();
  }

  log(entry) {
    const b = this.run.backlog;
    b.push(entry);
    if (b.length > 160) b.splice(0, b.length - 160);
  }

  setSetting(k, v) { this.meta.settings[k] = v; this.persist(); }

  persist() {
    const ok1 = save(RUN_KEY, this.run);
    const ok2 = save(META_KEY, this.meta);
    this.canSave = ok1 && ok2;
  }

  static wipe() { try { localStorage.removeItem(RUN_KEY); localStorage.removeItem(META_KEY); localStorage.removeItem('yq.telemetry'); } catch (e) { /* */ } }
}
