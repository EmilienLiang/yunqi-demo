// 入口：读数据 → 建舞台/声音/界面/导演 → 标题页 → 开演。
// 调试参数：?beat=S01.03  ?auto=1&speed=8  ?choices=0101  ?mute=1  ?story=sample  ?manifest=placeholder  ?reset=1  ?fps=1  ?title=0
import { parseParams, Flow, Tweens, $, cnNum, clipBufferOn } from './util.js?v=202612030010-6107c4';
import { loadStory, loadManifest, Story, audit, reportAudit } from './data.js?v=202612030010-6107c4';
import { Assets } from './assets.js?v=202612030010-6107c4';
import { Stage } from './render/stage.js?v=202612030010-6107c4';
import { AudioEngine } from './audio/engine.js?v=202612030010-6107c4';
import { UI } from './ui/ui.js?v=202612030010-6107c4';
import { Input } from './ui/input.js?v=202612030010-6107c4';
import { GameState } from './game/state.js?v=202612030010-6107c4';
import { Director } from './game/director.js?v=202612030010-6107c4';
import { track, readTelemetry, initTelemetry, bindGame, setProgress, setPaused, setInGame, onPhase, telemetryDebug, gpuString, rtSummary, rtBuffer } from './game/telemetry.js?v=202612030010-6107c4';
import { buildProgress } from './game/progress.js?v=202612030010-6107c4';

const LOG = '[云绮传]';
// 封面引文（文档 12_游戏界面文案.md「封面」定稿）；剧情数据 meta.hook 有值时以数据为准
const DEFAULT_HOOK = [
  '我叫云绮，昨夜还是大晟的昭宁长公主',
  '睡前翻的话本里，有个同名的侯府假千金',
  '她给将军下药逼婚，新婚次日就该死在喜房里',
  '可今早一睁眼，我成了她',
];

// 加载分段打点（performance.mark，测加载时间用；不上报）：yq:boot 模块全部就绪开始执行、yq:data 剧情与素材清单到齐、yq:title 标题页出现
const mark = n => { try { performance.mark(n); } catch (e) { /* */ } };
const markMs = n => { try { const m = performance.getEntriesByName(n, 'mark')[0]; return m ? Math.round(m.startTime) : null; } catch (e) { return null; } };

