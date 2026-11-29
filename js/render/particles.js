// 粒子：花瓣、落叶、雨、雪、尘埃、火星，以及雾。
// 全部在顶点着色器里按时间解析计算位置（CPU 每帧零开销）；每种特效分“后层”（角色后面、小而清晰）
// 与“前层”（角色前面、大而虚，像贴着镜头飘过）。选择时整体放慢（uTime 由外部按速率积分）。
const T = window.YQThree;

const TYPE = { dust: 0, petal: 1, leaf: 2, rain: 3, snow: 4, ember: 5, glint: 6, streak: 7, firefly: 8 };

const VS = /* glsl */`
attribute vec4 aSeed;
uniform float uTime, uSize, uSpeed, uSway, uType, uFlip, uStretch, uTwinkle;
uniform vec2 uArea, uCenter, uDir;
varying vec2 vUv; varying float vA; varying vec4 vSeed; varying float vFlip;
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
void main(){
  float sp = mix(0.55, 1.45, aSeed.w);
  float ph = aSeed.z * 6.2831853;
  float tt = uTime * sp;
  vec2 pos = (aSeed.xy - 0.5) * uArea + uDir * tt * uSpeed;
  pos.x += sin(tt * 0.9 + ph) * uSway;
  pos.y += cos(tt * 0.63 + ph * 1.3) * uSway * 0.35;
  pos = mod(pos + uArea * 0.5, uArea) - uArea * 0.5;
  vec2 rel = pos / uArea;
  pos += uCenter;
  float size = uSize * mix(0.45, 1.4, fract(aSeed.z * 13.7 + aSeed.x));
  vec2 corner = position.xy;
  float ang;
  if ((uType > 2.5 && uType < 3.5) || uType > 6.5) {          // 雨、风丝：沿运动方向拉长
    corner.y *= uStretch;
    ang = atan(uDir.x, -uDir.y);
  } else {
    ang = ph + tt * (aSeed.x - 0.5) * 2.2;
  }
  float flip = cos(tt * 1.6 * uFlip + ph);
  if (uFlip > 0.01) corner.x *= 0.12 + 0.88 * abs(flip);
  vFlip = flip;
  vec2 p = pos + rot(ang) * corner * size;
  vA = smoothstep(0.5, 0.4, abs(rel.y)) * smoothstep(0.5, 0.42, abs(rel.x));
  if (uTwinkle > 0.0) vA *= mix(1.0, 0.35 + 0.65 * (0.5 + 0.5 * sin(uTime * (1.3 + aSeed.y * 2.0) + ph * 3.0)), uTwinkle);
  if (uType > 5.5 && uType < 6.5) vA *= pow(max(0.0, sin(uTime * (0.5 + aSeed.y * 0.7) + ph * 5.0)), 18.0);   // 闪光：偶尔一亮
  if (uType > 6.5 && uType < 7.5) vA *= pow(max(0.0, sin(uTime * (0.9 + aSeed.y) + ph * 3.0)), 3.0);           // 风丝：一阵一阵
  if (uType > 7.5) vA *= pow(max(0.0, sin(uTime * (0.35 + aSeed.y * 0.5) + ph * 4.0)), 4.0);                   // 萤火：慢慢亮起又熄
  vUv = position.xy + 0.5;
  vSeed = aSeed;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.0, 1.0);
}`;

