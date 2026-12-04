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
//   line.notes[{sub,rows}]  无声旁白：在第 sub 段前（sub=段数时在配音之后）用「笺」逐屏显示 rows，不配音
//   beat.caption            进入该 beat 时画面上方淡入的时间地点小字（不挡台词）
import { Signal, ease, splitSubs, estimateDuration, haptic, isAbort, LOAD_HINT_MS } from '../util.js?v=202612041847-7b3fe7';
import { track, beatEnter, note, playSec, pctOf, setInGame, rtSummary } from './telemetry.js?v=202612041847-7b3fe7';

const LOG = '[云绮传]';
/** 一场进场后，后台先缓冲本场最先播的高潮镜头，最多等这么久（毫秒）再接着下本场其余各节 */
const CLIP_PRIME_MAX_MS = 15000;
const CLIP_WAKE_FADE = 1.0;
// 可观察物的停留窗口（自动续播时）：光点亮出后等这么久（游戏秒，点空白处立刻继续）；看完一个、还剩光点时再给一小段
const OBS_WIN = 3.0, OBS_WIN_MORE = 2.0;       // 开场半睁眼接睁眼镜头：镜头交叉淡入的秒数（其余镜头 0.35 秒）
const sleepMs = ms => new Promise(r => setTimeout(r, ms));
// iOS 上浏览器不按 preload 提前缓冲视频（要等 play() 才下），开播前等缓冲只会白等：iOS 不等，照原来边下边播
const IOS = typeof navigator !== 'undefined' && (/iP(hone|ad|od)/.test(navigator.userAgent || '') || (/Macintosh/.test(navigator.userAgent || '') && navigator.maxTouchPoints > 1));
/**
 * 无声旁白（line.notes）的节奏，单位秒，按游戏时间计（?speed 会等比缩短）：
 *   每屏停留 = base + perChar × 字数（汉字与字母数字，不算标点），不少于 min；
 *   guard：一屏出现后这段时间内的点按只把字立刻显全、不翻屏（防连点把旁白点过去）；
 *   voFade：配音在旁白处暂停/恢复时的淡出/淡入；caption：场景时间地点小字的停留。
 */
