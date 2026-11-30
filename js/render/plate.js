// 底图层与环境光效。
//  - 底图：3:4，按屏高铺满（略带余量），左右余量给环顾与视差；
//    着色器里按 manifest 的 lights 让光源周围的墙面随火苗一起呼吸。
//  - 光效：烛火/灯笼/窗光的加色辉光与闪烁；窗光里放一团尘埃。
import { fbm1, hexToRGB, noise1 } from '../util.js?v=202611301848-a3ca6e';
import { makeMotes } from './particles.js?v=202611301848-a3ca6e';
const T = window.YQThree;

export const PLATE_H = 1.07;           // 底图世界高度（屏高 = 1，留 7% 余量给俯仰与手持）
const MAX_LIGHTS = 6;

const VS = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const PLATE_FS = /* glsl */`
uniform sampler2D uTex; uniform sampler2D uPrev; uniform float uMix;
uniform vec4 uL[${MAX_LIGHTS}]; uniform vec3 uLC[${MAX_LIGHTS}]; uniform int uN; uniform float uAspect;
uniform float uExposure;
varying vec2 vUv;
void main(){
  vec3 c = texture2D(uTex, vUv).rgb;
  if (uMix < 0.999) c = mix(texture2D(uPrev, vUv).rgb, c, uMix);
  // 光源附近的表面随火苗明暗起伏（乘性，保留底图本身的光影）
  vec3 lit = vec3(0.0);
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uN) break;
    vec2 d = vUv - uL[i].xy; d.x *= uAspect;
    float r = uL[i].z;
    float f = exp(-dot(d, d) / (r * r));
    lit += uLC[i] * f * uL[i].w;
  }
  c *= 1.0 + lit;
  gl_FragColor = vec4(c * uExposure, 1.0);
}`;

// 光晕：内核 + 光晕 + 宽散射 + 一道很淡的横向拉丝
const GLOW_FS = /* glsl */`
uniform vec3 uColor; uniform float uI; uniform float uCore; uniform float uStreak;
varying vec2 vUv;
void main(){
  vec2 p = (vUv - 0.5) * 2.0;
  float r2 = dot(p, p);
  float core = exp(-r2 * 90.0) * uCore;
  float halo = exp(-r2 * 9.0) * 0.32;
  float wide = exp(-sqrt(r2) * 3.2) * 0.14;
  float streak = exp(-abs(p.y) * 60.0) * exp(-abs(p.x) * 3.0) * uStreak;
  float a = (core + halo + wide + streak) * uI;
  vec3 c = uColor * a + vec3(1.0, 0.95, 0.85) * core * uI * 0.6;
  gl_FragColor = vec4(c, 1.0);
}`;

/** 程序生成的兜底底图：缺图时不至于一片死黑 */
function fallbackTexture() {
  const c = document.createElement('canvas');
  c.width = 270; c.height = 360;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, 360);
  grd.addColorStop(0, '#2a1a16'); grd.addColorStop(0.55, '#1a1110'); grd.addColorStop(1, '#0d0a09');
  g.fillStyle = grd; g.fillRect(0, 0, 270, 360);
  const r = g.createRadialGradient(170, 140, 4, 170, 140, 160);
  r.addColorStop(0, 'rgba(255,170,90,0.35)'); r.addColorStop(1, 'rgba(255,170,90,0)');
  g.fillStyle = r; g.fillRect(0, 0, 270, 360);
  const t = new T.CanvasTexture(c);
  t.colorSpace = T.NoColorSpace;
  t.userData = { w: 270 * 8, h: 360 * 8 };
  return t;
}

const LIGHT_STYLE = {
  candle: { core: 0.8, streak: 0.1, scale: 4.2, glow: 0.55, wall: 0.2, speed: 1.0 },
  lantern: { core: 0.18, streak: 0.04, scale: 5.0, glow: 0.38, wall: 0.15, speed: 0.55 },
  fire: { core: 0.6, streak: 0.08, scale: 6.0, glow: 0.7, wall: 0.26, speed: 1.3 },
  window: { core: 0.0, streak: 0.0, scale: 7.5, glow: 0.35, wall: 0.08, speed: 0.15 },
  moon: { core: 0.3, streak: 0.0, scale: 6.0, glow: 0.4, wall: 0.06, speed: 0.05 },
  door: { core: 0.0, streak: 0.0, scale: 5.0, glow: 0.3, wall: 0.08, speed: 0.12 },   // 门缝漏光
  // 低角度日光：大范围柔和暖光，光晕缓慢呼吸（不闪）
  sun: { core: 0.0, streak: 0.0, scale: 11.0, glow: 0.42, wall: 0.1, speed: 0.0, breathe: true },
};

export class PlateLayer {
  constructor(group) {
    this.group = group;
    this.fallback = fallbackTexture();
    this.u = {
      uTex: { value: this.fallback }, uPrev: { value: this.fallback }, uMix: { value: 1 },
      uL: { value: Array.from({ length: MAX_LIGHTS }, () => new T.Vector4()) },
      uLC: { value: Array.from({ length: MAX_LIGHTS }, () => new T.Vector3()) },
      uN: { value: 0 }, uAspect: { value: 0.75 }, uExposure: { value: 1 },
    };
    this.mat = new T.ShaderMaterial({ vertexShader: VS, fragmentShader: PLATE_FS, uniforms: this.u, depthTest: false, depthWrite: false });
    this.geo = new T.PlaneGeometry(1, 1);
    this.mesh = new T.Mesh(this.geo, this.mat);
    this.mesh.renderOrder = 0;
    this.mesh.frustumCulled = false;
    group.add(this.mesh);
    this.lightGroup = new T.Group();
    group.add(this.lightGroup);
    this.lights = [];
    this.motes = [];
    this.meta = null;
    this.aspect = 0.75;
    this.setSize(0.75);
    this.t = 0;
  }