const FS = /* glsl */`
uniform float uType, uOpacity, uSoft;
uniform vec3 uColA, uColB;
varying vec2 vUv; varying float vA; varying vec4 vSeed; varying float vFlip;
void main(){
  vec2 p = (vUv - 0.5) * 2.0;
  float a = 0.0; vec3 col = uColA;
  float s = 0.08 + uSoft * 0.5;
  if (uType > 5.5 && uType < 6.5) {                 // 金属/瓷片闪光：十字星
    float d = length(p);
    a = exp(-d * d * 18.0) + (exp(-abs(p.y) * 26.0) * exp(-abs(p.x) * 2.2) + exp(-abs(p.x) * 26.0) * exp(-abs(p.y) * 2.2)) * 0.8;
    col = mix(uColA, uColB, vSeed.y);
  } else if (uType > 7.5) {                          // 萤火：亮核 + 一圈绿晕
    float d = length(p);
    a = exp(-d * d * 22.0) + exp(-d * d * 3.5) * 0.35;
    col = mix(uColA, uColB, vSeed.y);
  } else if (uType > 6.5) {                          // 风丝
    a = smoothstep(1.0, 0.0, abs(p.x)) * smoothstep(-1.0, 0.2, p.y) * smoothstep(1.0, 0.6, p.y);
  } else if (uType < 0.5 || uType > 4.5) {                 // 尘埃 / 火星：柔和光点
    float d = length(p);
    a = pow(max(0.0, 1.0 - d), 1.6 + uSoft * 1.5);
    col = mix(uColA, uColB, vSeed.y);
  } else if (uType < 1.5) {                          // 花瓣：椭圆，顶端一个小缺口
    float e = 1.0 - length(p * vec2(1.55, 1.0));
    float notch = smoothstep(0.0, 0.32 + uSoft * 0.3, length(p - vec2(0.0, 1.0)));
    a = smoothstep(0.0, s, e) * notch;
    col = mix(uColA, uColB, clamp(0.5 - p.y * 0.5, 0.0, 1.0)) * (0.78 + 0.22 * vFlip);
  } else if (uType < 2.5) {                          // 落叶：两头尖，中间一条叶脉
    float w = (1.0 - p.y * p.y) * 0.55;
    a = smoothstep(w + s * 0.3, w - s, abs(p.x)) * smoothstep(1.0, 0.85, abs(p.y));
    col = mix(uColA, uColB, vSeed.x) * (0.75 + 0.25 * vFlip);
    col *= 1.0 - 0.25 * smoothstep(0.06, 0.0, abs(p.x));
  } else if (uType < 3.5) {                          // 雨丝：头亮尾淡
    a = smoothstep(1.0, 0.1, abs(p.x)) * smoothstep(-1.0, 0.6, p.y) * smoothstep(1.0, 0.75, p.y);
  } else {                                           // 雪
    float d = length(p);
    a = smoothstep(1.0, 0.35 - uSoft * 0.3, d);
  }
  a *= vA * uOpacity;
  if (a < 0.003) discard;
  gl_FragColor = vec4(col * a, a);    // 预乘
}`;

/** 一组粒子（一个 draw call） */
class Field {
  constructor(spec) {
    const n = spec.count;
    const g = new T.InstancedBufferGeometry();
    const quad = new T.PlaneGeometry(1, 1);
    g.index = quad.index;
    g.setAttribute('position', quad.getAttribute('position'));
    const seeds = new Float32Array(n * 4);
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
    g.setAttribute('aSeed', new T.InstancedBufferAttribute(seeds, 4));
    g.instanceCount = n;
    this.u = {
      uTime: { value: Math.random() * 100 }, uSize: { value: spec.size }, uSpeed: { value: spec.speed },
      uSway: { value: spec.sway || 0 }, uType: { value: TYPE[spec.type] ?? 0 }, uFlip: { value: spec.flip || 0 },
      uStretch: { value: spec.stretch || 1 }, uTwinkle: { value: spec.twinkle || 0 },
      uArea: { value: new T.Vector2(spec.area[0], spec.area[1]) }, uCenter: { value: new T.Vector2(spec.center?.[0] || 0, spec.center?.[1] || 0) },
      uDir: { value: new T.Vector2(spec.dir[0], spec.dir[1]).normalize() },
      uOpacity: { value: 0 }, uSoft: { value: spec.soft || 0 },
      uColA: { value: new T.Color(...spec.colA) }, uColB: { value: new T.Color(...(spec.colB || spec.colA)) },
    };
    const additive = spec.additive;
    this.mat = new T.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, uniforms: this.u, transparent: true, depthTest: false, depthWrite: false,
      blending: additive ? T.AdditiveBlending : T.NormalBlending, premultipliedAlpha: true,
    });
    if (additive) { this.mat.blending = T.CustomBlending; this.mat.blendSrc = T.OneMinusDstColorFactor; this.mat.blendDst = T.OneFactor; }   // 滤色：背景越亮加得越少
    this.mesh = new T.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = spec.order || 0;
    this.opacity = 0; this.target = spec.opacity ?? 1; this.base = spec.opacity ?? 1;
    this.alive = true;
    this.geo = g; this.quad = quad;
  }
  update(dt, ptime) {
    this.u.uTime.value += dt;
    const k = 1 - Math.exp(-dt * 1.4);
    this.opacity += (this.target - this.opacity) * k;
    this.u.uOpacity.value = this.opacity;
    this.mesh.visible = this.opacity > 0.004;
  }
  dispose() { this.geo.dispose(); this.quad.dispose(); this.mat.dispose(); }
}