export const NOTE_TIME = { base: 1.0, perChar: 0.16, min: 2.6, guard: 0.35, voFade: 0.04, caption: 3.2 };
const noteChars = s => (String(s).match(/[㐀-鿿A-Za-z0-9]/g) || []).length;
export const noteDuration = row => Math.max(NOTE_TIME.min, NOTE_TIME.base + NOTE_TIME.perChar * noteChars(row));
const countW =s => Math.max(1, (s.match(/[㐀-鿿]/g) || []).length + (s.replace(/[㐀-鿿\s]/g, '').length * 0.4));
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
    this.ui.noteClose(true);
    this.ui.caption(null);
    this.ui.echo(null);
    this.ui.clearGlints();
    if (this.promptCtrl) { this.promptCtrl.hide(); this.promptCtrl = null; }
    if (this.choiceCtrl) { this.choiceCtrl.leave(); this.choiceCtrl = null; }
    this.ticks.clear();
    this.restGen = (this.restGen || 0) + 1;     // 后台预载（loadRest）停下
    this.input.expectSwipe = null;
    this.obsQueue = [];
    this.pendingClip = null;
    this.audio.choiceMode(false);
    this.stage.fx.setSpeed(1);
    this.stage.rig.handheldTarget = 1;
    this.stage.fxs.vignetteAddTarget = 0;
    this.stage.fxs.satMulTarget = 1;
    this.stage.clearDrowse();                 // 开场半睁眼中途跳走 / 回标题：复原眼缝、暖色等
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

    // 只等要进的这一节的素材（底图、人物静帧、手、镜、配音）；本场其余各节在进场后由 loadRest 在后台接着下。
    // 封面期间先下过、或后台已经下好的直接就绪。没到齐时显示「入戏中」（等超过 LOAD_HINT_MS 才出现），到齐才演，不缺着显示。
    // 续玩、场次跳转、重玩进的不是一场的第一节时，等的也是要进的这一节。
    const sel = this.state.run.selected;
    const loadT0 = performance.now();
    let pre = this.assets.preloadBeat(S, beat.scene, id, sel);
    const waiting = pre.ready < pre.total;
    if (waiting) {
      pre = this.assets.preloadBeat(S, beat.scene, id, sel, p => this.ui.loading(true, p));
      this.ui.loading(true, pre.ready / Math.max(1, pre.total));
      this.loading = true;
    }
    let loadDone = waiting ? 0 : loadT0;
    const preload = pre.promise.then(v => { loadDone = performance.now(); return v; });
    const s0 = (beat.steps || [])[0];
    const setup = async () => {
      try { await this.race(preload); } finally { this.loading = false; }
      this.ui.loading(false);
      const waitMs = Math.round((loadDone || performance.now()) - loadT0);
      // 首次点按「解锁」高潮镜头后摘掉了它的地址（不和本场预载、也不和本场第一节里的镜头抢带宽）：
      // 进到本场第二节以后再放回去缓冲（和原来一样提前缓冲好，只是挪后了）
      if (!sceneChanged && st.clip && st.clip.resumePreload) st.clip.resumePreload();
      // 到达新的一场：带进场等待用时（scope=beat：只等进场这一节；ready：进场时这一节的素材已就绪的比例，封面先下的效果）
      // rq / rb 等：这次等待期间发出的请求（见 telemetry.js rtSummary；后台预载与媒体流也在其中）
      if (sceneChanged) track('scene', Object.assign({ n: beat.scene, beat: id, loadMs: waitMs, pct: pctOf(id), scope: 'beat', ready: Math.round(pre.ready / Math.max(1, pre.total) * 100) / 100 }, rtSummary(loadT0, performance.now())));
      // 节与节之间被素材卡住：超过提示阈值才记
      else if (waitMs >= LOAD_HINT_MS) track('wait', { beat: id, scene: beat.scene, ms: waitMs, pct: pctOf(id) });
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
      if (sceneChanged) this.loadRest(S, beat.scene, id, sel);     // 不等：后台进行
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
        // 开场（eye_open，只有第 1 场）：不是全黑，而是半睁眼——很糊、偏暗、眼睑缓慢起伏（见 stage.js DROWSE）
        if (trans === 'eye_open') st.drowse(window.YQ_DROWSE);
        else Object.assign(st.fxs, { fade: 0, lid: 1, defocus: 1, exposure: 0.35 });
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

    // 时间地点小字：画面上方淡入，停一会儿淡出；不阻塞后面的台词
    if (typeof beat.caption === 'string' && beat.caption.trim()) this.showCaption(beat.caption.trim());

    // 步骤（advance.at 可以把动作手势插在中间）
    const steps = beat.steps || [];
    const adv = beat.advance || null;
    const at = adv && adv.at ? adv.at : null;
    this.obsShown = null;
    for (let i = 0; i < steps.length; i++) {
      this.stepIndex = i;
      const s = steps[i];
      const subHook = at && at.step === i && s.t === 'line' && Number.isInteger(at.sub) && at.sub > 0 ? at.sub : null;
      if (at && at.step === i && subHook == null && !this.advanced) await this.advance(adv);
      if (s.t === 'line') {
        const lo = subHook != null ? { beforeSub: { k: subHook, fn: () => this.advance(adv) } } : {};
        // 下一步是要给停留窗口的可观察物：光点在这句句末等待时就亮出，这次等待兼作观察窗口
        if (this.needsObsWindow(steps, i + 1, adv)) lo.obsWindow = () => this.obsWindow(steps[i + 1]);
        await this.playLine(s, lo);
      } else if (s.t === 'observe' && this.obsShown === s) this.obsShown = null;          // 已在上一句句末亮出、给过窗口
      else if (s.t === 'observe' && this.needsObsWindow(steps, i, adv)) await this.obsWindow(s);   // 前面不是台词：在这里给窗口
      else await this.execStep(s);
      await this.drainObservations();
    }
    this.stepIndex = steps.length;
    if (st.fxs.lid > 0.5) await this.race(st.eyeOpen(false));     // 数据忘了睁眼时兜底
    if (adv && !this.advanced) await this.advance(adv);
    else await this.wait(0.6);
    await this.drainObservations();        // 节末这 0.6 秒里点的光点也播（原来会丢掉）
    this.ui.clearGlints();
    return this.chosenNext || beat.next || null;
  }

  showCaption(text) {
    this.ui.caption(text);
    // 游戏时钟计时（暂停菜单时停住）；被打断（跳转/回标题）时 cleanupTransient 已经收掉
    this.wait(NOTE_TIME.caption).then(() => this.ui.caption(null, text), () => {});
  }

  /**
   * 进场后在后台接着下（不阻塞演出）：先整段缓冲本场（从进场这一节起）最先播的高潮镜头（最多等 CLIP_PRIME_MAX_MS），
   * 再按顺序一节一节下本场其余各节的素材（进场这一节之后的先下）。换场、跳转、回标题时停下。
   */
  async loadRest(S, n, entryId, sel) {
    const gen = this.restGen = (this.restGen || 0) + 1;
    const alive = () => gen === this.restGen && this.sceneN === n;
    const bids = S.beatsOfScene(n);
    const from = Math.max(0, bids.indexOf(entryId));
    let clip = null;
    for (const bid of bids.slice(from)) {
      const c = ((S.beat(bid) || {}).steps || []).find(x => x.t === 'clip' && this.assets.clip(x.clip));
      if (c) { clip = this.assets.clip(c.clip); break; }
    }
    try {
      if (clip && clip.src && this.stage.clip && this.stage.clip.smart && this.stage.clip.prime) {
        await Promise.race([this.stage.clip.prime(this.assets.url(clip.src)), sleepMs(CLIP_PRIME_MAX_MS)]);
      }
      for (const bid of [...bids.slice(from + 1), ...bids.slice(0, from)]) {
        if (!alive()) return;
        await this.assets.preloadBeat(S, n, bid, sel).promise;
      }
    } catch (e) { /* 后台预载失败不影响演出（用到时会再取） */ }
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
          if (st.drowsing()) st.clearDrowse();
          if (st.fxs.lid < 0.95) await this.tweens.to(st.fxs, { lid: 1 }, 0.22, ease.inCubic);
          await swap();
          if (this.eyesInstant) Object.assign(st.fxs, { lid: 0, defocus: 0, exposure: 1 }); else st.eyeOpen(true);
        })();
        else st.blink(swap);
      } else if (s.eyes === 'open') {
        // eyesInstant（镜头里已经睁开）：直接睁开，并停掉还在走的睁眼补间（开场半睁眼接镜头时，镜头被提前点掉的情况）
        if (st.fxs.lid > 0.3) { if (this.eyesInstant) { this.tweens.kill(st.fxs, ['lid', 'defocus', 'exposure']); Object.assign(st.fxs, { lid: 0, defocus: 0, exposure: 1 }); } else st.eyeOpen(true); }
      } else if (s.eyes === 'close') { if (st.drowsing()) st.clearDrowse(); this.tweens.to(st.fxs, { lid: 1 }, 1.4, ease.inOutSine); this.tweens.to(st.fxs, { defocus: 0.7 }, 1.4); }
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
      await this.clipReady(pc.clip);
      // 开场半睁眼接睁眼镜头：镜头 1 秒交叉淡入，眼睑在镜头底下退掉（不闪黑、不先露出清楚的底图）
      const soft = st.wakeIntoClip(CLIP_WAKE_FADE);
      clipRun = this.runClip(pc.clip, soft ? { fadeIn: CLIP_WAKE_FADE } : null);
      ui.shade(true);
    }
    const apply = (stage, mode) => { if (clipRun && !clipRun.done) deferred.push([stage, mode]); else this.applyStage(stage, false, mode); };
    if (this.preApplied === line) { apply(line.stage, 'audio'); this.preApplied = null; }
    else apply(line.stage, 'all');
    for (const c of cues) if (c.sub === 0) apply(c.stage, 'all');
    if (clipRun) clipRun.promise.then(() => {
      // 视频里已经睁开了眼：不再做一次睁眼动画。镜头没能播放（被拒、缺文件）时还在半睁眼：照常从半睁眼慢慢睁开
      this.eyesInstant = !st.drowsing();
      for (const [s, m] of deferred) this.applyStage(s, false, m);
      this.eyesInstant = false;
      deferred.length = 0;
    });

    // 无声旁白：k → 若干屏。结局卡上逐句显示的台词不带旁白
    const notesAt = opts.toCard ? new Map() : this.notesOf(line, subs.length);
    if (opts.toCard && line.notes) this.warnOnce('notescard:' + line.id, `数据：${line.id} 在结局卡上显示，notes 不显示`);
    // 第 0 段前的旁白：这句的人物与机位已经布好，旁白读完再起配音
    if (notesAt.has(0)) {
      ui.clearSubs();
      await this.playNotes(notesAt.get(0), { id: line.id, k: 0 });
    }

    const kind = line.kind || 'narr';
    const who = line.who;
    let onStage = false, name = '';
    if (kind === 'speech') {
      // 显示名：台词可带 as（共用编号的群演逐句写称呼），优先用它；音色、在场判断仍按 who
      name = typeof line.as === 'string' && line.as.trim() ? line.as.trim() : S.charName(who);
      onStage = st.chars.has(who);
      // 数据层面的在场（与素材是否到位无关）
      if (!(this.cast && this.cast.has(who)) && !line.offscreen && !(clipRun && !clipRun.done))
        this.warnOnce('who:' + line.id, `数据：${line.id} 说话的 ${who} 不在场且未标 offscreen（按画外处理）`);
    }
    const speaking = kind === 'speech' && onStage;
    if (speaking) {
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
    const hookK = opts.beforeSub ? opts.beforeSub.k : null;
    const scr = this.screensOf(line, subs.length, hookK, [...notesAt.keys()]);
    const scrOf = k => { let s = 0; while (s + 1 < scr.length && scr[s + 1] <= k) s++; return s; };
    const scrEnd = s => (s + 1 < scr.length ? scr[s + 1] : subs.length);
    const scrText = s => subs.slice(scr[s], scrEnd(s)).join('');
    // 句中停顿点：无声旁白、动作手势（点按跳屏落到这里时配音先停住，不要先接着播一下）
    const holdAt = k => notesAt.has(k) || (hookK === k && !this.advanced);

    if (!opts.toCard) ui.lineStart({ kind, name, offscreen: kind === 'speech' && !onStage ? (typeof line.offscreen === 'string' ? line.offscreen : '画外') : false });
    const full = line.q ? (line.q[0] || '') + line.text + (line.q[1] || '') : line.text;
    // 回看：句中夹着旁白时，台词按旁白位置拆成几段，和旁白按上屏顺序交替记
    const cuts = [...notesAt.keys()].filter(k => k > 0 && k < subs.length).sort((a, b) => a - b);
    const logPart = a => {
      const b = cuts.find(c => c > a) ?? subs.length;
      let t = subs.slice(a, b).join('');
      if (a === 0 && line.q) t = (line.q[0] || '') + t;
      if (b === subs.length && line.q) t += line.q[1] || '';
      this.state.log({ k: kind, n: name, t });
    };
    if (cuts.length) logPart(0); else this.state.log({ k: kind, n: name, t: full });
    if (opts.toCard) opts.toCard(full);
    try {
      for (let k = 0; k < subs.length;) {
        if (k > 0) {
          const nk = notesAt.get(k);
          const hk = hookK === k && !this.advanced;
          if (nk || hk) {
            // 配音停在这一段开头（淡出几十毫秒）。先无声旁白，再动作手势（手势时屏上仍是上一屏的字；有旁白时字已收起）
            if (h && !h.ended) h.pause(NOTE_TIME.voFade);
            if (nk) { await this.playNotes(nk, { id: line.id, k }); logPart(k); }
            if (hk) await opts.beforeSub.fn();
            if (h && !h.ended) { h.seek(offs[k], NOTE_TIME.voFade); if (nk) A.duck(true); }
            if (nk && speaking) st.chars.speak(who);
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
          // 下一屏起点挂着旁白或手势：停在那里（循环开头处理），不跳过
          if (to < subs.length) { if (h && !h.ended) { if (holdAt(to)) h.pause(NOTE_TIME.voFade); else h.seek(offs[to]); } }
          else if (h) h.stop(0.12);
          k = to;
        } else k++;
      }
      // 视频还没放完：等它（可点按跳过）
      if (clipRun && !clipRun.done) await this.race(clipRun.promise);
    } finally {
      if (h && !h.ended) h.stop(0.15);
    }
    if (speaking) { st.chars.speak(null); st.rig.setAutoPush(0); }
    if (kind === 'self') st.rig.setAutoPush(0);
    if (opts.echoFlag && !opts.keepEcho) ui.echo(null);
    // 配音之后的旁白：配音的字收起，旁白读完直接进下一步（旁白自己已经等过读者，不再加句间停顿）
    if (notesAt.has(subs.length)) {
      ui.clearSubs();
      await this.playNotes(notesAt.get(subs.length), { id: line.id, k: subs.length });
      if (opts.obsWindow) await opts.obsWindow();
      return;
    }
    // 句间（下一步是要给停留窗口的可观察物时，这次等待就是窗口）
    if (opts.obsWindow && await opts.obsWindow()) return;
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
  screensOf(line, n, hook, notePts = []) {
    let scr = null;
    const raw = line.scr;
    if (Array.isArray(raw) && raw.length && raw[0] === 0 && raw.every((v, i) => Number.isInteger(v) && v >= 0 && v < n && (i === 0 || v > raw[i - 1]))) scr = raw.slice();
    else {
      if (raw != null) this.warnOnce('scr:' + line.id, `数据：${line.id} 的 scr 不合法（${JSON.stringify(raw)}），按每段一屏显示`);
      scr = Array.from({ length: n }, (_, i) => i);
    }
    if (Number.isInteger(hook) && hook > 0 && hook < n && !scr.includes(hook)) {
      this.warnOnce('scrhook:' + line.id, `数据：${line.id} 的手势点 ${hook} 不是屏起点，已在此强制分屏`);
      scr.push(hook);
    }
    for (const k of notePts) {
      if (k > 0 && k < n && !scr.includes(k)) {
        this.warnOnce('scrnote:' + line.id + ':' + k, `数据：${line.id} 的无声旁白位置 ${k} 不是屏起点，已在此强制分屏`);
        scr.push(k);
      }
    }
    scr.sort((a, b) => a - b);
    return scr;
  }

  /** line.notes → Map(k → [一屏一行的文字])。k 为 0..段数 的整数；同一位置的多条按数据顺序合并 */
  notesOf(line, n) {
    const m = new Map(), raw = line.notes;
    if (raw == null) return m;
    if (!Array.isArray(raw)) { this.warnOnce('notes:' + line.id, `数据：${line.id} 的 notes 不是数组（已忽略）`); return m; }
    for (const e of raw) {
      const k = e && e.sub;
      const rows = e && Array.isArray(e.rows) ? e.rows.filter(r => typeof r === 'string' && r.trim()).map(r => r.trim()) : [];
      if (!Number.isInteger(k) || k < 0 || k > n || !rows.length) {
        this.warnOnce('notes:' + line.id + ':' + JSON.stringify(e).slice(0, 40), `数据：${line.id} 有一条 notes 不合法（sub=${e && e.sub}，段数 ${n}），已忽略`);
        continue;
      }
      m.set(k, [...(m.get(k) || []), ...rows]);
    }
    return m;
  }

  /**
   * 无声旁白：用字幕区的「笺」逐屏显示（不配音）。配音的暂停/恢复由调用方负责。
   * 自动续播（默认）：每屏停 noteDuration 秒，点按立刻下一屏；关掉自动续播：等点按，显示「继续」呼吸点；
   * ?auto 调试：不等点按（时长随 ?speed 缩短）。每屏出现后 NOTE_TIME.guard 内的点按只把字显全。
   * 点按旁白不算「跳过」；每屏算一屏（埋点 screens）；回看里按顺序记、不带说话人。
   */
  async playNotes(rows, ctx) {
    const ui = this.ui, st = this.stage;
    st.chars.speak(null);
    this.audio.duck(false);          // 没有人声：音乐放回接近正常（恢复配音时调用方再压下去）
    ui.noteOpen();
    let el = 0, dur = 1;
    const tick = dt => { el += dt; ui.noteProgress(el / dur); };
    this.ticks.add(tick);
    try {
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        dur = noteDuration(row); el = 0;
        const timed = !!this.params.auto || this.auto;
        ui.note(row, { timed });
        this.state.log({ k: 'note', t: row });
        this.setPhase('note', { id: ctx.id, k: ctx.k, i, n: rows.length });
        if (this.params.auto) { await this.wait(dur); continue; }
        let revealed = false;
        for (;;) {
          let r;
          if (this.auto) r = await this.flow.waitOr(Math.max(0.05, dur - el), this.tapSig);
          else {
            ui.noteHint(true);
            r = await this.race(new Promise(res => this.tapSig.once(() => res('signal'))));
          }
          if (r !== 'signal') break;
          if (el < NOTE_TIME.guard && !revealed) { revealed = true; ui.noteReveal(); continue; }
          break;
        }
        ui.noteHint(false);
      }
    } finally {
      this.ticks.delete(tick);
      ui.noteHint(false);
      ui.noteClose();
      // 正常读完回到台词阶段；被打断（回标题/跳转）时阶段已经由别处改掉，不能盖回去
      if (this.phase === 'note') this.phase = 'line';
    }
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
    if (!avail.length) return 0;
    this.ui.glints(avail, k => {
      this.obsQueue.push({ beatId, item: avail[k] });
      this.obsSig.emit();
    });
    return avail.length;
  }

  /**
   * 第 i 步的可观察物要不要「停留窗口」：observe 只登记光点、不停，点了要等下一个步骤边界才播；
   * 光点后面紧跟动作手势（下一步就是手势点，或它是最后一步而节末还有手势）时，等手势本身就是窗口（例：S01.01），不另给；
   * 其余情况（光点在节中、或手势已经做过的节末）给窗口。?auto 调试不给。
   */
  needsObsWindow(steps, i, adv) {
    const s = steps[i];
    if (!s || s.t !== 'observe' || this.params.auto) return false;
    if (adv && !this.advanced) {
      const at = adv.at || null;
      if (at && at.step === i + 1 && !(Number.isInteger(at.sub) && at.sub > 0)) return false;
      if (!at && i === steps.length - 1) return false;
    }
    return true;
  }

  /**
   * 可观察物的停留窗口：亮出光点，等玩家看（字幕留在屏上，下方「继续」呼吸点表示在等）。
   * 点光点：立刻播那条观察，播完还剩光点就再等；点空白处：结束窗口往下走。
   * 自动续播：等 OBS_WIN 秒（看完一个、还剩光点再等 OBS_WIN_MORE 秒）自己往下走；关掉自动续播：等点按（就是句末本来要等的那一下）。
   * 窗口过后光点照旧留到本节结束，再点就在下一个步骤边界播。返回 false：没有可看的光点（都看过了），调用方照常等待。
   */
  async obsWindow(step) {
    this.obsShown = step;
    if (!this.registerObserve(step)) return false;
    const ui = this.ui, saved = this.phase;
    const win = new Signal();
    let what = null;
    const offs = [this.tapSig.on(() => { what = 'tap'; win.emit(); }), this.obsSig.on(() => { what = 'obs'; win.emit(); })];
    try {
      for (let n = 0; ui.glintsLeft(); n++) {
        what = null;
        ui.nextHint(true);
        this.setPhase('obswin', { n: ui.glintsLeft(), auto: !!this.auto });
        if (this.obsQueue.length) what = 'obs';                 // 亮出的瞬间就点了
        else if (this.auto) await this.flow.waitOr(n ? OBS_WIN_MORE : OBS_WIN, win);
        else await this.race(new Promise(r => win.once(r)));
        ui.nextHint(false);
        if (what !== 'obs') break;
        await this.drainObservations();
      }
    } finally {
      offs.forEach(f => f());
      ui.nextHint(false);
      if (this.phase === 'obswin') this.phase = saved;
    }
    return true;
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
  runClip(id, o) {
    const skip = new Signal();
    let canSkip = false;
    const off = this.tapSig.on(() => { if (canSkip) skip.emit(); });
    this.wait(1.0).then(() => { canSkip = true; }, () => {});
    if (this.params.auto) this.wait(0.8).then(() => skip.emit(), () => {});
    this.audio.choiceMode(true);
    const rec = { done: false };
    this.setPhase('clip', { clip: id });
    rec.promise = this.stage.clip.play(id, { skip, speed: this.params.speed || 1, fadeIn: o && o.fadeIn }).catch(() => {}).then(() => {
      rec.done = true; off(); this.audio.choiceMode(false);
    });
    return rec;
  }

  async doClip(step) {
    if (!this.assets.clip(step.clip)) { this.warnOnce('clip:' + step.clip, `高潮镜头缺失，跳过：${step.clip}`, true); return; }
    if (step.with) { this.pendingClip = { clip: step.clip, lineId: step.with }; return; }   // 下一句开始时一起播
    this.ui.clearSubs(); this.ui.shade(false);
    await this.clipReady(step.clip);
    const soft = this.stage.wakeIntoClip(CLIP_WAKE_FADE);
    this.audio.duck(true);
    try { await this.race(this.runClip(step.clip, soft ? { fadeIn: CLIP_WAKE_FADE } : null).promise); } finally { this.audio.duck(false); if (this.stage.drowsing()) this.stage.eyeOpen(true); }   // 镜头没能播放：从半睁眼睁开
  }

  /**
   * 高潮镜头开播前：缓冲还不够播完（慢网、玩家点得快）就先等一等，显示「入戏中」（超过 LOAD_HINT_MS 才出现），
   * 不让它播到一半卡住、被超时截断。缓冲够了（或 8 秒上限、或 2.5 秒没有新数据）就播。等待超过阈值记一条埋点 wait（带 clip）。
   * iOS 不等（见 IOS）。
   */
  async clipReady(id) {
    const meta = this.assets.clip(id), c = this.stage.clip;
    if (IOS || !meta || !meta.src || !c || !c.smart || !c.bufferFor) return;
    const ready = c.bufferFor(this.assets.url(meta.src));
    if (ready === true) return;
    const t0 = performance.now();
    this.ui.loading(true); this.loading = true;
    try { await this.race(ready); } finally { this.loading = false; this.ui.loading(false); }
    const ms = Math.round(performance.now() - t0);
    if (ms >= LOAD_HINT_MS) track('wait', { beat: this.beatId, scene: this.sceneN, ms, clip: id, pct: pctOf(this.beatId) });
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
    const card = ui.endCard({ title, kicker: (end && end.kicker) || S.meta.endingKicker || '寿宴前夜│待续', tokens: this.state.run.tokens, seen: this.state.meta.endings, total: S.endings.length || 4 });
    this.setPhase('endcard', { ending: end ? idx : null });
    setInGame(false);                    // 结局卡上不再计有效游玩时间
    await this.wait(1.4);
    if (end) {
      // 引语接回上一段，合成段落
      const paras = [];
      for (const p of textParas) { if (p.cont && paras.length) paras[paras.length - 1] += p.t; else paras.push(p.t); }
      for (const p of paras) { card.line(p); await this.wait(0.5); }
    } else if (fb.text) {
      // 缺省文字按换行分段（文档 12「收束缺省文字」是两屏）
      for (const p of String(fb.text).split('\n').filter(Boolean)) { card.line(p); await this.wait(0.5); }
    }
    await this.wait(0.8);
    card.foot();
    this.setPhase('endfoot', { ending: end ? idx : null });
  }

  // ================================================================ 调试/外部控制
  tap() { this.tapSig.emit(); }
  warnOnce(k, msg, quiet) { if (this.warned.has(k)) return; this.warned.add(k); (quiet ? console.info : console.warn)(LOG, msg); }
}
