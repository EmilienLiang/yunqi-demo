// 导演：按 story.json 逐 beat、逐 step 执行演出。
//
// 状态机（phase）：
//   title → enter（转场：题卡/睁眼/眨眼/切）→ line ⇄ observe → choice → chosen → line… → advance（动作手势）→ 下一 beat
//                 ↘ eyesclosed（闭眼黑场，等 eyes:"open"）        ↘ clip（高潮镜头）        ↘ ending → endcard → endfoot
// 所有等待都走 Flow（游戏时钟，受 speed 与暂停影响，可被 abort 打断），跳转/回标题时整条协程干净退出。
//
// 数据扩展（见 story.json meta.notes）：
//   line.cues[{sub,stage}]  在第 sub 个字幕小段出现时应用 stage
//   advance.at{step,sub?}   推进手势出现在 beat 中间；出手后继续播完并自动进入 next
//   stage.eyes              close / open / blink；首个 beat 以闭眼黑场开始直到第一个 eyes:"open"
//   clip.with               高潮镜头压在某句配音下播；视频结束后该句（及期间的 cues）的 stage 才生效
//   endings[i].bg/music/amb、line.echoOf、endingRule.fallback、line.q（回看还原引号）
import { Signal, ease, splitSubs, estimateDuration, haptic, isAbort } from '../util.js?v=202611302152-dc742a';
import { track, beatEnter, note, playSec, pctOf, setInGame } from './telemetry.js?v=202611302152-dc742a';

const LOG = '[云绮传]';
const countW = s => Math.max(1, (s.match(/[㐀-鿿]/g) || []).length + (s.replace(/[㐀-鿿\s]/g, '').length * 0.4));
const hasEyesOpen = beat => {
  const chk = l => (l.stage && l.stage.eyes === 'open') || (l.cues || []).some(c => c.stage && c.stage.eyes === 'open');
  return (beat.steps || []).some(s => s.t === 'line' && chk(s));
};

export class Director {
  constructor(o) {
    Object.assign(this, o);   // story, state, stage, audio, ui, input, assets, params, flow, tweens
    this.phase = 'idle';
    this.beatId = null;
    this.stepIndex = -1;
    this.sceneN = null;
    this.plateId = null;
    this.tapSig = new Signal();
    this.obsSig = new Signal();
    this.phaseSig = new Signal();
    this.auto = this.state.meta.settings.auto !== false;
    this.preset = (this.params.choices || '').split('').map(Number);
    this.presetIdx = 0;
    this.obsQueue = [];
    this.ticks = new Set();
    this.events = [];
    this.warned = new Set();
    this.running = null;
    this.focusMode = 'char';
    this.charsPerSec = (this.story.meta && this.story.meta.charsPerSec) || null;
    this.input.on('tap', () => { if (!this.paused) this.tapSig.emit(); });
  }

  setPhase(p, extra) {
    this.phase = p;
    const ev = { t: Math.round(performance.now()), phase: p, beat: this.beatId, step: this.stepIndex, ...(extra || {}) };
    this.events.push(ev);
    if (this.events.length > 400) this.events.shift();
    // 自动化测试用的累计统计（不受事件日志长度限制）
    const S = this.stats || (this.stats = { beats: new Set(), lines: new Set(), phases: {} });
    if (ev.beat) S.beats.add(ev.beat);
    if (p === 'line' && ev.id) S.lines.add(ev.id);
    S.phases[p] = (S.phases[p] || 0) + 1;
    this.phaseSig.emit(ev);
  }

  update(dt) { for (const f of [...this.ticks]) f(dt); }
  wait(s) { return this.flow.wait(s); }
  race(p) { return this.flow.race(p); }

  // ================================================================ 运行
  /** 从某个 beat 开始（会打断当前演出） */
  start(beatId, opts = {}) {
    this.flow.abort();
    this.cleanupTransient();
    const id = this.state.resolveEntry ? this.state.resolveEntry(beatId, this.state.run.selected) : beatId;
    const run = this.running = (async () => {
      try { await this.runFrom(id, opts); }
      catch (e) { if (!isAbort(e)) console.error(LOG, '演出出错', e); }
    })();
    return run;
  }

  cleanupTransient() {
    this.audio.stopVoices(0.15);
    this.ui.clearSubs();
    this.ui.echo(null);
    this.ui.clearGlints();
    if (this.promptCtrl) { this.promptCtrl.hide(); this.promptCtrl = null; }
    if (this.choiceCtrl) { this.choiceCtrl.leave(); this.choiceCtrl = null; }
    this.ticks.clear();
    this.input.expectSwipe = null;
    this.obsQueue = [];
    this.pendingClip = null;
    this.audio.choiceMode(false);
    this.stage.fx.setSpeed(1);
    this.stage.rig.handheldTarget = 1;
    this.stage.fxs.vignetteAddTarget = 0;
    this.stage.fxs.satMulTarget = 1;
    this.ui.hideEnd();
  }