// 雾：两层 fbm 噪声缓慢横移，集中在画面中下部
const FOG_FS = /* glsl */`
uniform float uTime, uOpacity; uniform vec3 uCol; uniform float uLow;
varying vec2 vUv;
float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ s += a * n(p); p = p * 2.02 + 3.1; a *= 0.5; } return s; }
void main(){
  vec2 p = vUv * vec2(2.2, 3.0);
  float f = fbm(p + vec2(uTime * 0.025, 0.0)) * 0.6 + fbm(p * 1.7 - vec2(uTime * 0.04, uTime * 0.006)) * 0.4;
  float band = mix(1.0, smoothstep(1.0, 0.2, vUv.y), uLow);
  float a = smoothstep(0.35, 0.85, f) * band * uOpacity;
  gl_FragColor = vec4(uCol * a, a);
}`;
const FOG_VS = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

class Fog {
  constructor(area, opts = {}) {
    this.u = { uTime: { value: Math.random() * 50 }, uOpacity: { value: 0 }, uCol: { value: new T.Color(...(opts.col || [0.75, 0.72, 0.7])) }, uLow: { value: opts.low ?? 1 } };
    this.mat = new T.ShaderMaterial({ vertexShader: FOG_VS, fragmentShader: FOG_FS, uniforms: this.u, transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true });
    this.geo = new T.PlaneGeometry(area[0], area[1]);
    this.mesh = new T.Mesh(this.geo, this.mat);
    this.mesh.renderOrder = opts.order || 0;
    this.mesh.frustumCulled = false;
    this.opacity = 0; this.target = opts.opacity ?? 0.4; this.base = this.target;
  }
  update(dt) {
    this.u.uTime.value += dt;
    this.opacity += (this.target - this.opacity) * (1 - Math.exp(-dt * 0.9));
    this.u.uOpacity.value = this.opacity;
    this.mesh.visible = this.opacity > 0.004;
  }
  dispose() { this.geo.dispose(); this.mat.dispose(); }
}

