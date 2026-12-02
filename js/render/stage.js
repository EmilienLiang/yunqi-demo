// 舞台：把各层组装进两个场景（背景 / 前景），按镜头参数做分层视差，交给后期合成。
//   背景场景：底图 → 环境光效（辉光、窗光尘埃）→ 后层粒子
//   前景场景：角色（含阴影）→ 前层粒子 → 第一人称的手 → 镜中倒影 → 高潮镜头
import { clamp, damp, ease } from '../util.js?v=202612030010-6107c4';
import { Post } from './post.js?v=202612030010-6107c4';
import { CameraRig } from './camera.js?v=202612030010-6107c4';
import { PlateLayer } from './plate.js?v=202612030010-6107c4';
import { FxSystem } from './particles.js?v=202612030010-6107c4';
import { CharacterLayer, SHOE_H, SHOE_MARGIN, SHOE_SHIFT_MAX } from './characters.js?v=202612030010-6107c4';
import { HandLayer, MirrorLayer, ClipLayer } from './overlays.js?v=202612030010-6107c4';
import { GRADES, getGrade, approachGrade, cloneGrade } from './grades.js?v=202612030010-6107c4';
import { VideoBudget } from '../assets.js?v=202612030010-6107c4';
const T = window.YQThree;

// ---------------------------------------------------------------- 开场半睁眼
// 第 1 场 eye_open 的闭眼段（前两句画外音期间；全游戏只此一处）：不是全黑，而是刚醒、眼睛勉强睁开一条缝——
// 喜房糊成一团团暖色的光、偏暗；眼睑缓慢起伏，隔几秒沉一下再抬起、眨一下。接睁眼镜头 hero_open（它开头就是虚焦光斑）时交叉淡入。
// 强度三档，缺省 mid；window.YQ_DROWSE = 'light' / 'heavy' 可临时换（对比用）。
//   lid 这一档的眼缝（1 = 全闭）；exposure 曝光；warm 暖色光斑的程度（post.js uWarm）
export const DROWSE = {
  light: { lid: 0.66, exposure: 0.95, warm: 0.8 },
  mid: { lid: 0.74, exposure: 0.82, warm: 0.9 },
  heavy: { lid: 0.82, exposure: 0.7, warm: 1 },
};
// 共同的：全量虚焦但模糊半径小（还认得出灯火）、眼缝上移到画面中部（灯、烛台、双喜在缝里）、暗角减弱（眼睑本身已经压暗四周）
const DROWSE_LOOK = { defocus: 1, blurR: 1.7, lidY: 0.16, vigK: 0.35 };
// 眼睑「合上的程度」关键帧 [秒, c]：c = 0 是这一档的缝，1 是全闭，负数是比缝再睁开一点。先慢慢睁开一条缝，
// 想再睁大些、沉下去、又抬起来、眨一下；之后每 6 秒一轮（自动续播关着、停在一句上时一直这样）
const DROWSE_IN = [[0, 0.97], [1.1, 0.04], [2.0, -0.1], [2.6, 0.72], [3.0, 0.78], [4.1, -0.12], [4.9, 0], [5.05, 1], [5.4, -0.06]];
const DROWSE_LOOP = [[0, -0.06], [2.3, 0.14], [2.85, 0.75], [3.3, 0.8], [4.4, -0.1], [5.5, 0], [5.65, 1], [6.0, -0.06]];
const DROWSE_KEYS = ['lid', 'defocus', 'exposure', 'lidY', 'blurR', 'vigK', 'warm'];
function keyAt(keys, t) {
  for (let i = 1; i < keys.length; i++) {
    if (t > keys[i][0]) continue;
    const [t0, v0] = keys[i - 1], [t1, v1] = keys[i], k = (t - t0) / Math.max(1e-6, t1 - t0);
    return v0 + (v1 - v0) * (0.5 - 0.5 * Math.cos(Math.PI * k));
  }
  return keys[keys.length - 1][1];
}