  async runFrom(beatId, opts) {
    let id = beatId, first = true;
    while (id && id !== 'END') {
      id = await this.playBeat(id, first, opts);
      first = false;
    }
    if (id === 'END') await this.ending();
  }

  // ================================================================ beat
  async playBeat(id, first, opts) {
    const S = this.story, st = this.stage;
    const beat = S.beat(id);
    if (!beat) { console.warn(LOG, '找不到 beat：', id); return null; }
    this.beatId = id;
    this.stepIndex = -1;
    this.chosenNext = null;
    this.advanced = false;
    const sceneChanged = beat.scene !== this.sceneN;
    const scene = S.scene(beat.scene) || { n: beat.scene, title: '', act: 0 };
    this.state.reachBeat(id);
    beatEnter(id, beat.scene);
    const bg = S.resolveBg(beat.bg, this.state.run.selected);
    const enter = beat.enter || {};
    let trans = enter.transition;
    if (!trans) trans = first ? (opts.opening ? 'eye_open' : 'card') : sceneChanged ? 'card' : (bg !== this.plateId ? 'blink' : 'cut');
    // 从中途进入（读档/跳章/调试）时，同场的 blink/cut 也要先把画面立起来
    if (first && (trans === 'blink' || trans === 'cut')) trans = 'card';
    // eye_open：本 beat 里写了 eyes:"open" 时，开场保持闭眼（黑场+声音）直到那一句
    const closed = trans === 'eyes_closed' || trans === 'dark' || (trans === 'eye_open' && hasEyesOpen(beat));
    const withCard = sceneChanged && ['card', 'eye_open', 'eyes_closed', 'dark'].includes(trans);
    this.setPhase('enter', { trans, scene: beat.scene });
    this.ui.showSeal(true);

    let preload = Promise.resolve();
    const loadT0 = performance.now();
    if (sceneChanged) {
      this.ui.loading(true, 0);
      this.loading = true;
      preload = this.assets.preloadScene(S, beat.scene, this.state.run.selected, p => this.ui.loading(true, p));
    }
    const s0 = (beat.steps || [])[0];
    const setup = async () => {
      try { await this.race(preload); } finally { this.loading = false; }
      this.ui.loading(false);
      // 到达新的一场：带本场预载用时
      if (sceneChanged) track('scene', { n: beat.scene, beat: id, loadMs: Math.round(performance.now() - loadT0), pct: pctOf(id) });
      const owner = 'scene:' + beat.scene;
      st.setOwner(owner);
      if (sceneChanged) {
        this.focusMode = 'char';
        this.mirrorOn = false;
        st.fxs.bgDimTarget = 1;
        st.chars.clear(true);
        this.cast = new Set();
        st.hand.set(null);
        st.mirror.set(null);
        st.rig.reset();
        st.fxs.vignetteOverride = null;
        st.setLetterbox(false, 0.01);
      }
      if (bg !== this.plateId || sceneChanged) {
        await st.setPlate(bg, { crossfade: trans === 'cut' && !sceneChanged ? 0.7 : 0 });
        this.plateId = bg;
      }
      const pm = this.assets.plate(bg) || {};
      const amb = enter.amb || (sceneChanged ? scene.amb || pm.amb : null);
      if (amb) this.audio.setAmb(amb);
      const music = enter.music || (sceneChanged ? scene.music : null);
      if (music) this.audio.music(music);
      if (enter.grade) st.setGrade(enter.grade, trans === 'cut' ? 1.4 : 0);
      if (sceneChanged) {
        this.sceneN = beat.scene;
        // 释放上一场独占的纹理和配音
        const n = this.assets.release(new Set([owner, 'ui']));
        for (const k of [...this.audio.decoded.keys()]) if (!this.assets.vo.has(k)) this.audio.decoded.delete(k);
        if (n) console.info(LOG, `释放上一场纹理 ${n} 张`);
      }
      // 换机位/换场时，第一句的画面部分在睁眼前布好（人物已在场，不必等）
      if (trans !== 'cut' && s0 && s0.t === 'line' && s0.stage && s0.id !== (this.pendingClipFor(beat) || '')) {
        this.applyStage(s0.stage, true, 'visual');
        this.preApplied = s0;
      }
    };

    if (withCard || closed || trans === 'card' || trans === 'eye_open') {
      if (st.fxs.fade < 0.99) await this.race(st.fadeTo(1, 0.7));
      this.audio.stopVoices(0.3);
      this.ui.clearSubs(); this.ui.shade(false);
      if (withCard) {
        this.setPhase('card', { scene: beat.scene });
        const cardP = this.ui.card({ act: S.actTitle(scene.act), title: scene.title, place: scene.place, n: scene.n }, 1.5, s => this.wait(s));
        await this.race(Promise.all([cardP, setup()]));
      } else await setup();
      if (closed) {
        Object.assign(st.fxs, { fade: 0, lid: 1, defocus: 1, exposure: 0.35 });
        this.setPhase('eyesclosed');
      } else {
        this.setPhase('eyeopen');
        await this.race(st.eyeOpen(trans === 'eye_open'));
      }
    } else if (trans === 'blink') {
      this.setPhase('blink');
      await this.race(st.blink(setup, this.flow));
    } else {
      await setup();
      if (st.fxs.fade > 0.01) await this.race(st.fadeTo(0, 0.6));
    }

    // 步骤（advance.at 可以把动作手势插在中间）
    const steps = beat.steps || [];
    const adv = beat.advance || null;
    const at = adv && adv.at ? adv.at : null;
    for (let i = 0; i < steps.length; i++) {
      this.stepIndex = i;
      const s = steps[i];
      const subHook = at && at.step === i && s.t === 'line' && Number.isInteger(at.sub) && at.sub > 0 ? at.sub : null;
      if (at && at.step === i && subHook == null && !this.advanced) await this.advance(adv);
      if (s.t === 'line') await this.playLine(s, subHook != null ? { beforeSub: { k: subHook, fn: () => this.advance(adv) } } : {});
      else await this.execStep(s);
      await this.drainObservations();
    }
    this.stepIndex = steps.length;
    if (st.fxs.lid > 0.5) await this.race(st.eyeOpen(false));     // 数据忘了睁眼时兜底
    if (adv && !this.advanced) await this.advance(adv);
    else await this.wait(0.6);
    this.ui.clearGlints();
    return this.chosenNext || beat.next || null;
  }