/** 每种特效的后层/前层参数（尺寸为世界单位，屏高 = 1） */
function specs(name, A) {
  const wide = [A[0] * 1.5, 1.35];
  switch (name) {
    case 'dust': return [
      { type: 'dust', layer: 'back', count: 70, size: 0.007, speed: 0.012, dir: [0.25, 0.35], sway: 0.03, colA: [1, 0.86, 0.62], colB: [1, 0.95, 0.85], opacity: 0.75, twinkle: 0.8, additive: true, area: wide },
      { type: 'dust', layer: 'front', count: 7, size: 0.04, speed: 0.01, dir: [0.3, 0.2], sway: 0.03, colA: [1, 0.85, 0.6], colB: [1, 0.9, 0.75], opacity: 0.22, soft: 1, twinkle: 0.5, additive: true, area: wide },
    ];
    case 'embers': return [
      { type: 'ember', layer: 'back', count: 26, size: 0.005, speed: 0.05, dir: [0.1, 1], sway: 0.025, colA: [1, 0.55, 0.2], colB: [1, 0.78, 0.4], opacity: 0.9, twinkle: 1, additive: true, area: wide },
    ];
    case 'petals': return [
      { type: 'petal', layer: 'back', count: 22, size: 0.017, speed: 0.075, dir: [0.35, -1], sway: 0.05, flip: 1, colA: [0.98, 0.84, 0.86], colB: [0.9, 0.55, 0.62], opacity: 0.9, area: wide },
      { type: 'petal', layer: 'front', count: 5, size: 0.055, speed: 0.11, dir: [0.4, -1], sway: 0.07, flip: 1, colA: [0.98, 0.84, 0.86], colB: [0.88, 0.5, 0.58], opacity: 0.6, soft: 0.8, area: wide },
    ];
    case 'leaves': return [
      { type: 'leaf', layer: 'back', count: 16, size: 0.024, speed: 0.07, dir: [0.45, -1], sway: 0.07, flip: 1, colA: [0.78, 0.46, 0.16], colB: [0.62, 0.22, 0.1], opacity: 0.9, area: wide },
      { type: 'leaf', layer: 'front', count: 3, size: 0.07, speed: 0.1, dir: [0.5, -1], sway: 0.08, flip: 1, colA: [0.7, 0.4, 0.14], colB: [0.5, 0.18, 0.08], opacity: 0.55, soft: 0.8, area: wide },
    ];
    case 'rain': return [
      { type: 'rain', layer: 'back', count: 260, size: 0.0028, stretch: 16, speed: 1.5, dir: [0.12, -1], colA: [0.78, 0.84, 0.92], opacity: 0.32, area: wide },
      { type: 'rain', layer: 'front', count: 34, size: 0.006, stretch: 22, speed: 2.3, dir: [0.14, -1], colA: [0.85, 0.9, 0.96], opacity: 0.22, soft: 1, area: wide },
    ];
    case 'snow': return [
      { type: 'snow', layer: 'back', count: 130, size: 0.006, speed: 0.06, dir: [0.15, -1], sway: 0.03, colA: [0.95, 0.97, 1], opacity: 0.85, area: wide },
      { type: 'snow', layer: 'front', count: 12, size: 0.03, speed: 0.1, dir: [0.2, -1], sway: 0.04, colA: [0.95, 0.97, 1], opacity: 0.5, soft: 1, area: wide },
    ];
    case 'glint': return [
      { type: 'glint', layer: 'back', count: 7, size: 0.05, speed: 0.0, dir: [0, 1], sway: 0.0, colA: [1, 0.95, 0.82], colB: [1, 1, 1], opacity: 0.9, additive: true, area: [A[0] * 0.9, 0.5], center: [0, -0.18] },
    ];
    case 'fireflies': return [
      { type: 'firefly', layer: 'back', count: 26, size: 0.014, speed: 0.018, dir: [0.3, 0.5], sway: 0.05, colA: [0.78, 1, 0.42], colB: [1, 0.95, 0.55], opacity: 0.9, additive: true, area: [A[0] * 1.4, 0.9], center: [0, -0.08] },
      { type: 'firefly', layer: 'front', count: 4, size: 0.05, speed: 0.02, dir: [-0.3, 0.4], sway: 0.06, colA: [0.78, 1, 0.42], colB: [1, 0.95, 0.55], opacity: 0.45, soft: 1, additive: true, area: wide },
    ];
    case 'wind_leaves': return [
      { type: 'leaf', layer: 'back', count: 14, size: 0.022, speed: 0.32, dir: [1, -0.22], sway: 0.03, flip: 1.6, colA: [0.78, 0.46, 0.16], colB: [0.6, 0.24, 0.1], opacity: 0.9, area: wide },
      { type: 'leaf', layer: 'front', count: 4, size: 0.065, speed: 0.45, dir: [1, -0.18], sway: 0.04, flip: 1.6, colA: [0.7, 0.4, 0.14], colB: [0.5, 0.18, 0.08], opacity: 0.55, soft: 0.8, area: wide },
    ];
    case 'wind_streaks': return [
      { type: 'streak', layer: 'front', count: 26, size: 0.003, stretch: 34, speed: 1.1, dir: [1, -0.06], colA: [1, 0.98, 0.94], opacity: 0.35, area: wide },
      { type: 'dust', layer: 'front', count: 18, size: 0.012, speed: 0.5, dir: [1, 0.1], sway: 0.05, colA: [1, 0.97, 0.92], colB: [1, 1, 1], opacity: 0.5, soft: 0.6, area: wide },
    ];
    default: return null;
  }
}