  get width() { return PLATE_H * this.aspect; }
  get height() { return PLATE_H; }

  setSize(aspect) {
    this.aspect = aspect;
    this.mesh.scale.set(PLATE_H * aspect, PLATE_H, 1);
    this.u.uAspect.value = aspect;
  }

  /** 底图归一化坐标（左上原点）→ 底图组内世界坐标 */
  toLocal(x, y) { return [(x - 0.5) * this.width, (0.5 - y) * this.height]; }

  /** 换底图。crossfade>0 时与上一张交叉溶解（同场的“cut”用） */
  set(meta, tex, crossfade = 0) {
    const t = tex || this.fallback;
    // 不交叉溶解时 uPrev 直接指向新图：已释放的旧纹理不能再挂在 uniform 上（three 会悄悄重新上传）
    this.u.uPrev.value = crossfade > 0 ? this.u.uTex.value : t;
    this.u.uTex.value = t;
    this.u.uMix.value = crossfade > 0 ? 0 : 1;
    this.fadeDur = crossfade;
    this.meta = meta || {};
    const w = (meta && meta.w) || t.userData.w || 3, h = (meta && meta.h) || t.userData.h || 4;
    this.setSize(w / h);
    this.buildLights(this.meta.lights || []);
  }

  buildLights(list) {
    for (const L of this.lights) { this.lightGroup.remove(L.mesh); L.mat.dispose(); L.geo.dispose(); }
    for (const m of this.motes) { this.lightGroup.remove(m.mesh); m.dispose(); }
    this.lights = []; this.motes = [];
    list.slice(0, MAX_LIGHTS).forEach((l, i) => {
      const st = LIGHT_STYLE[l.type] || LIGHT_STYLE.candle;
      const col = hexToRGB(l.color, [1, 0.69, 0.38]);
      const geo = new T.PlaneGeometry(1, 1);
      const mat = new T.ShaderMaterial({
        vertexShader: VS, fragmentShader: GLOW_FS, transparent: true, depthTest: false, depthWrite: false,
        blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: T.OneFactor,
        uniforms: { uColor: { value: new T.Vector3(...col) }, uI: { value: 1 }, uCore: { value: st.core }, uStreak: { value: st.streak } },
      });
      const mesh = new T.Mesh(geo, mat);
      mesh.renderOrder = 3;
      mesh.frustumCulled = false;
      const [x, y] = this.toLocal(l.x, l.y);
      const r = (l.r || 0.06) * this.width;
      mesh.position.set(x, y, 0);
      mesh.scale.set(r * st.scale, r * st.scale, 1);
      this.lightGroup.add(mesh);
      this.lights.push({ l, st, col, mesh, mat, geo, seed: i * 17.3 + Math.random() * 5, flick: l.flicker ?? 0.5 });
      if (l.type === 'window') {
        // 窗光里的尘埃：光柱从窗口斜向下
        const m = makeMotes([x + r * 0.6, y - r * 1.6], [r * 3.2, r * 4.2], { count: 46, opacity: 0.85, col: col.map(c => Math.min(1, c * 1.1)) });
        this.lightGroup.add(m.mesh);
        m.target = 0.9;
        this.motes.push(m);
      }
    });
    this.u.uN.value = this.lights.length;
  }

  update(dt) {
    this.t += dt;
    if (this.u.uMix.value < 1) {
      this.u.uMix.value = Math.min(1, this.u.uMix.value + dt / Math.max(0.05, this.fadeDur || 0.6));
      if (this.u.uMix.value >= 1) this.u.uPrev.value = this.u.uTex.value;
    }
    const t = this.t;
    this.lights.forEach((L, i) => {
      // 闪烁：慢的摇曳 + 快的跳动，幅度由 flicker 控制
      const sp = L.st.speed;
      const n = (fbm1(t * 2.3 * sp + L.seed) - 0.5) * 1.2 + (noise1(t * 11 * sp + L.seed * 3.1) - 0.5) * 0.5;
      const k = L.st.breathe ? 1 + 0.16 * Math.sin(t * 0.55 + L.seed) + 0.05 * Math.sin(t * 0.21 + L.seed * 2) : 1 + n * L.flick;
      L.mat.uniforms.uI.value = L.st.glow * Math.max(0.2, k) * (this.boost || 1);
      const v = this.u.uL.value[i];
      v.set(L.l.x, 1 - L.l.y, (L.l.r || 0.06) * 2.6, L.st.wall * (0.6 + 0.4 * k) * (L.l.wall ?? 1));
      this.u.uLC.value[i].set(L.col[0], L.col[1], L.col[2]);
    });
    for (const m of this.motes) m.update(dt);
  }

  /** 主光：用于角色边缘光的颜色与方向（取最亮/最大的那盏，或 manifest 的 key） */
  keyLight() {
    const m = this.meta || {};
    if (m.key) return { x: m.key.x ?? 0.5, y: m.key.y ?? 0.3, color: hexToRGB(m.key.color, [1, 0.8, 0.6]) };
    let best = null, bs = -1;
    for (const L of this.lights) {
      const s = (L.l.r || 0.06) * L.st.glow * (L.l.type === 'window' ? 1.6 : L.l.type === 'sun' ? 2.4 : 1);
      if (s > bs) { bs = s; best = L; }
    }
    if (!best) return null;
    return { x: best.l.x, y: best.l.y, color: best.col };
  }
}