  pendingClipFor(beat) {
    const c = (beat.steps || []).find(s => s.t === 'clip' && s.with);
    return c && this.assets.clip(c.clip) ? c.with : null;
  }

  async execStep(step) {
    switch (step.t) {
      case 'line': return this.playLine(step);
      case 'observe': return this.registerObserve(step);
      case 'choice': return this.doChoice(step);
      case 'echo': return this.doEcho(step);
      case 'clip': return this.doClip(step);
      default: this.warnOnce('step:' + step.t, '未知 step 类型：' + step.t);
    }
  }

  // ================================================================ stage
  /** mode: 'all' | 'visual'（睁眼前预布景）| 'audio'（预布景过的句子开始时补上声音与时间性指令）
   *        | 'skip'（点按跳屏时补上被跳过的 cue：人物、机位、音乐、环境等状态都生效，一次性音效随被跳过的配音一起略过） */
  applyStage(s, instant, mode = 'all') {
    if (!s) return;
    const st = this.stage, A = this.audio;
    const V = mode !== 'audio', Au = mode !== 'visual';
    if (Au) {
      if (s.bg && s.bg !== this.plateId) {
        // stage.bg：在眼睑合拢时换机位（fx 重置为新底图默认值，在场角色不动）
        const swap = async () => { await st.setPlate(s.bg); this.plateId = s.bg; };
        if (s.eyes === 'open') (async () => {
          if (st.fxs.lid < 0.95) await this.tweens.to(st.fxs, { lid: 1 }, 0.22, ease.inCubic);
          await swap();
          if (this.eyesInstant) Object.assign(st.fxs, { lid: 0, defocus: 0, exposure: 1 }); else st.eyeOpen(true);
        })();
        else st.blink(swap);
      } else if (s.eyes === 'open') { if (st.fxs.lid > 0.3) { if (this.eyesInstant) Object.assign(st.fxs, { lid: 0, defocus: 0, exposure: 1 }); else st.eyeOpen(true); } }
      else if (s.eyes === 'close') { this.tweens.to(st.fxs, { lid: 1 }, 1.4, ease.inOutSine); this.tweens.to(st.fxs, { defocus: 0.7 }, 1.4); }
      else if (s.eyes === 'blink') st.blink();
      if (s.sfx && mode !== 'skip') for (const x of [].concat(s.sfx)) { if (typeof x === 'string') A.sfx(x); else if (x && x.id) A.sfx(x.id, x); }
      if (s.music) A.music(s.music);
      if (s.amb) A.setAmb(s.amb);
    }
    if (!V) return;
    if (s.chars !== undefined) { st.chars.setCast(s.chars || []); this.cast = new Set((s.chars || []).map(c => c && c.id)); }
    if (s.cam) {
      st.rig.move(s.cam);
      if (s.cam.focus === 'bg') { this.focusMode = 'bg'; st.chars.setFocus(null, 'bg'); }
      else if (s.cam.focus === 'char') { this.focusMode = 'char'; st.chars.setFocus(st.chars.focusId, 'char'); }
    }
    if (s.look) st.rig.setLook(s.look, instant ? 0.01 : (s.cam && s.cam.dur ? s.cam.dur : 1.8));
    // 句中换人或换焦点（cue）：景深、背景提亮跟着重算（否则人走了背景还虚着、发雾）
    if (this.lastFrame && (s.chars !== undefined || (s.cam && s.cam.focus))) {
      const lf = this.lastFrame;
      this.frameFor(lf.kind, lf.kind === 'speech' && st.chars.has(lf.who));
    }
    if ('hand' in s) st.hand.set(s.hand);
    if ('mirror' in s) {
      st.mirror.set(s.mirror);
      st.fxs.bgDimTarget = s.mirror ? 0.72 : 1;
      this.mirrorOn = !!s.mirror && !!this.assets.mirror(s.mirror);
    }
    if (s.fx) st.fx.apply(s.fx);
    if (s.grade) st.setGrade(s.grade, instant ? 0 : 1.6);
    if ('vignette' in s) st.fxs.vignetteOverride = s.vignette;
    if ('letterbox' in s) st.setLetterbox(!!s.letterbox);
  }