// ---------------------------------------------------------------- 着色器特效（光柱、热气、面纱、灯晕、车窗灯影、酒意）
const FXV = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const NOISE = /* glsl */`
float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y); }
float fbm2(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ s += a * n2(p); p = p * 2.03 + 1.7; a *= 0.5; } return s; }`;
const SHADERS = {
  // 斜进来的一束光：离光源越远越宽、越淡；里面几道细的明暗
  lightshaft: `uniform float uTime, uOpacity; uniform vec3 uCol; varying vec2 vUv; ${NOISE}
    void main(){ float x = vUv.x - 0.5; float w = mix(0.5, 0.16, vUv.y);
      float beam = smoothstep(w, w * 0.15, abs(x));
      float len = smoothstep(0.0, 0.45, vUv.y) * smoothstep(1.0, 0.82, vUv.y);
      float n = 0.7 + 0.3 * fbm2(vec2(x * 6.0 + uTime * 0.05, vUv.y * 2.0 - uTime * 0.03));
      float streak = 0.75 + 0.25 * sin(x * 46.0 + sin(vUv.y * 3.0) * 2.0);
      float a = beam * len * n * streak * uOpacity * 0.55;
      gl_FragColor = vec4(uCol * a, 1.0); }`,
  // 茶与燕窝的热气：一缕往上走、越往上越散
  steam: `uniform float uTime, uOpacity; varying vec2 vUv; ${NOISE}
    void main(){ vec2 p = vUv; float t = uTime;
      float n = fbm2(vec2(p.x * 3.0 + sin(p.y * 3.0 + t * 0.4) * 0.4, p.y * 2.2 - t * 0.22));
      float x = p.x - 0.5 + (n - 0.5) * 0.5 * p.y;
      float col = smoothstep(0.08 + p.y * 0.3, 0.0, abs(x));
      float a = col * smoothstep(0.0, 0.18, p.y) * smoothstep(1.0, 0.35, p.y) * smoothstep(0.3, 0.7, n) * uOpacity * 0.8;
      gl_FragColor = vec4(vec3(1.0, 0.97, 0.93) * a, a); }`,
  // 第一人称的面纱：边缘一层半透明薄纱，纱纹与褶皱慢慢飘
  veil: `uniform float uTime, uOpacity, uAspect; varying vec2 vUv; ${NOISE}
    void main(){ vec2 uv = vUv; vec2 q = uv - 0.5; q.x *= uAspect * 1.6;
      float edge = smoothstep(0.22, 0.7, length(q));
      vec2 w = uv * vec2(uAspect, 1.0) * 260.0 + vec2(sin(uv.y * 7.0 + uTime * 0.6), sin(uv.x * 5.0 + uTime * 0.45)) * 4.0;
      float weave = 0.5 + 0.25 * sin(w.x) + 0.25 * sin(w.y);
      float fold = fbm2(vec2(uv.x * 3.0 + uTime * 0.05, uv.y * 1.2 + sin(uv.x * 4.0 + uTime * 0.35) * 0.3));
      float a = (0.08 + edge * 0.72) * (0.55 + 0.6 * fold) * (0.82 + 0.18 * weave) * uOpacity;
      vec3 c = vec3(0.93, 0.9, 0.86) * (0.7 + 0.35 * fold);
      gl_FragColor = vec4(c * a, a); }`,
  // 灯晕：一团暖光（廊灯从画面边缘进来 / 烛火加强），轻轻呼吸
  glow: `uniform float uTime, uOpacity, uAspect, uFlick; uniform vec2 uPos; uniform float uR; uniform vec3 uCol; varying vec2 vUv; ${NOISE}
    void main(){ vec2 d = vUv - uPos; d.x *= uAspect; float r = length(d) / uR;
      float f = 1.0 + (n2(vec2(uTime * 2.2, 0.0)) - 0.5) * uFlick + (n2(vec2(uTime * 9.0, 3.0)) - 0.5) * uFlick * 0.4;
      float a = exp(-r * r * 2.2) * 0.2 * f * uOpacity;
      gl_FragColor = vec4(uCol * a, 1.0); }`,
  // 车窗外灯笼光一盏盏掠过
  lantern_pass: `uniform float uTime, uOpacity; uniform vec3 uCol; varying vec2 vUv; ${NOISE}
    void main(){ float a = 0.0;
      for (int k = 0; k < 3; k++) { float fk = float(k);
        float c = fract(uTime * 0.21 + fk * 0.37 + n2(vec2(fk, floor(uTime * 0.21 + fk * 0.37))) * 0.2) * 1.8 - 0.4;
        float band = exp(-pow((vUv.x - c - (vUv.y - 0.5) * 0.25) / 0.12, 2.0));
        a += band * (0.6 + 0.4 * n2(vec2(fk * 7.0, floor(uTime * 0.21 + fk * 0.37))));
      }
      a *= smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.55, vUv.y) * 0.12 * uOpacity;
      gl_FragColor = vec4(uCol * a, 1.0); }`,
  // 酒意：画面轻微发暖（配合后期虚焦与镜头慢晃）
  warm_haze: `uniform float uTime, uOpacity; varying vec2 vUv; ${NOISE}
    void main(){ float n = fbm2(vUv * 2.0 + vec2(uTime * 0.05, -uTime * 0.03));
      float a = (0.025 + 0.02 * n) * uOpacity;
      gl_FragColor = vec4(vec3(1.0, 0.85, 0.7) * a, 1.0); }`,
};