export class Stage {
  constructor(canvas, { assets, tweens, audio }) {
    this.canvas = canvas;
    this.assets = assets;
    this.tw = tweens;
    this.audio = audio;
    const r = this.renderer = new T.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    r.autoClear = false;
    r.outputColorSpace = T.LinearSRGBColorSpace;
    r.toneMapping = T.NoToneMapping;
    this.camera = new T.OrthographicCamera(-0.28, 0.28, 0.5, -0.5, -10, 10);
    this.camera.position.z = 5;
    this.bgScene = new T.Scene();
    this.fgScene = new T.Scene();
    const G = (scene) => { const g = new T.Group(); scene.add(g); return g; };
    this.gPlate = G(this.bgScene);
    this.gBackFx = G(this.bgScene);
    this.gChar = G(this.fgScene);
    this.gFrontFx = G(this.fgScene);
    this.gHand = G(this.fgScene);
    this.gMirror = G(this.fgScene);
    this.gScreenFx = G(this.fgScene);
    this.gScreen = G(this.fgScene);

    this.plate = new PlateLayer(this.gPlate);
    this.fx = new FxSystem(this.gBackFx, this.gFrontFx, 0.8, { screen: this.gScreenFx, stage: this });
    this.budget = new VideoBudget(2);
    this.chars = new CharacterLayer(this.gChar, { assets, tweens, budget: this.budget });
    this.hand = new HandLayer(this.gHand, { assets, tweens });
    this.mirror = new MirrorLayer(this.gMirror, { assets, tweens });
    this.clip = new ClipLayer(this.gScreen, { assets, tweens, audio });
    this.rig = new CameraRig(tweens);
    this.post = new Post(r);

    // 画面状态（大多由导演补间）
    this.fxs = {
      dof: 0, dofTarget: 0, bgDim: 1, bgDimTarget: 1, defocus: 0, lid: 0, fade: 1,
      letterbox: 0, vignetteAdd: 0, vignetteAddTarget: 0, vignetteOverride: null, exposure: 1,
      grain: 0, satMul: 1, satMulTarget: 1, haze: 0, hazeTarget: 0, bgLift: 0, bgLiftTarget: 0,
      // 开场半睁眼（drowse）用：眼缝上移、模糊半径、暗角倍数；其余时候为缺省值，不起作用
      lidY: 0, blurR: 0, vigK: 1, warm: 0,
    };
    this.grade = cloneGrade(GRADES.neutral);
    this.gradeTarget = GRADES.neutral;
    this.gradeRate = 2.5;
    this.plateId = null;
    this.time = 0;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.frameTimes = [];
    this.adaptCooldown = 3;
    this.voiceLevel = 0;
    this.onPlateChange = null;
    this.lost = false;
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.lost = true; console.warn('[云绮传] WebGL 上下文丢失'); });
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; });
  }

  resize(w, h) {
    this.cssW = w; this.cssH = h;
    this.aspect = w / h;
    const r = this.renderer;
    r.setPixelRatio(this.dpr);
    r.setSize(w, h, false);
    const pw = Math.round(w * this.dpr), ph = Math.round(h * this.dpr);
    this.post.setSize(pw, ph, this.dpr);
    const a = this.aspect;
    Object.assign(this.camera, { left: -a / 2, right: a / 2, top: 0.5, bottom: -0.5 });
    this.camera.updateProjectionMatrix();
    for (const L of [this.chars, this.hand, this.mirror, this.clip]) L.aspect = a;
    this.chars.relayout();
  }

  /** 设置资源归属（按场释放用） */
  setOwner(owner) { this.chars.owner = owner; this.hand.owner = owner; this.mirror.owner = owner; }

  /** 换底图。crossfade 秒数（0 = 立即） */
  async setPlate(id, { crossfade = 0, fx = true } = {}) {
    const meta = this.assets.plate(id);
    let tex = null;
    if (meta && meta.src) tex = await this.assets.texture(meta.src, this.chars.owner);
    if (!meta) console.info('[云绮传] 缺底图，用暗色兜底：', id);
    this.plate.set(meta, tex, crossfade);
    this.plateId = id;
    this.plateLum = tex && tex.userData.lum != null ? tex.userData.lum : 0.3;
    this.plateMean = tex && tex.userData.mean ? tex.userData.mean : null;
    this.chars.eyeline = meta && meta.eyeline != null ? meta.eyeline : null;
    this.chars.ground = meta && meta.ground != null ? meta.ground : null;
    this.chars.relayout();
    this.fx.areaW = this.plate.width;
    if (fx) this.fx.setSet(meta ? meta.fx || [] : []);
    if (meta && meta.grade) this.setGrade(meta.grade, crossfade > 0 ? 1.2 : 0);
    if (this.onPlateChange) this.onPlateChange(meta ? this.assets.url(meta.thumb || meta.src) : null);
    return meta;
  }

  /** 直接用一份底图描述（标题主视觉等不在 plates 里的图） */
  async setPlateMeta(meta, id = 'custom') {
    const tex = meta && meta.src ? await this.assets.texture(meta.src, this.chars.owner) : null;
    this.plate.set(meta, tex, 0);
    this.plateId = id;
    this.chars.eyeline = null;
    this.chars.ground = null;
    this.fx.areaW = this.plate.width;
    if (this.onPlateChange) this.onPlateChange(meta ? this.assets.url(meta.thumb || meta.src) : null);
  }

  setGrade(name, dur = 1.5) {
    this.gradeTarget = getGrade(name);
    if (dur <= 0) this.grade = cloneGrade(this.gradeTarget);
    this.gradeRate = dur <= 0 ? 100 : 2.6 / Math.max(0.2, dur);
  }

  /** 景深：focus = 'char' | 'bg' | 'soft' | 'none' */
  setDof(v) { this.fxs.dofTarget = v; }
  setLetterbox(on, dur = 0.9) { return this.tw.to(this.fxs, { letterbox: on ? 0.072 : 0 }, dur, ease.inOutCubic); }

  // ---------------------------------------------------------------- 转场
  /** 眨眼：上下眼睑合拢 → 回调（换机位）→ 睁开。约 0.5 秒 */
  async blink(swap, flow) {
    if (this.drowseSt) this.clearDrowse();
    await this.tw.to(this.fxs, { lid: 1 }, 0.17, ease.inCubic);
    if (swap) await swap();
    if (flow) await flow.wait(0.07);
    await this.tw.to(this.fxs, { lid: 0 }, 0.3, ease.outCubic);
  }

  /** 睁眼：由黑到虚到实；long=false 用于换场题卡之后的短版本 */
  async eyeOpen(long = true) {
    const f = this.fxs;
    if (this.drowseSt) {
      // 从开场半睁眼接着睁开（没有睁眼镜头时）：再沉一下，慢慢睁开，虚焦、暖色、眼缝位置一起退
      this.drowseSt = null; this.clipSoft = null;
      this.tw.to(f, { lidY: 0, warm: 0, vigK: 1 }, 2.2, ease.inOutSine);
      await this.tw.to(f, { lid: Math.min(0.92, f.lid + 0.12) }, 0.35, ease.inSine);
      this.tw.to(f, { defocus: 0 }, 2.0, ease.inOutSine).then(() => { if (!this.drowseSt && f.defocus < 0.01) f.blurR = 0; });
      this.tw.to(f, { exposure: 1 }, 1.4, ease.inOutSine);
      await this.tw.to(f, { lid: 0 }, 1.3, ease.outCubic);
      return;
    }
    f.fade = 0; f.lid = 1; f.defocus = 1; f.exposure = 0.35;
    if (long) {
      this.tw.to(f, { exposure: 0.8 }, 1.0, ease.inOutSine);
      await this.tw.to(f, { lid: 0.5 }, 1.0, ease.inOutSine);
      await this.tw.to(f, { lid: 0.82 }, 0.24, ease.inSine);       // 又沉了一下
      this.tw.to(f, { defocus: 0 }, 2.0, ease.inOutSine);
      this.tw.to(f, { exposure: 1 }, 1.4, ease.inOutSine);
      await this.tw.to(f, { lid: 0 }, 1.1, ease.outCubic);
    } else {
      this.tw.to(f, { defocus: 0 }, 1.3, ease.inOutSine);
      this.tw.to(f, { exposure: 1 }, 1.0, ease.inOutSine);
      await this.tw.to(f, { lid: 0 }, 0.9, ease.outCubic);
    }
  }
  fadeTo(v, dur = 0.6) { return this.tw.to(this.fxs, { fade: v }, dur, ease.inOutSine); }

  /** 开场半睁眼开始（第 1 场 eye_open 的闭眼段）：从全闭慢慢睁开一条缝，之后眼睑缓慢起伏，直到睁眼镜头或睁眼 */
  drowse(level) {
    const L = DROWSE[level] || DROWSE.mid;
    this.tw.kill(this.fxs, DROWSE_KEYS);
    this.clipSoft = null;
    this.drowseSt = { t: 0, L };
    Object.assign(this.fxs, DROWSE_LOOK, { fade: 0, lid: 1, exposure: L.exposure, warm: L.warm });
  }
  drowsing() { return !!this.drowseSt; }
  drowseStep(dt) {
    const d = this.drowseSt, L = d.L, f = this.fxs;
    d.t += dt;
    const t = d.t, t0 = DROWSE_IN[DROWSE_IN.length - 1][0];
    let c = t < t0 ? keyAt(DROWSE_IN, t) : keyAt(DROWSE_LOOP, (t - t0) % DROWSE_LOOP[DROWSE_LOOP.length - 1][0]);
    c += 0.05 * Math.sin(t * Math.PI * 2 / 2.7);                       // 呼吸似的细微起伏
    f.lid = clamp(c >= 0 ? L.lid + (1 - L.lid) * c : L.lid + c * 0.5, 0, 1);
    f.blurR = DROWSE_LOOK.blurR + 0.7 * clamp(c, 0, 1);                   // 沉下去时更糊
    // 刚睁开那一下更暗；之后像烛火一样极轻地明暗
    f.exposure = L.exposure * (0.55 + 0.45 * clamp(t / 1.5, 0, 1)) * (1 + 0.035 * Math.sin(t * 4.7) * Math.sin(t * 1.9 + 0.7));
  }
  /** 半睁眼接睁眼镜头：导演在镜头开播前调用；镜头真正开播后（frame 里）眼睑等在镜头底下退掉。返回是否在半睁眼中 */
  wakeIntoClip(fadeIn = 1) {
    if (!this.drowseSt) return false;
    this.clipSoft = { seen: false, full: false, t: 0, fadeIn };
    return true;
  }
  wakeUnder(cs) {
    this.drowseSt = null;
    const f = this.fxs;
    // 暗角退到 0（镜头期间本来就没有暗角），睁开后交还普通镜头的规则，再把暗角倍数复原
    this.tw.to(f, { lid: 0, lidY: 0, defocus: 0, exposure: 1, warm: 0, vigK: 0 }, 0.9, ease.inOutSine, { delay: cs.fadeIn })
      .then(() => {
        cs.full = true;
        if (!this.drowseSt) { f.vigK = 1; if (f.defocus < 0.01) f.blurR = 0; }
      });
  }
  /** 立即退出半睁眼（中途跳走、回标题、镜头没能播放时）：眼缝位置、模糊半径、暗角、暖色复原；眼睑本身由调用方处理 */
  clearDrowse() {
    this.drowseSt = null; this.clipSoft = null;
    this.tw.kill(this.fxs, ['lidY', 'blurR', 'vigK', 'warm']);
    Object.assign(this.fxs, { lidY: 0, blurR: 0, vigK: 1, warm: 0 });
  }

  // ---------------------------------------------------------------- 坐标
  /** 底图归一化坐标 → 画布 CSS 像素 */
  plateToScreen(x, y) {
    const [lx, ly] = this.plate.toLocal(x, y);
    const v = this._v || (this._v = new T.Vector3());
    v.set(lx, ly, 0);
    this.gPlate.updateMatrixWorld();
    v.applyMatrix4(this.gPlate.matrixWorld);
    v.project(this.camera);
    return [(v.x * 0.5 + 0.5) * this.cssW, (0.5 - v.y * 0.5) * this.cssH];
  }

  /** 世界坐标（角色组内）→ 画布 CSS 像素 */
  charToScreen(x, y) {
    const v = this._v2 || (this._v2 = new T.Vector3());
    v.set(x, y, 0);
    this.gChar.updateMatrixWorld();
    v.applyMatrix4(this.gChar.matrixWorld);
    v.project(this.camera);
    return [(v.x * 0.5 + 0.5) * this.cssW, (0.5 - v.y * 0.5) * this.cssH];
  }

  // ---------------------------------------------------------------- 每帧
  layer(group, depth, o, F, clampPlate) {
    const s = 1 + (o.zoom - 1) * (1 + 0.35 * depth);
    const hx = Math.max(0, (this.plate.width * s - this.aspect) / 2 - 0.006);
    const hy = Math.max(0, (this.plate.height * s - 1) / 2 - 0.006);
    const k = 1 + 0.28 * depth;
    let x = F[0] * (1 - s) - o.lx * hx * k;
    let y = F[1] * (1 - s) - o.ly * hy * k;
    if (clampPlate) { x = clamp(x, -hx, hx); y = clamp(y, -hy, hy); }
    group.position.set(x, y, 0);
    group.scale.set(s, s, 1);
  }

  frame(dt) {
    if (this.lost) return;
    this.time += dt;
    this.adapt(dt);
    const f = this.fxs;
    if (this.drowseSt) this.drowseStep(dt);
    // 半睁眼接睁眼镜头：镜头真正开播（playing）时停住眼睑的起伏，镜头在半睁眼的样子底下交叉淡入（它开头本来就是虚焦光斑），
    // 淡入完成后眼睑再在镜头上睁开、虚焦与暖色退掉（wakeUnder），之后按普通镜头处理（cs.full）
    const cs = this.clipSoft;
    if (cs) {
      cs.t += dt;
      if (this.clip.playing) { if (!cs.seen) { cs.seen = true; this.wakeUnder(cs); } }
      else if (cs.seen || cs.t > 20) this.clipSoft = null;
    }
    f.dof = damp(f.dof, f.dofTarget, 2.2, dt);
    f.bgDim = damp(f.bgDim, f.bgDimTarget, 2.0, dt);
    f.vignetteAdd = damp(f.vignetteAdd, f.vignetteAddTarget, 2.0, dt);
    f.satMul = damp(f.satMul, f.satMulTarget, 1.5, dt);
    f.bgLift = damp(f.bgLift, f.bgLiftTarget, 1.6, dt);
    f.haze = damp(f.haze, f.hazeTarget, 0.8, dt);
    this.rig.haze = f.haze;
    approachGrade(this.grade, this.gradeTarget, Math.min(1, 1 - Math.exp(-dt * this.gradeRate)));

    // 推近的焦点：焦点角色的眼睛（世界坐标），否则画面中上部
    const fp = this.chars.focusPoint();
    if (fp) this.rig.setFocus(fp[0], fp[1]); else this.rig.setFocus(0, 0.1);
    const o = this.rig.update(dt);
    const F = [o.fx, o.fy];
    this.layer(this.gPlate, 0, o, F, true);
    this.gBackFx.position.copy(this.gPlate.position); this.gBackFx.scale.copy(this.gPlate.scale);
    this.layer(this.gChar, 1, o, F, false);
    this.layer(this.gFrontFx, 1.8, o, F, false);
    // 手：跟着身体，几乎不随环顾移动；镜：介于两者之间
    this.gHand.position.set(-o.lx * 0.012, -o.ly * 0.01, 0); this.gHand.scale.set(1, 1, 1);
    // 镜中倒影：是“我凑近镜子看”，跟视线走，不随环顾平移；只随推近略放大
    { const ms = 1 + (o.zoom - 1) * 0.5; this.gMirror.position.set(-o.lx * 0.01, -o.ly * 0.01, 0); this.gMirror.scale.set(ms, ms, 1); }
    this.camera.position.set(o.hx, o.hy, 5);
    this.camera.rotation.z = o.roll;
    this.guardFaces(o);
    this.guardBottoms(o);
    this.guardFeet(o, dt);

    // 主光（换算到角色组坐标）用于边缘光方向
    const kl = this.plate.keyLight();
    let key = null;
    if (kl) {
      const [lx, ly] = this.plate.toLocal(kl.x, kl.y);
      const wx = this.gPlate.position.x + lx * this.gPlate.scale.x, wy = this.gPlate.position.y + ly * this.gPlate.scale.y;
      key = { wx: (wx - this.gChar.position.x) / this.gChar.scale.x, wy: (wy - this.gChar.position.y) / this.gChar.scale.y, color: kl.color };
    }
    // 人物层基本不动：保留原图白平衡，只做提亮美化（见 grades.js）
    const bgp = this.bgGrade(this.grade, f);
    // 远景人物的空气透视：取背景（调色后）的平均色，略向亮处靠
    const pm = this.plateMean || [0.5, 0.5, 0.5];
    const haze = [0, 1, 2].map(i => Math.min(1, pm[i] * bgp.gain[i] * 0.75 + 0.25));
    const env = { grade: this.grade, key, voiceLevel: this.voiceLevel, rimMul: 1, charExposure: this.grade.charExposure, haze };
    this.plate.update(dt);
    this.fx.update(dt, this.fxAtten ?? 1);
    this.chars.update(dt, env);
    this.hand.update(dt, env);
    this.mirror.update(dt);
    this.clip.update(dt);

    const g = this.grade;
    // 数据里的 vignette 是情绪手段：映射整体减弱（≥0.9 的“闭眼黑场”保留原值）
    const vo = f.vignetteOverride;
    const vData = vo == null ? g.vignette : (vo >= 0.9 ? vo : Math.min(0.18, vo * 0.22));
    const vignette = clamp(vData + f.vignetteAdd, 0, 1.2) * f.vigK;
    // 高潮镜头在播：它本身就是这一刻的画面（开场的睁眼镜头也在其中），眼睑/虚焦/黑场/暗角都让位
    const clipOn = this.clip.playing && this.clip.anim.a > 0.01;
    // 开场半睁眼接镜头、到眼睛睁开之前：眼睑、虚焦、曝光、暖色、暗角照旧作用在整帧上（其余镜头仍是开播即让位）
    const soft = clipOn && this.clipSoft && !this.clipSoft.full;
    const defo = Math.min(1, f.defocus + f.haze * 0.16);
    // 焦点人物身后的局部压暗：背景越亮越需要（暗背景上本来就分得开）
    const bright = clamp((this.bgLumOut - 0.34) / 0.2, 0, 1);
    bgp.spots = this.chars.spots(dt).map(sp => {
      const [cx, cy] = this.charToScreen(sp.x, sp.y);
      const [rx] = this.charToScreen(sp.x + sp.rx, sp.y);
      const [, ry] = this.charToScreen(sp.x, sp.y - sp.ry);
      return { uv: [cx / this.cssW, 1 - cy / this.cssH, Math.abs(rx - cx) / this.cssW, Math.abs(ry - cy) / this.cssH], k: 0.14 * sp.k * bright };
    });
    // 亮底图上泛光和光效都收一点（不然整片发白发雾）
    const bloomK = 1 - 0.45 * clamp((this.bgLumOut - 0.45) / 0.22, 0, 1);
    this.fxAtten = 1 - 0.5 * clamp((this.bgLumOut - 0.4) / 0.25, 0, 1);
    this.post.render(this.bgScene, this.fgScene, this.camera, {
      bg: bgp,
      // 泛光阈值整体抬高：留给烛火、灯这些真正的高光，白衣服不发虚
      dof: f.dof, bgDim: f.bgDim, defocus: soft ? defo : clipOn ? 0 : defo, bloom: g.bloom * (1 + f.haze * 0.3) * bloomK, threshold: g.threshold,
      exposure: soft || !clipOn ? f.exposure : 1, grain: f.grain,
      vignette: soft || !clipOn ? vignette : 0, letterbox: f.letterbox,
      lid: clipOn && !soft ? f.lid * (1 - this.clip.anim.a) : f.lid, lidY: f.lidY, blurR: f.blurR, warm: clipOn && !soft ? f.warm * (1 - this.clip.anim.a) : f.warm, fade: clipOn ? f.fade * (1 - this.clip.anim.a) : f.fade,
      time: this.time, aspect: this.aspect, grade: g, satMul: f.satMul, bloomFromMain: this.clip.playing,
    });
  }

  /**
   * 两人同框的“脸不出画”保护：镜头推近或环顾时，人物层以焦点为中心放大/平移，可能把同框的另一个人的脸推出画面
   * （例：S12.06 推近后，L 位的穗禾半张脸出了左边缘）。这里按当前帧的镜头算出每张脸（眼睛左右各 FACE_HALF 个图宽，
   * 只算脸本身、不算鬓发发饰）在屏幕上的左右范围；有一张要出画（离边缘不足 2% 画宽），就把人物层整体往回带，
   * 两张脸都放不下时取两边的折中。随镜头连续变化，不跳变；两人及以上同场时生效（含“中景 + 远景”），单独的远景全身人物也生效；
   * 单独的中景/近景不参与（单人近景另有站位时的保护）。
   */
  guardFaces(o) {
    this.faceGuard = 0;
    const L = this.chars;
    const vis = [...L.actors.values()].filter(a => !a.leaving && a.ready && a.anim.alpha >= 0.05);
    // 两人及以上同场（含“中景 + 远景”）；单独一个远景全身人物也要（头部对齐后人物大，环顾、推近时脸容易出画）
    if (!L.duo && vis.length < 2 && !vis.some(a => a.full)) return;
    const FACE_HALF = 0.085, g = this.gChar, a2 = this.aspect / 2, m = 0.02 * this.aspect;
    const cs = Math.cos(o.roll), sn = Math.sin(o.roll);
    const vx = (x, y) => cs * (g.position.x + g.scale.x * x - o.hx) + sn * (g.position.y + g.scale.y * y - o.hy);
    let lo = -Infinity, hi = Infinity, any = false;
    for (const a of L.actors.values()) {
      if (a.leaving || !a.ready || a.anim.alpha < 0.05) continue;
      const p = a.pos, e = a.eye || [0.5, 0.22];
      const sc = a.anim.scale * (0.95 + 0.07 * a.anim.front);
      const W = p.W * sc, cx = p.x + a.anim.ox + (e[0] - 0.5) * W, cy = p.y + (0.5 - e[1]) * p.H;
      const l = vx(cx - FACE_HALF * W, cy), r = vx(cx + FACE_HALF * W, cy);
      lo = Math.max(lo, (-a2 + m) - l);        // 需要右移至少这么多，左边才不出画
      hi = Math.min(hi, (a2 - m) - r);         // 最多能右移这么多，右边才不出画
      any = true;
    }
    if (!any) return;
    let dx = 0;
    if (lo > hi) dx = (lo + hi) / 2;           // 两张脸放不下：两边折中
    else if (lo > 0) dx = lo;
    else if (hi < 0) dx = hi;
    if (dx !== 0) { g.position.x += dx / cs; this.faceGuard = dx; }
  }

  /**
   * 全身远景的脚：按当前帧的镜头算出鞋底在屏幕上的位置（不含上一帧的挪动量）。head 方式下鞋子露在下缘附近
   * （鞋底高于“下缘 - 鞋高 - 余量”、且离下缘不超过 SHOE_SHIFT_MAX）时，一律往下挪到整只出画；ground 方式不挪。
   * 挪动量平滑跟随（约 0.15 秒），镜头推近、环顾时连续变化；脚在不在画内也据此决定画不画接地阴影。
   */
  guardFeet(o, dt) {
    const g = this.gChar, edge = -0.5;
    const cs = Math.cos(o.roll);
    for (const a of this.chars.actors.values()) {
      if (!a.full || !a.footFit) { a.shoeNudge = 0; a.feetOnScreen = false; continue; }
      const sole = g.position.y + g.scale.y * (a.footFit.footY + a.anim.oy) - o.hy;    // 屏幕坐标（滚转很小，忽略）
      const sh = SHOE_H * a.pos.H * g.scale.y;
      const lo = edge - sh - SHOE_MARGIN;
      let want = 0;
      if (a.footFit.mode !== 'ground' && sole > lo && sole - lo <= SHOE_SHIFT_MAX) want = lo - sole;   // 往下挪到整只出画
      a.shoeScreen = (a.shoeScreen || 0) + (want - (a.shoeScreen || 0)) * (1 - Math.exp(-dt * 7));
      a.shoeNudge = a.shoeScreen / (g.scale.y * cs);
      a.feetOnScreen = sole + a.shoeScreen > edge + 0.002;
    }
  }

  /**
   * 底边保护 + 底部渐隐程度。
   * 1. 应当被屏幕下缘裁切的人物（单人中景/近景、“底边为锚”的同框）：站位时已留 BOTTOM_MARGIN 的静态余量；
   *    玩家拖动环顾 / 陀螺仪把镜头压得很低、又推近时，余量可能不够——这里按当前帧的镜头（层位移、手持、滚转）精确算出
   *    这些人物底边在屏幕上的最高点，超过“屏幕下缘以下 0.4%”就把人物层整体压低到刚好不露（只压低不抬高，随镜头连续变化）。
   * 2. 每个人物的 exposeK（0..1）：底边可见部分在屏幕上的最高点从下缘以下 0.4% 到下缘以上 5% 之间连续过渡；
   *    人物着色器据此启用底部渐隐（0 = 一直实到屏幕下缘）。
   */
  guardBottoms(o) {
    const g = this.gChar, a2 = this.aspect / 2, lim = -0.5 - 0.004;
    const cs = Math.cos(o.roll), sn = Math.sin(o.roll);
    // 角色组坐标 → 镜头坐标（屏幕：x ∈ [-a/2, a/2]，y ∈ [-0.5, 0.5]）
    const view = (x, y) => { const wx = g.position.x + g.scale.x * x - o.hx, wy = g.position.y + g.scale.y * y - o.hy; return [cs * wx + sn * wy, -sn * wx + cs * wy]; };
    // 底边（一条水平线段）在屏幕宽度范围内的最高点；整段都在屏幕左右以外时返回 null
    const top = a => {
      const sc = a.anim.scale * (this.chars.duo && a.dist !== 'far' ? 0.95 + 0.07 * a.anim.front : 1);
      const cx = a.pos.x + a.anim.ox, hw = a.pos.W * sc / 2, by = a.bottomY();
      const [x1, y1] = view(cx - hw, by), [x2, y2] = view(cx + hw, by);
      const lo = Math.max(-a2, Math.min(x1, x2)), hi = Math.min(a2, Math.max(x1, x2));
      if (lo > hi) return null;
      const at = x => (x2 === x1 ? y1 : y1 + (y2 - y1) * (x - x1) / (x2 - x1));
      return Math.max(at(lo), at(hi));
    };
    let worst = -Infinity;
    for (const a of this.chars.actors.values()) {
      if (!a.cover || a.leaving || !a.ready || a.anim.alpha < 0.01) continue;
      const t = top(a);
      if (t != null && t > worst) worst = t;
    }
    this.bottomGuard = worst > lim ? (worst - lim) / cs : 0;
    if (this.bottomGuard > 0) g.position.y -= this.bottomGuard;
    for (const a of this.chars.actors.values()) {
      const t = top(a);
      a.exposeK = t == null ? 0 : Math.min(1, Math.max(0, (t - lim) / (0.05 + 0.004)));
      a.exposeK = a.exposeK * a.exposeK * (3 - 2 * a.exposeK);
    }
  }

  /**
   * 背景层调色参数：自动曝光（向预设的目标亮度靠，只提不过曝）× 白平衡中和（底图偏橙时往中性拉一部分）
   * × 预设的轻微色温倾向；人物在场时再略提亮、降一点对比（f.bgLift，由导演按在场与否设置）。
   */
  bgGrade(g, f) {
    const lum = this.plateLum ?? 0.35, mean = this.plateMean;
    const target = g.bgTarget ?? 0.42;
    const ae = Math.min(1.55, Math.max(0.92, Math.sqrt(target / Math.max(0.04, lum))));
    let wb = [1, 1, 1];
    if (mean) {
      const m = (mean[0] + mean[1] + mean[2]) / 3 || 1;
      wb = mean.map(v => Math.min(1.1, Math.max(0.92, 1 + ((m / Math.max(0.02, v)) - 1) * 0.28)));
      const wl = 0.2126 * wb[0] + 0.7152 * wb[1] + 0.0722 * wb[2];
      wb = wb.map(v => v / wl);
    }
    const lift = f.bgLift;
    const k = (g.bgExposure ?? 1) * ae * (1 + 0.05 * lift);
    const o = this._bg || (this._bg = { gain: [1, 1, 1] });
    for (let i = 0; i < 3; i++) o.gain[i] = k * wb[i] * g.bgTemp[i];
    o.sat = (g.bgSat ?? 1) * (f.satMul ?? 1);
    o.contrast = (g.bgContrast ?? 1) * (1 - 0.05 * lift);
    o.lift = (g.bgLift ?? 0.02) + 0.02 * lift;
    o.night = g.night || 0;
    // 调色后背景的平均亮度（估计）：光效、泛光、人物身后压暗按它自适应
    this.bgLumOut = Math.min(1, lum * k * (0.2126 * wb[0] * g.bgTemp[0] + 0.7152 * wb[1] * g.bgTemp[1] + 0.0722 * wb[2] * g.bgTemp[2]));
    return o;
  }

  /** 自适应分辨率：持续掉帧就降低渲染倍率（只降不升，避免来回抖） */
  adapt(dt) {
    this.adaptCooldown -= dt;
    this.frameTimes.push(dt);
    if (this.frameTimes.length > 90) this.frameTimes.shift();
    if (this.adaptCooldown > 0 || this.frameTimes.length < 90) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    if (avg > 0.026 && this.dpr > 1.01) {
      this.dpr = Math.max(1, this.dpr - 0.25);
      console.info('[云绮传] 帧率偏低，渲染倍率降到', this.dpr);
      this.resize(this.cssW, this.cssH);
      this.frameTimes.length = 0;
      this.adaptCooldown = 4;
    }
  }

  info() {
    const i = this.renderer.info;
    return { textures: i.memory.textures, geometries: i.memory.geometries, calls: i.render.calls, videos: this.budget.used, dpr: this.dpr };
  }
}