  /** 镜头景深：说话的人清晰、背景虚；镜中、焦点在景时另算 */
  frameFor(kind, onStageSpeaker) {
    const st = this.stage;
    this.lastFrame = { kind, who: this.frameWho || null };     // cue 改变在场人物时据此重算
    // 只算留在场上的人：正在离场的不算（否则空镜也被虚化、提亮，整片发雾）
    const anyChar = [...st.chars.actors.values()].some(a => !a.leaving);
    // 人物在场：背景明显虚化、略提亮、降一点对比，让人物跳出来；无人时背景清晰
    let dof = anyChar ? 0.55 : 0;
    if (this.mirrorOn) dof = 0.8;
    if (kind === 'speech' && onStageSpeaker) dof = 0.68;
    if (this.focusMode === 'bg') dof = 0;
    st.setDof(dof);
    st.fxs.bgLiftTarget = anyChar && this.focusMode !== 'bg' ? 1 : 0;
    // 心声：轻一点，不把画面压闷
    st.fxs.vignetteAddTarget = kind === 'thought' ? 0.07 : 0;
    st.fxs.satMulTarget = kind === 'thought' ? 0.95 : 1;
  }

  // ================================================================ line
  /**
   * opts.toCard(text)：结局卡上逐句显示；opts.beforeSub {k, fn}：在第 k 段出现前执行（动作手势）；
   * opts.echoFlag：回响提示。
   */
  async playLine(line, opts = {}) {
    const S = this.story, st = this.stage, ui = this.ui, A = this.audio;
    this.setPhase('line', { id: line.id, kind: line.kind });
    this.lineId = line.id;
    const subs = (line.subs && line.subs.length ? line.subs : splitSubs(line.text || '')).filter(Boolean);
    const cues = (line.cues || []).filter(c => c && c.stage);
    // 高潮镜头压在这句下面：视频期间 stage 与 cues 都延后
    let clipRun = null;
    const deferred = [];
    if (this.pendingClip && this.pendingClip.lineId === line.id) {
      const pc = this.pendingClip; this.pendingClip = null;
      clipRun = this.runClip(pc.clip);
      ui.shade(true);
    }
    const apply = (stage, mode) => { if (clipRun && !clipRun.done) deferred.push([stage, mode]); else this.applyStage(stage, false, mode); };
    if (this.preApplied === line) { apply(line.stage, 'audio'); this.preApplied = null; }
    else apply(line.stage, 'all');
    for (const c of cues) if (c.sub === 0) apply(c.stage, 'all');
    if (clipRun) clipRun.promise.then(() => {
      this.eyesInstant = true;            // 视频里已经睁开了眼：不再做一次睁眼动画
      for (const [s, m] of deferred) this.applyStage(s, false, m);
      this.eyesInstant = false;
      deferred.length = 0;
    });

    const kind = line.kind || 'narr';
    const who = line.who;
    let onStage = false, name = '';
    if (kind === 'speech') {
      name = S.charName(who);
      onStage = st.chars.has(who);
      // 数据层面的在场（与素材是否到位无关）
      if (!(this.cast && this.cast.has(who)) && !line.offscreen && !(clipRun && !clipRun.done))
        this.warnOnce('who:' + line.id, `数据：${line.id} 说话的 ${who} 不在场且未标 offscreen（按画外处理）`);
    }
    if (kind === 'speech' && onStage) {
      if (this.focusMode !== 'bg') st.chars.setFocus(who, 'char');
      st.chars.speak(who);
      st.rig.setAutoPush(0.045);
    } else {
      st.chars.speak(null);
      if (this.focusMode !== 'bg') st.chars.setFocus(null, 'char');
      st.rig.setAutoPush(kind === 'self' ? 0.012 : 0);
    }
    this.frameWho = who;
    this.frameFor(kind, onStage);
    if (opts.echoFlag) ui.echo(opts.echoFlag);

    // 配音与时长
    let h = null, dur = null;
    try { h = await this.race(A.playVO(line.id, kind)); } catch (e) { if (isAbort(e)) throw e; }
    if (h) dur = h.buf.duration;
    else dur = A.voDuration(line.id) || this.estimate(line.text, kind);
    const W = subs.map(countW), sum = W.reduce((a, b) => a + b, 0);
    const offs = []; let acc = 0;
    for (const w of W) { offs.push(acc); acc += dur * w / sum; }
    // 屏：一屏 = 从 scr[s] 起到下一屏起点前的若干个 sub，整条显示；时间轴（sub、cue、手势点）不变
    const scr = this.screensOf(line, subs.length, opts.beforeSub ? opts.beforeSub.k : null);
    const scrOf = k => { let s = 0; while (s + 1 < scr.length && scr[s + 1] <= k) s++; return s; };
    const scrEnd = s => (s + 1 < scr.length ? scr[s + 1] : subs.length);
    const scrText = s => subs.slice(scr[s], scrEnd(s)).join('');

    if (!opts.toCard) ui.lineStart({ kind, name, offscreen: kind === 'speech' && !onStage ? (typeof line.offscreen === 'string' ? line.offscreen : '画外') : false });
    const full = line.q ? (line.q[0] || '') + line.text + (line.q[1] || '') : line.text;
    this.state.log({ k: kind, n: name, t: full });
    if (opts.toCard) opts.toCard(full);
    try {
      for (let k = 0; k < subs.length;) {
        if (k > 0) {
          if (opts.beforeSub && opts.beforeSub.k === k && !this.advanced) {
            // 动作手势插在句中（一定是屏起点）：配音停在这一段开头，屏上仍是上一屏的字；出手后从这里接着播
            if (h && !h.ended) h.pause();
            await opts.beforeSub.fn();
            if (h && !h.ended) h.seek(offs[k]);
          }
          for (const c of cues) if (c.sub === k) apply(c.stage, 'all');
        }
        const si = scrOf(k), start = scr[si] === k;
        // 只有屏起点才换字幕；屏中间的 sub 只触发 cue
        if (start && !opts.toCard) ui.sub(scrText(si));
        this.setPhase('sub', { id: line.id, k, scr: si, scrStart: start });
        this.phase = 'line';
        const r = await this.flow.waitOr(dur * W[k] / sum, this.params.auto ? null : this.tapSig);
        if (r === 'signal') {
          // 点按：跳到下一屏起点。被跳过的 sub 上的 cue 按顺序全部生效（人物、机位、音乐状态不能丢）
          note('skip');
          let to = scrEnd(si);
          const hook = opts.beforeSub && !this.advanced ? opts.beforeSub.k : null;
          if (hook != null && hook > k && hook < to) { this.warnOnce('skiphook:' + line.id, `字幕：${line.id} 手势点 ${hook} 不在屏起点（已按手势点截断）`); to = hook; }
          for (let j = k + 1; j < to; j++) for (const c of cues) if (c.sub === j) apply(c.stage, 'skip');
          if (to < subs.length) { if (h && !h.ended) h.seek(offs[to]); }
          else if (h) h.stop(0.12);
          k = to;
        } else k++;
      }
      // 视频还没放完：等它（可点按跳过）
      if (clipRun && !clipRun.done) await this.race(clipRun.promise);
    } finally {
      if (h && !h.ended) h.stop(0.15);
    }
    if (kind === 'speech' && onStage) { st.chars.speak(null); st.rig.setAutoPush(0); }
    if (kind === 'self') st.rig.setAutoPush(0);
    if (opts.echoFlag && !opts.keepEcho) ui.echo(null);
    // 句间
    if (this.params.auto) await this.wait(0.2);
    else if (this.auto) await this.flow.waitOr(0.38, this.tapSig);
    else {
      ui.nextHint(true);
      await this.race(new Promise(r => this.tapSig.once(r)));
      ui.nextHint(false);
    }
  }