class ShaderFx {
  constructor(kind, opts) {
    this.u = { uTime: { value: Math.random() * 20 }, uOpacity: { value: 0 }, uAspect: { value: opts.aspect || 0.5 },
      uCol: { value: new T.Color(...(opts.col || [1, 0.8, 0.55])) }, uPos: { value: new T.Vector2(...(opts.pos || [0.5, 0.5])) },
      uR: { value: opts.r || 0.6 }, uFlick: { value: opts.flick ?? 0.3 } };
    const additive = opts.additive !== false && kind !== 'veil' && kind !== 'steam';
    this.mat = new T.ShaderMaterial({ vertexShader: FXV, fragmentShader: SHADERS[kind], uniforms: this.u, transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true });
    if (additive) { this.mat.blending = T.CustomBlending; this.mat.blendSrc = T.OneMinusDstColorFactor; this.mat.blendDst = T.OneFactor; }   // 滤色：背景越亮加得越少
    this.geo = new T.PlaneGeometry(1, 1);
    this.mesh = new T.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = opts.order || 0;
    this.opacity = 0; this.target = opts.opacity ?? 1; this.base = this.target;
    this.fit = opts.fit || null;
  }
  update(dt) {
    this.u.uTime.value += dt;
    this.opacity += (this.target - this.opacity) * (1 - Math.exp(-dt * 1.2));
    this.u.uOpacity.value = this.opacity;
    this.mesh.visible = this.opacity > 0.004;
    if (this.fit) this.fit(this);
  }
  dispose() { this.geo.dispose(); this.mat.dispose(); }
}