async function boot() {
  mark('yq:boot');
  rtBuffer();
  const params = parseParams();
  if (params.reset) GameState.wipe();
  initTelemetry({ canvas: document.getElementById('gl') });    // 尽早：加载阶段的报错也记得到
  if (!window.YQThree) { document.body.innerHTML = '<p style="color:#eee;padding:2em">three-r170.js 没有加载。</p>'; return; }

  const [{ json: storyJson, url: storyUrl }, man] = await Promise.all([loadStory(params), loadManifest(params)]);
  mark('yq:data');
  const story = new Story(storyJson);
  const assets = new Assets(man.json, man.base);
  console.info(LOG, `剧情：${storyUrl}　素材清单：${man.url || '无'}`);
  reportAudit(audit(story, man.json));
  // 埋点的进度百分比：数据加载完一次算好（beat → pct）
  try {
    const vo = (man.json && man.json.vo) || {};
    const prog = buildProgress(storyJson, id => (vo[id] && vo[id].dur) || 0);
    if (prog.problems.length) console.warn(LOG, '进度百分比算不了（埋点里 pct 为空）：', prog.problems.join('；'));
    else setProgress(prog.pct);
  } catch (e) { /* 埋点不影响游戏 */ }

  const state = new GameState(story);
  const flow = new Flow();
  const tweens = new Tweens();
  const audio = new AudioEngine(assets, state.meta.settings);   // AudioContext 在首次点按时才创建
  if (params.mute) audio.setMuted(true);

  const stageEl = $('#stage');
  const stage = new Stage($('#gl'), { assets, tweens, audio });
  stage.chars.duoMode = params.duo; stage.chars.duoK = params.duoK; stage.chars.farMode = params.far;
  const ui = new UI(stageEl, { story, state, audio });
  ui.applySkin(assets);
  const input = new Input(stageEl);
  const director = new Director({ story, state, stage, audio, ui, input, assets, params, flow, tweens });
  bindGame({
    status: () => ({ beat: director.beatId, line: director.lineId || null, phase: director.loading ? 'loading' : director.phase }),
    auto: () => !!(director.auto || params.auto),
    sound: () => ({ muted: !!audio.muted, zero: ['music', 'voice', 'sfx'].filter(k => audio.settings[k] === 0) }),
  });
  director.phaseSig.on(onPhase);

  // ------------------------------------------------------------ 版式：手机全屏；宽屏居中 9:16，两侧铺虚化场景
  const backdrop = $('#backdrop');
  stage.onPlateChange = url => { if (url) backdrop.style.backgroundImage = `url("${url}")`; };
  function layout() {
    const vw = window.innerWidth, vh = window.innerHeight;
    let w = vw, h = vh, boxed = false;
    if (vw / vh > 0.62) { h = vh; w = Math.round(vh * 9 / 16); boxed = true; if (w > vw) { w = vw; h = Math.round(vw * 16 / 9); } }
    stageEl.style.width = w + 'px';
    stageEl.style.height = h + 'px';
    stageEl.classList.toggle('boxed', boxed);
    stage.resize(w, h);
    ui.setScale(w);
  }
  layout();
  window.addEventListener('resize', layout);
  window.addEventListener('orientationchange', () => setTimeout(layout, 300));

  // ------------------------------------------------------------ 环顾（拖动 / 陀螺仪）
  input.on('look', d => { if (!director.paused) stage.rig.dragBy(d.dx, d.dy); });
  input.on('lookend', () => stage.rig.dragEnd());
  input.on('gyro', g => stage.rig.setGyro(g.x, g.y));

  // ------------------------------------------------------------ 首次点按：解锁音频与视频
  const firstClip = Object.values(assets.m.clips || {})[0];
  let unlocked = false;
  const unlock = () => {
    if (unlocked) return;
    unlocked = true;
    audio.unlock();
    stage.chars.enableVideo();
    stage.clip.bless(firstClip ? assets.url(firstClip.src) : null);
    audio.kick();
  };
  const anyGesture = () => { unlock(); window.removeEventListener('click', anyGesture, true); window.removeEventListener('touchend', anyGesture, true); window.removeEventListener('keydown', anyGesture, true); };
  window.addEventListener('click', anyGesture, true);
  window.addEventListener('touchend', anyGesture, true);
  window.addEventListener('keydown', anyGesture, true);
  // 自动化测试里没有真实手势：允许视频静音播放（静音视频本来就允许自动播放）
  if (params.auto || params.beat || params.title === '0') stage.chars.enableVideo();

  // ------------------------------------------------------------ 暂停（菜单/面板打开时）
  ui.on('pause', on => {
    director.paused = on;
    flow.paused = on;
    if (on) audio.pauseAll(); else audio.resumeAll();
    setPaused(on);
  });
  ui.on('auto', v => { director.auto = v; track('setting', { k: 'auto', v }); });
  ui.on('vol', ({ k, v }) => track('setting', { k, v }));     // 某一路音量拖到 0、或从 0 拖回来
  ui.on('tokenbox', () => track('tokenbox'));
  ui.on('chapter', n => {
    state.enterScene(n);
    director.presetIdx = director.preset.length;
    director.start(story.scene(n).start);
  });
  ui.on('again', () => {
    track('replay');
    setInGame(true);
    state.newRun();
    ui.hideEnd();
    director.sceneN = null; director.plateId = null;
    director.start(story.start, { opening: true });
  });
  ui.on('title', () => toTitle());

  // ------------------------------------------------------------ 主循环
  const fpsEl = params.fps ? Object.assign(document.createElement('div'), { id: 'fps' }) : null;
  if (fpsEl) $('#ui').appendChild(fpsEl);
  let last = performance.now(), frames = 0, fpsT = 0, fps = 0;
  function loop(now) {
    const dtReal = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    const dtGame = director.paused ? 0 : dtReal * params.speed;
    tweens.update(dtGame);
    flow.update(dtGame);
    director.update(dtGame);
    stage.voiceLevel = audio.voiceLevel();
    stage.frame(dtReal);
    ui.updateGlints((x, y) => stage.plateToScreen(x, y));
    if (fpsEl) {
      frames++; fpsT += dtReal;
      if (fpsT > 0.5) { fps = frames / fpsT; frames = 0; fpsT = 0; const i = stage.info(); fpsEl.textContent = `${fps.toFixed(0)} fps  dpr ${i.dpr}\ntex ${i.textures} geo ${i.geometries} vid ${i.videos}\n${director.phase} ${director.beatId || ''}`; }
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  // ------------------------------------------------------------ 标题页
  let titleShown = false, prefetchTimer = 0;
  async function toTitle() {
    setInGame(false);
    flow.abort();
    director.cleanupTransient();
    director.setPhase('title');
    director.sceneN = null; director.plateId = null;
    ui.showSeal(false);
    ui.clearSubs(); ui.shade(false);
    audio.stopVoices();
    stage.chars.clear(false);
    stage.hand.set(null); stage.hand.dk.v = 0; stage.mirror.set(null);
    // 标题背景：开场机位，深景深 + 尘埃，镜头缓慢游移
    const b0 = story.beat(story.meta.titleBeat || story.start);
    const plateId = story.meta.titlePlate || (b0 ? story.resolveBg(b0.bg, {}) : null);
    stage.setOwner('title');
    // 标题主视觉：manifest.ui.title_key（竖版 3:4）优先，否则用开场机位虚化
    const U = assets.m.ui || {};
    const raw = v => (v && typeof v === 'object' ? v.src : v) || null;   // manifest 里的相对路径（Assets 会自己拼目录）
    const key = raw(U.title_key);
    if (key) {
      const tm = U.title_key_meta || {};
      await stage.setPlateMeta({ src: key, w: tm.w || 2160, h: tm.h || 2880, lights: tm.lights || [], fx: [], thumb: raw(U.title_key_thumb) }, 'title');
      stage.setDof(0.12);
      stage.fxs.bgDimTarget = 1;
    } else {
      if (plateId) await stage.setPlate(plateId, { fx: false });
      stage.setDof(0.7);
      stage.fxs.bgDimTarget = 0.82;
    }
    stage.fx.setSet(key ? ['dust', 'candle_glow'] : ['dust', 'embers']);
    stage.setGrade((assets.plate(plateId) || {}).grade || 'warm', 0);
    stage.fxs.vignetteOverride = 0.4;
    // 从开场半睁眼（或闭眼）中途回标题：眼睑、虚焦、曝光复原，封面主视觉不被眼睑挡住
    tweens.kill(stage.fxs, ['lid', 'defocus', 'exposure']);
    Object.assign(stage.fxs, { lid: 0, defocus: 0, exposure: 1 });
    stage.rig.reset();
    // 极轻的镜头推移：慢慢推近、略向右摇
    stage.rig.setLook([-0.18, 0], 0.01);
    stage.rig.setLook([0.2, 0.06], 28);
    stage.rig.move({ move: 'push', amt: 0.4, dur: 28 });
    stage.fadeTo(0, 2.2);
    audio.setAmb((assets.plate(plateId) || {}).amb || 'room_quiet');
    if (story.meta.titleMusic) audio.music(story.meta.titleMusic);
    const run = state.hasSave ? state.run : null;
    const sc = run ? story.sceneOfBeat(run.beat) : null;
    const titleP = ui.title({
      logo: assets.ui('title_logo'),
      hook: story.meta.hook || DEFAULT_HOOK,
      // 封面题签（时间地点），没有就不显示
      caption: (story.raw.cover && typeof story.raw.cover.caption === 'string' && story.raw.cover.caption.trim()) || null,
      save: sc ? `续　第${cnNum(sc.n)}场　${sc.title}` : null,
      credit: story.meta.credit || '',
    }, unlock);
    // 标题页可以点了：第一次带首屏用时（从开始打开页面算起）
    // 显卡串只在第一次带（用游戏已有的 WebGL 上下文取，不另建）
    if (!titleShown) mark('yq:title');
    // 第一次：带首屏分解——boot 模块全部就绪、data 剧情与素材清单到齐、shown 标题页出现（都是从打开页面算起的毫秒），
    // 以及封面出现前的请求汇总 rq / rd / rb / rc（见 telemetry.js rtSummary）
    // cb：高潮镜头缓冲策略开关是否打开（1 / 0，见 util.js clipBufferOn）
    track('title', titleShown ? { again: 1 } : Object.assign({ loadMs: Math.round(performance.now()), gpu: gpuString(stage.renderer.getContext()), boot: markMs('yq:boot'), data: markMs('yq:data'), shown: markMs('yq:title'), cb: clipBufferOn() ? 1 : 0 }, rtSummary()));
    titleShown = true;
    // 封面停留期间先下「将要进入的那一节」的素材（只这一节，约 2MB，不下整场）：有存档时是存档所在那一节。
    // 等 1.5 秒再开始，让封面自己的标题字和皮肤图先下完；这期间已经点进去了就不下（导演自己会等这一节）
    const target = run ? state.resolveEntry(run.beat, run.selected) : story.start;
    const tb = story.beat(target);
    clearTimeout(prefetchTimer);
    if (tb) prefetchTimer = setTimeout(() => { if (director.phase === 'title') assets.preloadBeat(story, tb.scene, target, run ? run.selected : {}); }, 1500);
    const choice = await titleP;
    stage.fxs.vignetteOverride = null;
    stage.fxs.bgDimTarget = 1;
    stage.rig.reset();
    await stage.fadeTo(1, 1.0);
    stage.fx.setSet([]);
    setInGame(true);
    if (choice === 'new' || !run) {
      state.newRun();
      track('start', { resume: false });
      director.start(story.start, { opening: true });
    } else {
      track('start', { resume: true, beat: run.beat });
      director.start(run.beat, {});
    }
  }

  // ------------------------------------------------------------ 调试句柄
  window.__game = {
    get beat() { return director.beatId; },
    get phase() { return director.phase; },
    get step() { return director.stepIndex; },
    get selected() { return { ...(state.run ? state.run.selected : {}) }; },
    get tokens() { return [...(state.run ? state.run.tokens : [])]; },
    get events() { return director.events.slice(); },
    get state() { return state; },
    story, stage, audio, director, assets, ui, params,
    jump(id) { if (!story.beat(id)) return false; if (!state.run) state.newRun(); director.start(id, {}); return true; },
    choose(i) { if (director.choiceCtrl) { director.choiceCtrl.pick(i); return true; } return false; },
    advance() { if (director.forceAdvance && director.phase === 'advance') { director.forceAdvance(); return true; } return false; },
    tap() { director.tap(); },
    observe(i) { const g = ui.glintItems && ui.glintItems[i]; if (g) { g.b.click(); return true; } return false; },
    setSpeed(s) { params.speed = s; },
    pause(on) { ui.emit('pause', on); },
    openSheet(k) { ui.openSheet(k); },
    closeSheet() { ui.closeSheet(); },
    menu(on) { ui.toggleMenu(on); },
    toTitle,
    info() { return stage.info(); },
    telemetry: readTelemetry,
    telemetryDebug,
    waitPhase(name, timeout = 30000) {
      return new Promise((res, rej) => {
        if (director.phase === name) return res(director.phase);
        const off = director.phaseSig.on(ev => { if (ev.phase === name) { off(); clearTimeout(t); res(ev); } });
        const t = setTimeout(() => { off(); rej(new Error('timeout waiting ' + name + ', now ' + director.phase)); }, timeout);
      });
    },
  };

  // ------------------------------------------------------------ 开始
  const skipTitle = params.beat || params.auto || params.title === '0';
  if (skipTitle) {
    if (!state.run || params.beat || params.auto) state.newRun();
    setInGame(true);
    track('start', { debug: true, beat: params.beat || null, gpu: gpuString(stage.renderer.getContext()) });
    stage.fxs.fade = 1;
    if (params.presel) {
      [...story.choices.keys()].forEach((id, i) => {
        const d = params.presel[i];
        if (d == null) return;
        const opt = story.choices.get(id).opts[+d];
        if (!opt) return;
        state.run.selected[id] = +d;
        if (opt.flag) state.run.tokens.push(opt.flag);
      });
      state.persist();
    }
    const startId = params.beat && story.beat(params.beat) ? params.beat : story.start;
    director.start(startId, { opening: startId === story.start });
  } else {
    stage.fxs.fade = 1;
    toTitle();
  }
}

boot().catch(e => {
  console.error(LOG, '启动失败', e);
  try { track('error', { msg: '启动失败：' + ((e && e.message) || String(e)).slice(0, 300), src: 'boot', stack: e && e.stack ? String(e.stack).slice(0, 500) : null }); } catch (err) { /* */ }
  const p = document.createElement('p');
  p.style.cssText = 'position:fixed;left:0;right:0;top:40%;text-align:center;color:#EFE6D4;font-family:serif;letter-spacing:.2em';
  p.textContent = '加载失败，请刷新重试';
  document.body.appendChild(p);
});