  /**
   * 一句台词的分屏：line.scr = 每屏起点（sub 下标，升序，首个为 0）；没有或不合法时每个 sub 一屏（旧行为）。
   * 句中手势点必须是屏起点（数据保证；不满足时在手势点处强制分屏并告警）。
   */
  screensOf(line, n, hook) {
    let scr = null;
    const raw = line.scr;
    if (Array.isArray(raw) && raw.length && raw[0] === 0 && raw.every((v, i) => Number.isInteger(v) && v >= 0 && v < n && (i === 0 || v > raw[i - 1]))) scr = raw.slice();
    else {
      if (raw != null) this.warnOnce('scr:' + line.id, `数据：${line.id} 的 scr 不合法（${JSON.stringify(raw)}），按每段一屏显示`);
      scr = Array.from({ length: n }, (_, i) => i);
    }
    if (Number.isInteger(hook) && hook > 0 && hook < n && !scr.includes(hook)) {
      this.warnOnce('scrhook:' + line.id, `数据：${line.id} 的手势点 ${hook} 不是屏起点，已在此强制分屏`);
      scr.push(hook); scr.sort((a, b) => a - b);
    }
    return scr;
  }

  estimate(text, kind) {
    if (this.charsPerSec) {
      const t = String(text || '');
      const n = (t.match(/[㐀-鿿]/g) || []).length;
      const big = (t.match(/[。？！?!…]/g) || []).length, small = (t.match(/[，、；：,;:]/g) || []).length;
      const rate = this.charsPerSec * (kind === 'thought' ? 0.88 : 1);
      return Math.max(1.4, 0.35 + n / rate + big * 0.28 + small * 0.12);
    }
    return estimateDuration(text, kind);
  }