export const FX_NAMES = ['dust', 'embers', 'petals', 'leaves', 'rain', 'snow', 'fog', 'mist', 'glint', 'wind_streaks', 'fireflies', 'wind_leaves',
  'lightshaft', 'steam', 'veil', 'candle_glow', 'lantern_glow', 'lantern_pass', 'warm_haze'];

/** 管理当前启用的特效集合 */
export class FxSystem {
  constructor(backGroup, frontGroup, areaW, ctx = {}) {
    this.back = backGroup; this.front = frontGroup; this.areaW = areaW;
    this.screen = ctx.screen || frontGroup;      // 不随镜头视差的屏幕层（面纱、灯影）
    this.ctx = ctx;                              // { stage }
    this.active = new Map();   // name -> [Field|Fog]
    this.speed = 1; this.speedTarget = 1;
    this.warned = new Set();
  }
  /** 设置完整集合（换底图时），已有的保留 */
  setSet(names) {
    const want = new Set((names || []).filter(Boolean));
    for (const n of [...this.active.keys()]) if (!want.has(n)) this.remove(n);
    for (const n of want) this.add(n);
  }
  add(name) {
    if (this.active.has(name)) { for (const f of this.active.get(name)) f.target = f.base; return; }
    let items;
    const st = this.ctx.stage;
    const scr = (kind, o) => { const f = new ShaderFx(kind, { order: 150, ...o, fit: x => { const a = st ? st.aspect : 0.5; x.mesh.scale.set(a * 1.04, 1.04, 1); x.u.uAspect.value = a; } }); this.screen.add(f.mesh); return f; };
    if (name === 'lightshaft') {
      // 从窗光（若有）斜向下打进来；否则从右上
      const pl = st && st.plate;
      const win = pl && pl.lights.find(L => L.l.type === 'window');
      const src = win ? pl.toLocal(win.l.x, win.l.y) : (pl ? pl.toLocal(0.78, 0.08) : [0.2, 0.45]);
      const f = new ShaderFx('lightshaft', { col: [1, 0.86, 0.62], opacity: 1, order: 4 });
      const L = 1.15, W = 0.42;
      const ang = src[0] > 0 ? 0.42 : -0.42;     // 光从哪边来就往另一边斜
      f.mesh.scale.set(W, L, 1);
      f.mesh.rotation.z = ang;
      f.mesh.position.set(src[0] + Math.sin(ang) * L * 0.5, src[1] - Math.cos(ang) * L * 0.5, 0);
      this.back.add(f.mesh);
      const m = makeMotes([f.mesh.position.x, f.mesh.position.y], [W * 0.8, L * 0.7], { count: 50, opacity: 0.9 });
      this.back.add(m.mesh); m.target = 0.9;
      items = [f, m];
    } else if (name === 'steam') {
      // 热气从近处的杯碗里升起：放在前层、画面下方
      const f = new ShaderFx('steam', { opacity: 1, order: 62 });
      f.mesh.scale.set(0.32, 0.62, 1); f.mesh.position.set(0.06, -0.26, 0);
      this.front.add(f.mesh);
      items = [f];
    } else if (name === 'veil') {
      items = [scr('veil', { opacity: 1, additive: false })];
    } else if (name === 'candle_glow') {
      const kl = st && st.plate && st.plate.keyLight();
      const pos = kl ? [Math.min(0.95, Math.max(0.05, kl.x)), 1 - kl.y] : [0.3, 0.32];
      items = [scr('glow', { col: [1, 0.8, 0.55], pos, r: 0.55, flick: 0.5, opacity: 0.9, order: 140 })];
      if (st) st.plate.boost = 1.6;
    } else if (name === 'lantern_glow') {
      items = [scr('glow', { col: [1, 0.8, 0.55], pos: [-0.02, 0.42], r: 0.7, flick: 0.22, opacity: 0.9, order: 140 })];
    } else if (name === 'lantern_pass') {
      items = [scr('lantern_pass', { col: [1, 0.66, 0.34], opacity: 1, order: 140 })];
    } else if (name === 'warm_haze') {
      items = [scr('warm_haze', { opacity: 1, order: 140 })];
      if (st) st.fxs.hazeTarget = 1;
    } else if (name === 'fog' || name === 'mist') {
      const low = new Fog([this.areaW * 1.6, 1.3], { opacity: name === 'mist' ? 0.25 : 0.42, low: 1, order: 5 });
      const high = new Fog([this.areaW * 1.6, 1.3], { opacity: name === 'mist' ? 0.1 : 0.16, low: 0.4, order: 50, col: [0.8, 0.78, 0.76] });
      this.back.add(low.mesh); this.front.add(high.mesh);
      items = [low, high];
    } else {
      const sp = specs(name, [this.areaW, 1]);
      if (!sp) {
        if (!this.warned.has(name)) { this.warned.add(name); console.info('[云绮传] 未知特效（忽略）：', name); }
        return;
      }
      items = sp.map(s => {
        const f = new Field({ ...s, order: s.layer === 'front' ? 60 : 6 });
        (s.layer === 'front' ? this.front : this.back).add(f.mesh);
        return f;
      });
    }
    this.active.set(name, items);
  }
  remove(name) {
    const items = this.active.get(name);
    if (!items) return;
    const st = this.ctx.stage;
    if (name === 'warm_haze' && st) st.fxs.hazeTarget = 0;
    if (name === 'candle_glow' && st) st.plate.boost = 1;
    for (const f of items) { f.target = 0; f.dying = true; }
  }
  apply(fx) {
    if (!fx) return;
    for (const n of fx.remove || []) this.remove(n);
    for (const n of fx.add || []) this.add(n);
  }
  names() { return [...this.active.entries()].filter(([, v]) => !v[0].dying).map(([k]) => k); }
  setSpeed(s) { this.speedTarget = s; }
  update(dt, atten = 1) {
    this.speed += (this.speedTarget - this.speed) * (1 - Math.exp(-dt * 2));
    const pdt = dt * this.speed;
    for (const [name, items] of [...this.active]) {
      let dead = true;
      // 光束与尘埃：底图越亮越轻（逐像素的部分由滤色混合完成，这里再按整体亮度收一点）
      const k = name === 'lightshaft' || name === 'dust' || name === 'glint' ? atten : 1;
      for (const f of items) { f.update(pdt); if (k < 1 && f.u && f.u.uOpacity) f.u.uOpacity.value *= k; if (!(f.dying && f.opacity < 0.005)) dead = false; }
      if (dead) {
        for (const f of items) { f.mesh.parent && f.mesh.parent.remove(f.mesh); f.dispose(); }
        this.active.delete(name);
      }
    }
  }
  clear() {
    if (this.ctx.stage) { this.ctx.stage.fxs.hazeTarget = 0; this.ctx.stage.plate.boost = 1; }
    for (const items of this.active.values()) for (const f of items) { f.mesh.parent && f.mesh.parent.remove(f.mesh); f.dispose(); }
    this.active.clear();
  }
}

/** 窗光里的尘埃：限定在一个光柱区域内的小团尘埃（由光源层调用） */
export function makeMotes(center, area, opts = {}) {
  const f = new Field({
    type: 'dust', count: opts.count || 40, size: opts.size || 0.0055, speed: 0.008, dir: [0.3, 0.6], sway: 0.012,
    colA: opts.col || [1, 0.88, 0.66], colB: [1, 0.96, 0.86], opacity: opts.opacity ?? 0.9, twinkle: 1, additive: true,
    area, center, order: 4,
  });
  return f;
}