  async playLines(lines, opts) {
    for (const l of lines || []) await this.playLine(l, opts);
  }

  // ================================================================ 可观察物
  registerObserve(step) {
    const items = step.items || [];
    const beatId = this.beatId;
    const seen = (this.state.run.seen[beatId] || []);
    const avail = items.map((it, i) => ({ ...it, i })).filter(it => !seen.includes(it.i));
    if (!avail.length) return;
    this.ui.glints(avail, k => {
      this.obsQueue.push({ beatId, item: avail[k] });
      this.obsSig.emit();
    });
  }

  async drainObservations() {
    while (this.obsQueue.length) {
      const { beatId, item } = this.obsQueue.shift();
      this.state.observe(beatId, item.i);
      this.setPhase('observe', { label: item.label });
      await this.playLines(item.lines);
    }
  }

  // ================================================================ 选择
  async doChoice(step) {
    const st = this.stage, ui = this.ui, A = this.audio;
    const id = step.id || this.beatId;
    ui.clearSubs();
    this.setPhase('choice', { id });
    st.chars.speak(null);
    st.chars.setFocus(null, 'char');
    st.rig.setAutoPush(0);
    A.choiceMode(true);
    st.fx.setSpeed(0.35);
    st.rig.handheldTarget = 0.6;
    st.fxs.vignetteAddTarget = 0.04;
    st.setDof(0.6);
    st.hand.duck(true);                  // 手让开选项卡片
    const ctrl = this.choiceCtrl = ui.choices(step.opts || []);
    const pre = this.presetIdx < this.preset.length ? this.preset[this.presetIdx++] : null;
    if (pre != null || this.params.auto) {
      const want = Math.max(0, Math.min((step.opts || []).length - 1, pre ?? 0));
      this.wait(this.params.auto ? 0.9 : 1.6).then(() => ctrl.pick(want), () => {});
    }
    const i = await this.race(ctrl.picked);
    haptic(14);
    await this.race(ctrl.stamp(i));
    const opt = this.state.choose(id, i);
    this.state.log({ k: 'pick', t: (step.opts[i] || {}).label });
    track('choice', { id, i, flag: opt && opt.flag });
    this.setPhase('chosen', { id, i });
    A.choiceMode(false);
    st.fx.setSpeed(1);
    st.rig.handheldTarget = 1;
    st.fxs.vignetteAddTarget = 0;
    st.hand.duck(false);
    ctrl.leave().then(() => { if (this.choiceCtrl === ctrl) this.choiceCtrl = null; });
    await this.wait(0.45);
    await this.playLines(opt && opt.lines);
    if (opt && opt.flag) { ui.token(opt.flag); this.setPhase('token', { flag: opt.flag }); }
    if (opt && opt.next) this.chosenNext = opt.next;
  }

  // ================================================================ 回响
  flagOf(choiceId) {
    const sel = this.state.run.selected[choiceId];
    const c = this.story.choices.get(choiceId);
    return sel != null && c && c.opts[sel] ? c.opts[sel].flag : null;
  }

  async doEcho(step) {
    const sel = this.state.run.selected[step.of];
    if (sel == null) { console.info(LOG, `回响 ${step.of} 没有对应的选择记录，跳过`); return; }
    const lines = (step.lines || [])[sel] || [];
    if (!lines.length) return;
    const flag = this.flagOf(step.of) || '';
    this.audio.sfx('ui_echo');
    this.setPhase('echo', { of: step.of, flag });
    try { await this.playLines(lines, { echoFlag: flag, keepEcho: true }); } finally { this.ui.echo(null); }
  }

  // ================================================================ 高潮镜头
  /** 启动一段高潮镜头（不阻塞）；返回 { promise, done } */
  runClip(id) {
    const skip = new Signal();
    let canSkip = false;
    const off = this.tapSig.on(() => { if (canSkip) skip.emit(); });
    this.wait(1.0).then(() => { canSkip = true; }, () => {});
    if (this.params.auto) this.wait(0.8).then(() => skip.emit(), () => {});
    this.audio.choiceMode(true);
    const rec = { done: false };
    this.setPhase('clip', { clip: id });
    rec.promise = this.stage.clip.play(id, { skip, speed: this.params.speed || 1 }).catch(() => {}).then(() => {
      rec.done = true; off(); this.audio.choiceMode(false);
    });
    return rec;
  }

  async doClip(step) {
    if (!this.assets.clip(step.clip)) { this.warnOnce('clip:' + step.clip, `高潮镜头缺失，跳过：${step.clip}`, true); return; }
    if (step.with) { this.pendingClip = { clip: step.clip, lineId: step.with }; return; }   // 下一句开始时一起播
    this.ui.clearSubs(); this.ui.shade(false);
    this.audio.duck(true);
    try { await this.race(this.runClip(step.clip).promise); } finally { this.audio.duck(false); }
  }

  // ================================================================ 动作（推进）
  async advance(adv) {
    const ui = this.ui, input = this.input;
    this.advanced = true;
    ui.clearSubs();
    let gesture = adv.gesture || 'tap';
    if (!['tap', 'hold', 'swipe_up', 'swipe_down', 'swipe_left', 'swipe_right'].includes(gesture)) gesture = 'tap';
    const saved = this.phase;
    for (;;) {
      this.setPhase('advance', { label: adv.label, gesture });
      const ctrl = this.promptCtrl = ui.prompt({ label: adv.label, gesture });
      input.expectSwipe = gesture.startsWith('swipe') ? (gesture === 'swipe_left' || gesture === 'swipe_right' ? 'h' : 'v') : null;
      const res = await this.race(this.awaitGesture(gesture, ctrl));
      input.expectSwipe = null;
      if (res === 'observe') { ctrl.hide(); this.promptCtrl = null; await this.drainObservations(); continue; }
      ctrl.success();
      this.promptCtrl = null;
      haptic(gesture === 'hold' ? [10, 40, 18] : 12);
      this.audio.sfx(gesture === 'hold' ? 'cloth' : gesture.startsWith('swipe') ? 'ui_whoosh' : 'ui_tap');
      this.setPhase('advanced', { gesture });
      await this.wait(0.45);
      this.phase = saved;
      return;
    }
  }

  /** 手势判定：宽容；1.2 秒无操作给更明显的引导；失败 3 次后任何操作都算 */
  awaitGesture(gesture, ctrl) {
    return new Promise(resolve => {
      let idle = 0, fails = 0, holding = false, prog = 0, done = false, holdSnd = 0;
      const offs = [];
      const fin = v => { if (done) return; done = true; offs.forEach(f => f()); this.ticks.delete(tick); this.forceAdvance = null; resolve(v); };
      const lenient = () => fails >= 3;
      const fail = () => { fails++; idle = 0; ctrl.fail(); haptic(6); };
      const tick = dt => {
        if (this.paused) return;
        idle += dt;
        if (idle > 1.2) ctrl.strong();
        if (gesture === 'hold') {
          if (holding) { prog = Math.min(1, prog + dt / 0.95); if (prog >= 1) fin('ok'); }
          else prog = Math.max(0, prog - dt * 1.6);
          ctrl.progress(prog);
        }
      };
      this.ticks.add(tick);
      offs.push(this.obsSig.on(() => fin('observe')));
      offs.push(this.input.on('tap', () => {
        if (this.paused) return;
        if (gesture === 'tap' || lenient()) fin('ok');
        else if (gesture !== 'hold') fail();
      }));
      offs.push(this.input.on('swipe', e => {
        if (this.paused) return;
        if (gesture === 'tap' || lenient()) return fin('ok');
        if (gesture.startsWith('swipe')) { if ('swipe_' + e.dir === gesture) fin('ok'); else fail(); }
      }));
      offs.push(this.input.on('holdstart', () => {
        if (this.paused || gesture !== 'hold') return;
        holding = true; idle = 0;
        if (performance.now() - holdSnd > 900) { holdSnd = performance.now(); this.audio.sfx('ui_hold', { dur: 0.95 }); }
      }));
      offs.push(this.input.on('holdend', e => {
        if (gesture !== 'hold') return;
        holding = false;
        if (!done && prog < 1 && prog > 0.05 && e && e.dur < 900) fail();
      }));
      if (this.params.auto) this.wait(0.5).then(() => fin('ok'), () => {});
      this.forceAdvance = () => fin('ok');
    });
  }

  // ================================================================ 结局
  async ending() {
    const S = this.story, st = this.stage, ui = this.ui;
    this.setPhase('ending');
    const rule = S.endingRule || {};
    const keys = rule.keys || [];
    const sel = this.state.run.selected;
    let idx = null;
    if (keys.length >= 2 && sel[keys[0]] != null && sel[keys[1]] != null) idx = sel[keys[0]] * 2 + sel[keys[1]];
    else if (keys.length === 1 && sel[keys[0]] != null) idx = sel[keys[0]];
    const end = idx != null ? S.endings[idx] : null;
    this.state.finish(end ? idx : null);
    track('finish', { ending: end ? idx : null, tokens: this.state.run.tokens.length, playSec: playSec(), pct: 100 });
    ui.clearSubs(); ui.shade(false);
    await this.race(st.fadeTo(1, 1.4));
    this.audio.stopVoices(0.3);
    let textParas = [];
    if (end) {
      // 结局也是一场戏：在结局机位上把这几句演完，再落到结局卡
      st.setOwner('ending');
      st.chars.clear(true); st.hand.set(null); st.hand.dk.v = 0; st.mirror.set(null); st.rig.reset();
      this.focusMode = 'char'; this.mirrorOn = false; st.fxs.bgDimTarget = 1; st.fxs.vignetteOverride = null;
      if (end.bg) {
        await this.race(this.assets.texture((this.assets.plate(end.bg) || {}).src, 'ending'));
        await st.setPlate(end.bg); this.plateId = end.bg;
      }
      if (end.amb) this.audio.setAmb(end.amb);
      if (end.music) this.audio.music(end.music);
      if (end.grade) st.setGrade(end.grade, 0);
      const l0 = (end.lines || [])[0];
      if (l0 && l0.stage) { this.applyStage(l0.stage, true, 'visual'); this.preApplied = l0; }
      this.sceneN = null;
      await this.race(st.eyeOpen(false));
      for (const l of end.lines || []) {
        const flag = l.echoOf ? this.flagOf(l.echoOf) : null;
        if (flag && !this.echoShown) { this.audio.sfx('ui_echo'); this.echoShown = true; }
        await this.playLine(l, flag ? { echoFlag: flag, keepEcho: true } : {});
        const full = l.q ? (l.q[0] || '') + l.text + (l.q[1] || '') : l.text;
        textParas.push({ t: full, cont: !!l.q });
      }
      ui.echo(null); this.echoShown = false;
      ui.clearSubs(); ui.shade(false);
      await this.wait(0.8);
      await this.race(st.fadeTo(1, 1.6));
    } else {
      console.info(LOG, '结局键缺失（多半来自章节跳转），显示 endingRule.fallback');
    }
    ui.showSeal(false);
    st.chars.clear(true); st.hand.set(null); st.hand.dk.v = 0; st.mirror.set(null);
    const fb = rule.fallback || {};
    const title = end ? end.title : (fb.title || S.meta.title || '云绮传');
    const card = ui.endCard({ title, kicker: (end && end.kicker) || S.meta.endingKicker || '寿宴前夜 · 待续', tokens: this.state.run.tokens, seen: this.state.meta.endings, total: S.endings.length || 4 });
    this.setPhase('endcard', { ending: end ? idx : null });
    setInGame(false);                    // 结局卡上不再计有效游玩时间
    await this.wait(1.4);
    if (end) {
      // 引语接回上一段，合成段落
      const paras = [];
      for (const p of textParas) { if (p.cont && paras.length) paras[paras.length - 1] += p.t; else paras.push(p.t); }
      for (const p of paras) { card.line(p); await this.wait(0.5); }
    } else if (fb.text) card.line(fb.text);
    await this.wait(0.8);
    card.foot();
    this.setPhase('endfoot', { ending: end ? idx : null });
  }

  // ================================================================ 调试/外部控制
  tap() { this.tapSig.emit(); }
  warnOnce(k, msg, quiet) { if (this.warned.has(k)) return; this.warned.add(k); (quiet ? console.info : console.warn)(LOG, msg); }
}
