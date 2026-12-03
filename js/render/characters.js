// 角色层（2.5D）。
// 每个角色是一块细分平面：
//  顶点着色器：呼吸（胸口起伏、肩随之上提）、整体极轻的摇晃、头部微动、外缘发丝/衣袖轻摆、说话时的点头。
//  片元着色器：静帧（两张表情交叉淡化）或视频（色度空间软阈值抠像 + 去溢色 + 边缘收缩），
//              按场景调色（暗部/亮部上色）、来自主光方向的边缘光、脚下渐隐、非焦点虚化变暗。
// 视频（A 档，常驻）：idle / talk 两条闭合循环，两条之间约 0.25 秒交叉淡化（着色器里同时抠两路）；
//       每遍 idle 播完在休止帧上随机停 0–2.5 秒（着色器呼吸不停），打散眨眼节奏；talk 每次起播随机偏移、速率 ±8%。
//       非默认表情：视频淡到该表情静帧（≈0.3 秒）；回到默认表情或开口说话时再淡回视频。
//       抠像色按条给（video.key.idle / .talk），rect 是视频画面在静帧坐标系中的位置。
// 站位：manifest 的 scale 是相对身高（1 = 最高的男主），以图层底边中点为锚缩放；两人同框时整体退后（×0.8，以视平线为准）、
//       左右拉开，说话的人到前面（略大、清晰），另一个略退后带一点虚化；底边截断露在画面里时（远景、两人同框）底部柔和渐隐 + 空气透视。
// 轮廓外一圈极淡的柔和投影（黑 7%），让浅色衣服从亮背景里分出来；身后背景的局部压暗在背景调色里做（见 spots()）。
import { clamp, ease, hexToRGB } from '../util.js?v=202612031216-82633f';
import { makeVideo, destroyVideo, watchMedia } from '../assets.js?v=202612031216-82633f';
const T = window.YQThree;

const VS = /* glsl */`
uniform float uTime, uSeed, uBreath, uSway, uTalk, uEyeY;
varying vec2 vUv;
float h1(float n){ return fract(sin(n * 127.1 + 311.7) * 43758.5453); }
float n1(float x){ float i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(h1(i), h1(i + 1.0), f); }
void main(){
  vec3 p = position;                   // 平面 -0.5..0.5
  float y = uv.y;                      // 0 = 底（大腿中部），1 = 头顶
  float t = uTime + uSeed * 13.0;
  // 呼吸：约 4.6 秒一次，吸气略快于呼气
  float ph = fract(t / 4.6);
  float br = ph < 0.42 ? smoothstep(0.0, 0.42, ph) : 1.0 - smoothstep(0.42, 1.0, ph);
  float chest = smoothstep(0.12, 0.5, y) * (1.0 - smoothstep(0.62, 0.86, y));
  float above = smoothstep(0.42, 0.72, y);
  p.y += (br - 0.5) * uBreath * (chest * 0.0045 + above * 0.0032);
  p.x *= 1.0 + (br - 0.5) * uBreath * chest * 0.0035;
  // 整体极轻的摇晃（以底边为支点）
  float sw = (n1(t * 0.23) - 0.5) * 0.0042 + sin(t * 0.37) * 0.0012;
  p.x += sw * y * uSway;
  // 头部微动 + 说话时点头
  float head = smoothstep(uEyeY - 0.2, uEyeY + 0.02, y);
  p.x += head * ((n1(t * 0.41 + 3.0) - 0.5) * 0.0036 * uSway + uTalk * sin(t * 6.3) * 0.0012);
  p.y += head * uTalk * (0.0018 + 0.0018 * sin(t * 9.1)) ;
  // 外缘（发丝、衣袖）的轻摆
  float edge = smoothstep(0.2, 0.5, abs(uv.x - 0.5));
  p.x += edge * sin(t * 1.3 + y * 5.0) * 0.0018 * uSway * y;
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const FS = /* glsl */`
uniform sampler2D uTexA, uTexB, uVidA, uVidB;
uniform float uMix, uVidMix, uVidX;
uniform vec4 uRect, uRectB;            // A/B 两路视频画面在静帧坐标系中的位置（x, y, w, h；左上原点）
uniform float uPatch, uFeather, uFeatherX;   // talkPatch：B 路是头到腰的说话补丁，叠在 idle 上；下缘与左右羽化
uniform vec2 uKeyCCa, uKeyCCb; uniform vec4 uKeyPa, uKeyPb;     // 每条视频：幕布色（CbCr）；阈值、柔边、去溢色、收边像素
uniform vec3 uKeyMask, uO1, uO2;
uniform vec2 uVTexel, uTexel;
uniform float uAlpha, uBlur, uDim, uFadeB, uExposure, uRim, uLift, uAmbAmt;
uniform vec3 uAmb, uRimC; uniform vec2 uRimDir;
uniform vec3 uAdjust;                  // manifest sprite.adjust：曝光（2^EV）与冷暖（乘性，已归一保持亮度）
uniform vec3 uHazeC; uniform float uHazeAmt, uFadeP, uFadeK;   // 远景的空气透视；底部渐隐的曲线与启用程度（0 = 实到屏幕下缘）
varying vec2 vUv;

vec2 cc(vec3 c){ float y = dot(c, vec3(0.299, 0.587, 0.114)); return vec2((c.b - y) * 0.565, (c.r - y) * 0.713); }
float keyA(vec3 c, vec2 k, vec4 p){ return smoothstep(p.x, p.x + p.y, length(cc(c) - k)); }
vec2 vuvR(vec2 uv, vec4 r){ return vec2((uv.x - r.x) / r.z, 1.0 - ((1.0 - uv.y) - r.y) / r.w); }
vec2 vuv(vec2 uv){ return vuvR(uv, uRect); }
vec4 vidOne(sampler2D tex, vec2 q, vec2 k, vec4 p){
  vec3 c = texture2D(tex, q).rgb;
  float a = keyA(c, k, p);
  if (p.w > 0.0) {                     // 边缘收缩：取四邻域最小 alpha
    vec2 o = uVTexel * p.w;
    a = min(a, keyA(texture2D(tex, q + vec2(o.x, 0.0)).rgb, k, p));
    a = min(a, keyA(texture2D(tex, q - vec2(o.x, 0.0)).rgb, k, p));
    a = min(a, keyA(texture2D(tex, q + vec2(0.0, o.y)).rgb, k, p));
    a = min(a, keyA(texture2D(tex, q - vec2(0.0, o.y)).rgb, k, p));
  }
  // 去溢色：幕布通道不许高过另两个通道
  float kc = dot(c, uKeyMask), other = max(dot(c, uO1), dot(c, uO2));
  c -= uKeyMask * max(0.0, kc - other) * p.z;
  if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) a = 0.0;
  return vec4(c * a, a);
}
vec4 vidS(vec2 uv){
  vec4 a = vidOne(uVidA, vuv(uv), uKeyCCa, uKeyPa);
  if (uVidX > 0.001) {
    vec2 qb = vuvR(uv, uRectB);
    vec4 b = vidOne(uVidB, qb, uKeyCCb, uKeyPb);
    float m = uVidX;
    if (uPatch > 0.5) {
      // 补丁：只在它自己的 rect 里替换 idle；下缘羽化，两侧与顶部略收，补丁以外继续显示 idle
      float inside = step(0.0, qb.x) * step(qb.x, 1.0) * step(0.0, qb.y) * step(qb.y, 1.0);
      m *= inside * smoothstep(0.0, uFeather, qb.y) * smoothstep(0.0, uFeatherX, qb.x) * smoothstep(1.0, 1.0 - uFeatherX, qb.x) * smoothstep(1.0, 0.985, qb.y);
    }
    a = mix(a, b, m);
  }
  return a;
}
vec4 stillS(vec2 uv){
  vec4 a = texture2D(uTexA, uv);
  if (uMix > 0.001) a = mix(a, texture2D(uTexB, uv), uMix);
  return a;                            // 纹理上传时已预乘
}
vec4 S(vec2 uv){
  vec4 s = vec4(0.0);
  if (uVidMix < 0.999) s = stillS(uv);
  if (uVidMix > 0.001) s = mix(s, vidS(uv), uVidMix);
  return s;
}
float A(vec2 uv){
  float a = 0.0;
  if (uVidMix < 0.999) a = stillS(uv).a;
  if (uVidMix > 0.001) a = mix(a, keyA(texture2D(uVidA, vuv(uv)).rgb, uKeyCCa, uKeyPa), uVidMix);
  return a;
}
void main(){
  vec4 c;
  if (uBlur > 0.05) {                  // 非焦点：环形 8 点 + 中心
    vec2 r = uTexel * uBlur;
    c = S(vUv) * 0.2;
    c += (S(vUv + r * vec2(1.0, 0.0)) + S(vUv + r * vec2(-1.0, 0.0)) + S(vUv + r * vec2(0.0, 1.0)) + S(vUv + r * vec2(0.0, -1.0))) * 0.12;
    c += (S(vUv + r * vec2(0.7, 0.7)) + S(vUv + r * vec2(-0.7, 0.7)) + S(vUv + r * vec2(0.7, -0.7)) + S(vUv + r * vec2(-0.7, -0.7))) * 0.08;
  } else c = S(vUv);
  if (c.a < 0.002) discard;
  vec3 col = c.rgb / c.a;
  // 抠图边缘常带一圈底色：半透明处略压，并把 alpha 往里收一点
  col *= mix(0.72, 1.0, smoothstep(0.35, 0.95, c.a));
  c.a = smoothstep(0.04, 0.96, c.a);
  // 人物层基本不动——保留原图白平衡，不把场景颜色染上来。只做“提亮美化”：
  //   暗部略抬（gamma）、整体略提亮；环境色补光 ≤ 5%（乘性，不改白色色相到可见程度）
  col *= uAdjust;                         // 造型级校正（素材线给的 adjust），先于美化
  col = pow(max(col, 0.0), vec3(1.0 / (1.0 + uLift)));
  col *= uExposure;
  col = mix(col, col * uAmb, uAmbAmt);
  col *= 1.0 - 0.1 * uDim;                 // 非焦点最多压暗 10%，不去饱和
  // 边缘光：白或极浅暖白，细而柔，在朝向主光的一侧
  float off = A(vUv + uRimDir * uTexel * 3.0) * 0.6 + A(vUv + uRimDir * uTexel * 6.0) * 0.4;
  float rim = clamp(c.a - off, 0.0, 1.0);
  rim *= rim;
  col += uRimC * rim * uRim * 0.5;
  // 空气透视（远景）：向背景的平均色略微靠拢，越往下越明显，截断处融进环境
  if (uHazeAmt > 0.001) col = mix(col, uHazeC, uHazeAmt * (0.65 + 0.35 * (1.0 - smoothstep(0.0, 0.5, vUv.y))));
  col = min(col, vec3(1.0));
  float a = c.a * mix(1.0, pow(smoothstep(0.0, uFadeB, vUv.y), uFadeP), uFadeK) * uAlpha;
  gl_FragColor = vec4(col * a, a);
}`;

// 全身远景脚下的接地阴影：一块很软的椭圆
const FOOT_VS = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const FOOT_FS = /* glsl */`
uniform float uA; varying vec2 vUv;
void main(){ float d = length((vUv - 0.5) * 2.0); float a = smoothstep(1.0, 0.0, d); a = a * a * uA; if (a < 0.002) discard; gl_FragColor = vec4(0.0, 0.0, 0.0, a); }`;

// 轮廓外的柔和投影：静帧 alpha 两圈模糊（视频与静帧轮廓按 rect 对齐，差一点看不出来），略向下偏
const HALO_FS = /* glsl */`
uniform sampler2D uTexA, uTexB; uniform float uMix, uAlpha, uHalo, uFadeB, uFadeP, uFadeK; uniform vec2 uTexel;
varying vec2 vUv;
float sa(vec2 uv){ float a = texture2D(uTexA, uv).a; if (uMix > 0.001) a = mix(a, texture2D(uTexB, uv).a, uMix); return a; }
void main(){
  if (uHalo < 0.001) discard;
  vec2 uv = vUv + vec2(0.0, uTexel.y * 8.0);
  vec2 r1 = uTexel * 16.0, r2 = uTexel * 34.0;
  float a = sa(uv) * 0.16;
  a += (sa(uv + vec2(r1.x, 0.0)) + sa(uv - vec2(r1.x, 0.0)) + sa(uv + vec2(0.0, r1.y)) + sa(uv - vec2(0.0, r1.y))) * 0.09;
  a += (sa(uv + r1 * vec2(0.7, 0.7)) + sa(uv + r1 * vec2(-0.7, 0.7)) + sa(uv + r1 * vec2(0.7, -0.7)) + sa(uv + r1 * vec2(-0.7, -0.7))) * 0.06;
  a += (sa(uv + vec2(r2.x, 0.0)) + sa(uv - vec2(r2.x, 0.0)) + sa(uv + vec2(0.0, r2.y)) + sa(uv - vec2(0.0, r2.y))) * 0.05;
  a *= uHalo * uAlpha * mix(1.0, pow(smoothstep(0.0, uFadeB, vUv.y), uFadeP), uFadeK);
  if (a < 0.002) discard;
  gl_FragColor = vec4(0.0, 0.0, 0.0, a);
}`;

// 站位：屏幕横向比例；景别：精灵高度（屏高 = 1）与眼睛所在高度（自上而下的比例）
const SLOT = { L: 0.26, C: 0.5, R: 0.74, LL: 0.16, RR: 0.84 };
// 近景（单人）：人物大，站位向中间收，保证整张脸和两侧鬓发在竖屏里（两人同框不用这张表）
const SLOT_CLOSE = { L: 0.38, C: 0.5, R: 0.62, LL: 0.32, RR: 0.68 };
const HEAD_MARGIN = 0.035;   // 单人近景时头部（含两侧鬓发）离画面左右边缘至少留出画面宽度的 3.5%

/** 头部横向范围（静帧 UV）：眼睛上下一条带里不透明像素的最左/最右；按纹理与眼睛位置缓存 */
function headSpan(tex, eye) {
  const key = eye[0] + ',' + eye[1];
  if (tex.userData.headKey === key) return tex.userData.head;
  let span = null;
  try {
    const img = tex.image, w = 96, h = Math.round(96 * (img.height || 3) / (img.width || 2));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, w, h);
    const y0 = Math.max(0, Math.floor((eye[1] - 0.1) * h)), y1 = Math.min(h - 1, Math.ceil((eye[1] + 0.05) * h));
    const d = g.getImageData(0, y0, w, y1 - y0 + 1).data;
    let l = w, r = -1;
    for (let y = 0; y <= y1 - y0; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 60) { if (x < l) l = x; if (x > r) r = x; }
    if (r >= l) span = [l / w, (r + 1) / w];
  } catch (e) { /* 读不到像素就不做保护 */ }
  tex.userData.headKey = key; tex.userData.head = span;
  return span;
}
// up：眼睛比视平线高出多少（屏高比例；越近仰视越明显）
const DIST = { close: { H: 1.12, up: 0.07 }, mid: { H: 0.82, up: 0.045 }, far: { H: 0.6, up: 0.02 } };
const DUO = 0.8;          // 两人同框：各自再缩到约 0.8（相当于镜头退后，以视平线为准）
const DUO_SPREAD = 1.25;  // 两人同框：站位向左右拉开（L 0.26→0.20，R 0.74→0.80）
const HALO = 0.07;        // 轮廓外投影的浓度（黑）
// 底边安全余量（屏高比例）：单人中景/近景的图层底边至少在屏幕下缘以下这么多。
// 覆盖数据驱动的镜头（下俯最多 0.27、推近最多 1.31）、手持呼吸、震动、滚转、醉意晃动、入场的轻微上弹——实测与推算见 QA 报告；
// 玩家拖动环顾 / 陀螺仪的极端俯视再由舞台每帧的“底边保护”精确兜底（stage.js）
const BOTTOM_MARGIN = 0.03;
const DROP_MAX = 0.035;   // 为了让底边出画，脸最多下移这么多；还不够就以眼睛为锚放大
const FADE_LEN = 0.30;    // 底边露在画面里时的渐隐长度（图层高度比例），按露出程度连续启用
// 远景全身立绘（manifest sprites[].full）：两种定尺寸方式（URL ?far= 切换，供对比）
//   head（默认，用户定稿）：头部大小与眼睛位置和原来的远景半身一致（scaleVsHalf、eye 对齐）。脚按透视落在更靠近镜头的地面上，
//          多数在屏幕下缘之外——等同中景的“被屏幕下缘自然裁切”：实到下缘、不渐隐、不画接地阴影；脚在画内的才画接地阴影。
//          不往 ground 线贴靠。脚卡在屏幕下缘附近时一律往下挪到整只出画（见 SHOE_*），不往上露出；head 方式不画接地阴影。
//          这一步按当前帧的镜头做（stage.js guardFeet）：推近、环顾会让脚上下移动，静止站位算好的不够
//   ground：眼睛在视平线（与原来的远景半身同一高度）、脚踩在底图的 ground 线上，按这两点定全身高度（相对身高以脚为锚）
export const SHOE_H = 0.035;         // 鞋高（全身图高度的比例，按 8 张全身图目测：脚踝到鞋底约 3–4%）
export const SHOE_MARGIN = 0.012;    // 离下缘的余量（屏高比例，约 10 px；盖住手持呼吸与轻推的上下浮动）
export const SHOE_SHIFT_MAX = 0.07;  // 脚卡在下缘附近时最多往下挪这么多（屏高比例，约 59 px）：盖住静止时最多的一处（S11.01 约 34 px）
                                     // 再留出手持、轻推、数据里小幅俯仰带来的上下浮动；比这更高（玩家用力往下看）就让脚整只露出
const FULL_HAZE = 0.06;       // 全身远景的空气透视（很轻，只是略融入环境）
const PLATE_H = 1.07;
const R = (a, b) => a + Math.random() * (b - a);

/** 幕布色 → 着色器参数（CbCr 与主通道） */
function keyOf(hex) {
  const c = hexToRGB(hex, [0, 0.694, 0.251]);
  const y = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  const cc = [(c[2] - y) * 0.565, (c[0] - y) * 0.713];
  const ch = c.indexOf(Math.max(...c));
  const mask = [0, 0, 0]; mask[ch] = 1;
  const others = [0, 1, 2].filter(i => i !== ch).map(i => { const m = [0, 0, 0]; m[i] = 1; return m; });
  return { cc, mask, o1: others[0], o2: others[1] };
}
/** 某条视频（idle/talk）的参数：字段可以是统一值，也可以按条 {idle, talk} 给 */
const perClip = (v, kind, dflt) => (v && typeof v === 'object' && !Array.isArray(v) ? (v[kind] ?? v.idle ?? dflt) : (v ?? dflt));

class Actor {
  constructor(layer, spec) {
    this.layer = layer;
    this.id = spec.id;
    this.look = null;
    this.expr = null;
    this.meta = null;
    this.talking = false;
    this.anim = { alpha: 0, ox: 0, oy: 0, scale: 1, blur: 0, dim: 0, mix: 0, vid: 0, vx: 0, front: 1, spot: 0 };
    this.pos = { x: 0, y: 0, H: 1.06, W: 0.7 };
    this.seed = Math.random() * 10;
    this.u = {
      uTime: { value: 0 }, uSeed: { value: this.seed }, uBreath: { value: 1 }, uSway: { value: 1 }, uTalk: { value: 0 }, uEyeY: { value: 0.78 },
      uTexA: { value: null }, uTexB: { value: null }, uVidA: { value: null }, uVidB: { value: null },
      uMix: { value: 0 }, uVidMix: { value: 0 }, uVidX: { value: 0 }, uRect: { value: new T.Vector4(0, 0, 1, 1) }, uRectB: { value: new T.Vector4(0, 0, 1, 1) },
      uPatch: { value: 0 }, uFeather: { value: 0.15 }, uFeatherX: { value: 0.08 },
      uKeyCCa: { value: new T.Vector2() }, uKeyCCb: { value: new T.Vector2() },
      uKeyPa: { value: new T.Vector4(0.14, 0.06, 0.85, 1) }, uKeyPb: { value: new T.Vector4(0.14, 0.06, 0.85, 1) },
      uKeyMask: { value: new T.Vector3(0, 1, 0) }, uO1: { value: new T.Vector3(1, 0, 0) }, uO2: { value: new T.Vector3(0, 0, 1) },
      uVTexel: { value: new T.Vector2(1 / 1080, 1 / 1920) }, uTexel: { value: new T.Vector2(1 / 1024, 1 / 1536) },
      uAlpha: { value: 0 }, uBlur: { value: 0 }, uDim: { value: 0 }, uFadeB: { value: 0.16 }, uExposure: { value: 1 }, uLift: { value: 0.06 },
      uAmb: { value: new T.Vector3(1, 1, 1) }, uAmbAmt: { value: 0 }, uAdjust: { value: new T.Vector3(1, 1, 1) },
      uHazeC: { value: new T.Vector3(0.8, 0.8, 0.8) }, uHazeAmt: { value: 0 }, uFadeP: { value: 1 }, uFadeK: { value: 0 }, uHalo: { value: 0 },
      uRimC: { value: new T.Vector3(1, 0.8, 0.6) }, uRimDir: { value: new T.Vector2(0, 1) }, uRim: { value: 0.6 },
    };
    this.mat = new T.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, uniforms: this.u, transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true });
    this.geo = new T.PlaneGeometry(1, 1, 16, 32);
    this.mesh = new T.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    // 轮廓外投影：与人物共用顶点动画和 uniforms，先于人物绘制
    this.haloMat = new T.ShaderMaterial({ vertexShader: VS, fragmentShader: HALO_FS, uniforms: this.u, transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true });
    this.halo = new T.Mesh(this.geo, this.haloMat);
    this.halo.frustumCulled = false;
    this.footMat = new T.ShaderMaterial({ vertexShader: FOOT_VS, fragmentShader: FOOT_FS, uniforms: { uA: { value: 0 } }, transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true });
    this.footGeo = new T.PlaneGeometry(1, 1);
    this.foot = new T.Mesh(this.footGeo, this.footMat);
    this.foot.frustumCulled = false; this.foot.visible = false;
    layer.group.add(this.foot, this.halo, this.mesh);
    // 视频状态
    this.vids = null;          // { idle:{el,tex,key,p}, talk:{...} }
    this.vGen = 0;             // 每次销毁视频 +1：在途的异步切换据此作废
    this.vOn = false;          // 视频层是否在显示
    this.vBusy = false;        // 正在淡入/淡出/换条
    this.vActive = null;       // 当前显示的那条：'idle' | 'talk'
    this.vHold = false;        // 停在休止帧上
    this.vRetry = 0;
    this.ready = false;
    this.order = 0;
  }

  get tw() { return this.layer.tweens; }
  /** 视频循环对应的表情：manifest 的 video.expr；没写时取 neutral，没有 neutral 就取第一个表情 */
  get vbase() {
    const m = this.meta || {};
    if (m.video && m.video.expr) return m.video.expr;
    const ex = m.exprs || {};
    return ex.neutral ? 'neutral' : (Object.keys(ex)[0] || 'neutral');
  }

  /** 设定造型与表情；返回在纹理就绪后 resolve 的 Promise */
  async setLook(look, expr, dist) {
    const A = this.layer.assets;
    const meta = A.sprite(look);
    if (!meta) return false;
    // 远景且造型有全身立绘：改用全身静帧（只有基础表情、没有循环视频；表情切换忽略）
    const full = dist === 'far' && meta.full && meta.full.src ? meta.full : null;
    const variant = look + (full ? '#full' : '');
    const lookChanged = variant !== this.variant;
    const swapVisible = lookChanged && this.variant && this.look === look && this.anim.alpha > 0.01;   // 同一人半身 ⇄ 全身：先淡出再换
    if (lookChanged && this.vids) this.destroyVideos();
    this.full = full;                                  // 先定下来：淡出期间也不许再起视频
    if (swapVisible) {
      this.swapping = true;
      await this.tw.to(this.anim, { alpha: 0 }, 0.22, ease.inSine);
      this.swapping = false; this.swapIn = true;
      if (this.vids) this.destroyVideos();
    }
    this.meta = meta;
    this.look = look;
    this.variant = variant;
    // adjust：{exposure: EV, temp: -1…+1}，静帧与视频共用；缺省不变（全身图可单独给 adjust，没写的沿用造型的）
    const adj = (full && full.adjust) || meta.adjust || {};
    const k = Math.pow(2, adj.exposure || 0), t = Math.max(-1, Math.min(1, adj.temp || 0));
    const w = [1 + 0.06 * t, 1 + 0.01 * t, 1 - 0.06 * t];
    const wl = 0.2126 * w[0] + 0.7152 * w[1] + 0.0722 * w[2];
    this.u.uAdjust.value.set(k * w[0] / wl, k * w[1] / wl, k * w[2] / wl);
    const exprs = meta.exprs || {};
    const want = full ? (this.expr && !lookChanged ? this.expr : 'full') : exprs[expr] ? expr : exprs.neutral ? 'neutral' : Object.keys(exprs)[0];
    if (!full && expr && !exprs[expr]) this.layer.noteExpr(look, expr);
    const src = full ? full.src : exprs[want];
    const tex = await A.texture(src, this.layer.owner);
    if (!tex) return false;
    const eye = (full && full.eye) || meta.eye || [0.5, 0.22];
    this.eye = eye;
    this.lum = tex.userData.lum ?? 0.4;      // 不透明部分的平均亮度（浅色衣服判断用）
    this.head = headSpan(tex, eye);           // 头部（含鬓发）横向范围，单人近景站位时防止出画
    this.u.uEyeY.value = 1 - eye[1];
    this.u.uTexel.value.set(1 / (tex.userData.w || (full || meta).w || 1024), 1 / (tex.userData.h || (full || meta).h || 1536));
    // 这一角色想要的表情（A 档：默认表情或开口时用视频，其余用静帧）
    this.exprWant = expr || 'neutral';
    if (!this.u.uTexA.value || (lookChanged && this.anim.alpha < 0.01) || (full && lookChanged)) {
      this.u.uTexA.value = tex; this.u.uTexB.value = tex; this.anim.mix = 0;
    } else if (want !== this.expr || lookChanged) {
      // 表情切换：短促交叉淡化
      this.u.uTexB.value = tex;
      this.anim.mix = 0;
      await this.tw.to(this.anim, { mix: 1 }, 0.28, ease.inOutSine);
      this.u.uTexA.value = tex; this.anim.mix = 0;
    }
    this.expr = want;
    this.ready = true;
    return true;
  }

  place(slot, dist, instant) {
    const d = DIST[dist] || DIST.mid;
    const meta = this.meta || {};
    const L = this.layer;
    const aspect = L.aspect;
    const ar = (meta.w && meta.h) ? meta.w / meta.h : 2 / 3;
    if (this.full && dist === 'far') { this.placeFull(slot, instant); return; }
    // 两人同框：左右拉开；缩小有两种做法（URL ?duo=eye 切回 A，供对比）：
    //   bottom（默认，B）：以底边为锚缩到 duoK（0.8–0.9，默认 0.9），两人都实到屏幕下缘，头顶相应降低
    //   eye（A）：以视平线为准缩到 0.8，眼睛仍在视平线附近，底边露在画面里（靠渐隐）
    const duo = L.duo && dist !== 'far';
    const duoBottom = duo && L.duoMode === 'bottom';
    const k = duo && !duoBottom ? DUO : 1;
    let H0 = d.H * k, W0 = H0 * ar;
    const eye = this.eye || [0.5, 0.22];
    // 视平线：manifest 的 eyeline 是底图上的高度（0..1），换算到屏幕；缺省 0.37
    const horizon = 0.5 + ((L.eyeline ?? 0.37) - 0.5) * PLATE_H;
    let sx = ((dist === 'close' && !duo ? SLOT_CLOSE[slot] : null) ?? SLOT[slot] ?? 0.5);
    if (duo) sx = 0.5 + (sx - 0.5) * DUO_SPREAD;
    const ex = (sx - 0.5) * aspect;
    let ey = 0.5 - (horizon - d.up * k);
    let bottom = ey - (1 - eye[1]) * H0;
    // 单人中景/近景（以及“底边为锚”的两人同框）：图层底边必须在屏幕下缘以外 BOTTOM_MARGIN（立绘被屏幕下缘自然裁切，不再渐隐）。
    // 不够时先整体下移（最多 DROP_MAX），仍不够再以眼睛为锚放大——脸的位置与大小尽量少变
    this.cover = (!duo && (dist === 'mid' || dist === 'close')) || duoBottom;
    this.fit = { drop: 0, grow: 1 };
    if (this.cover) {
      const need = bottom - (-0.5 - BOTTOM_MARGIN);
      if (need > 0) {
        const drop = Math.min(need, DROP_MAX), rest = need - drop;
        ey -= drop; bottom -= drop;
        const grow = rest > 0 ? 1 + rest / (ey - bottom) : 1;
        H0 *= grow; W0 *= grow; bottom = ey - (1 - eye[1]) * H0;
        this.fit = { drop, grow };
      }
    }
    // 先按“最高的人”（scale 1）定位，再以图层底边中点为锚按相对身高（以及“底边为锚”的同框缩放）缩小：矮的人头顶自然更低，底边不动
    const s = clamp(Number(meta.scale) || 1, 0.6, 1.2) * (duoBottom ? L.duoK : 1);
    const H = H0 * s, W = W0 * s;
    let x = ex - (eye[0] - 0.5) * W0 * (duoBottom ? L.duoK : 1);
    const y = bottom + H / 2;
    // 单人近景：头部（含两侧鬓发）不许出画——贴边时往里挪（两人同框、中景、远景的站位规则不变）
    if (!duo && dist === 'close' && this.head) {
      const half = aspect / 2 - HEAD_MARGIN * aspect;
      const hl = x + (this.head[0] - 0.5) * W, hr = x + (this.head[1] - 0.5) * W;
      if (hr - hl > 2 * half) x -= (hl + hr) / 2;          // 头比画面还宽：居中
      else if (hl < -half) x += -half - hl;
      else if (hr > half) x -= hr - half;
    }
    this.slot = slot; this.dist = dist;
    const target = { x, y, H, W };
    this.posT = target;                  // 目标站位（截图脚本据此判断站位补间是否走完）
    if (instant || this.swapIn) Object.assign(this.pos, target);
    else this.tw.to(this.pos, target, 1.1, ease.inOutCubic);
  }

  /**
   * 远景全身立绘的站位。先按原来远景半身的规则算出眼睛位置与半身显示高度（含相对身高，以半身底边为锚），
   *   head（默认）：全身高度 = 半身高度 × scaleVsHalf（头部大小一致），眼睛对齐；不贴地面线，只避开“半只鞋卡在下缘”
   *   ground：身高 1 的人眼睛在原位置、脚踩 ground 线，据此定全身高度；相对身高以脚为锚缩小
   * 结果记在 this.footFit（脚底与 ground 线的偏差、贴靠量），QA 脚本据此列出超限的情况。
   */
  placeFull(slot, instant) {
    const L = this.layer, meta = this.meta || {}, f = this.full, d = DIST.far;
    const aspect = L.aspect;
    const halfEye = meta.eye || [0.5, 0.22];
    const horizon = 0.5 + ((L.eyeline ?? 0.37) - 0.5) * PLATE_H;
    const sx = SLOT[slot] ?? 0.5;
    const ex = (sx - 0.5) * aspect;
    const ey1 = 0.5 - (horizon - d.up);                       // 身高 1 的人（半身规则）的眼睛
    const s = clamp(Number(meta.scale) || 1, 0.6, 1.2);
    const fe = f.eye || [0.5, 0.15], footRow = f.foot ?? 0.97, ar = (f.w && f.h) ? f.w / f.h : 0.5625;
    const groundY = L.ground != null ? (0.5 - L.ground) * PLATE_H : null;
    let H, eyeY, snap = 0, dev = null;
    if (L.farMode === 'ground' && groundY != null && ey1 - groundY > 0.05) {
      const H1 = (ey1 - groundY) / (footRow - fe[1]);         // 身高 1：眼睛在原位、脚在地面线
      H = H1 * s;
      eyeY = groundY + (footRow - fe[1]) * H;                  // 以脚为锚缩小：矮的人眼睛更低
      dev = 0;
    } else {
      const bottom = ey1 - (1 - halfEye[1]) * d.H;             // 原远景半身的底边（相对身高以它为锚）
      const halfH = d.H * s;
      eyeY = bottom + (1 - halfEye[1]) * halfH;
      H = halfH * (f.scaleVsHalf || 1.5);
      const footY = eyeY - (footRow - fe[1]) * H;
      if (groundY != null) dev = footY - groundY;              // 只记录（正 = 高于地面线，负 = 低于，即站得更靠近镜头），不贴靠
    }
    const W = H * ar;
    const x = ex - (fe[0] - 0.5) * W;
    const y = eyeY - (0.5 - fe[1]) * H;
    const footY = y + (0.5 - footRow) * H;
    this.footFit = { mode: L.farMode, dev, snap, footY, groundY, H };
    this.cover = false;
    this.fit = { drop: 0, grow: 1 };
    this.slot = slot; this.dist = 'far';
    const target = { x, y, H, W };
    this.posT = target;
    const now = instant || this.swapIn;
    if (now) Object.assign(this.pos, target);
    else this.tw.to(this.pos, target, 1.1, ease.inOutCubic);
  }

  /** 当前图层底边（角色组坐标；含入场/离场的上下位移，相对身高等缩放以底边为锚、不影响底边） */
  bottomY() { return this.pos.y - this.pos.H / 2 + this.anim.oy; }

  enter(style = 'fade') {
    const a = this.anim;
    if (style === 'none') { Object.assign(a, { alpha: 1, ox: 0, oy: 0, scale: 1, blur: 0 }); return Promise.resolve(); }
    if (style === 'step') {
      const side = this.slot === 'L' || this.slot === 'LL' ? -1 : 1;
      Object.assign(a, { alpha: 0, ox: side * 0.16, oy: 0, scale: 0.985, blur: 2 });
      this.tw.to(a, { alpha: 1 }, 0.55, ease.outCubic);
      this.tw.to(a, { blur: 0 }, 0.9, ease.outCubic);
      return this.tw.to(a, { ox: 0, scale: 1 }, 1.05, ease.outCubic, {
        onUpdate: e => { a.oy = Math.sin(e * Math.PI * 2) * 0.006 * (1 - e); },
      });
    }
    Object.assign(a, { alpha: 0, ox: 0, oy: -0.008, scale: 0.988, blur: 5 });
    this.tw.to(a, { blur: 0 }, 1.0, ease.outCubic);
    return this.tw.to(a, { alpha: 1, oy: 0, scale: 1 }, 0.8, ease.outCubic);
  }

  async exit(style = 'fade') {
    const a = this.anim;
    if (style === 'none') { a.alpha = 0; return; }
    if (style === 'step') {
      const side = this.pos.x < 0 ? -1 : 1;
      this.tw.to(a, { alpha: 0 }, 0.75, ease.inCubic);
      await this.tw.to(a, { ox: side * 0.18 }, 0.85, ease.inOutSine);
      return;
    }
    this.tw.to(a, { blur: 4 }, 0.55, ease.inSine);
    await this.tw.to(a, { alpha: 0, oy: 0.004 }, 0.55, ease.inOutSine);
  }

  // ---------------------------------------------------------------- 视频（A 档常驻）
  ensureVideos() {
    if (this.vids) return true;
    const v = this.meta && this.meta.video;
    if (!v || !v.idle) return false;
    const A = this.layer.assets;
    // talk 可以是字符串，也可以是对象 {src, rect, key, sim, blend, talkPatch, feather}
    const talkObj = v.talk && typeof v.talk === 'object' ? v.talk : null;
    this.patch = !!(v.talkPatch || (talkObj && talkObj.talkPatch));
    // rect：视频画面在静帧坐标系中的位置。缺省按“静帧以 contain 方式放在视频画面正中”反推
    const defRect = () => {
      const sw = this.meta.w || 2, sh = this.meta.h || 3, vw = v.w || 1080, vh = v.h || 1920;
      const s = Math.min(vw / sw, vh / sh);
      const w = (sw * s) / vw, h = (sh * s) / vh;
      const x = (1 - w) / 2, y = (1 - h) / 2;
      return [-x / w, -y / h, 1 / w, 1 / h];
    };
    const rectOf = kind => {
      if (kind === 'talk' && talkObj && talkObj.rect) return talkObj.rect;
      if (kind === 'talk' && v.talkRect) return v.talkRect;
      if (Array.isArray(v.rect)) return (kind === 'talk' && this.patch) ? null : v.rect;
      if (v.rect && v.rect[kind]) return v.rect[kind];
      return (kind === 'talk' && this.patch) ? null : defRect();
    };
    const mk = (src, kind) => {
      if (!src) return null;
      const rect = rectOf(kind);
      if (!rect) { console.info('[云绮传] 说话补丁缺 rect，不用补丁：', this.look); this.patch = false; return null; }
      const el = makeVideo(A.url(src));
      const tex = new T.VideoTexture(el);
      tex.colorSpace = T.NoColorSpace;
      tex.generateMipmaps = false;
      tex.minFilter = T.LinearFilter; tex.magFilter = T.LinearFilter;
      const o = kind === 'talk' && talkObj ? talkObj : {};
      const k = keyOf(o.key || perClip(v.key, kind, '#00b140'));
      const rec = { kind, el, tex, ok: true, key: k, rect,
        p: [o.sim ?? perClip(v.sim, kind, 0.14), o.blend ?? perClip(v.blend, kind, 0.06), o.spill ?? perClip(v.spill, kind, 0.85), o.choke ?? perClip(v.choke, kind, 1)] };
      // 出错先把同一地址重设一次再试；再失败才退回静帧
      watchMedia(el, A, 'video', { onFinal: () => { rec.ok = false; } });
      el.addEventListener('ended', () => this.onEnded(rec));
      return rec;
    };
    this.vids = { idle: mk(v.idle, 'idle'), talk: mk(talkObj ? talkObj.src : v.talk, 'talk') };
    if (!this.vids.idle) { this.vids = null; return false; }
    this.u.uPatch.value = this.patch ? 1 : 0;
    // 羽化：下缘约 15%、左右各约 8%（补丁左右会切到袖子和身体）；manifest 可用 feather / featherX 覆盖
    this.u.uFeather.value = (talkObj && talkObj.feather) || v.feather || 0.15;
    this.u.uFeatherX.value = (talkObj && talkObj.featherX) || v.featherX || 0.08;
    this.u.uVTexel.value.set(1 / (v.w || 1080), 1 / (v.h || 1920));
    const k = this.vids.idle.key;
    this.u.uKeyMask.value.fromArray(k.mask); this.u.uO1.value.fromArray(k.o1); this.u.uO2.value.fromArray(k.o2);
    return true;
  }

  bindSlot(slot, rec) {
    const U = this.u;
    const r = rec.rect;
    if (slot === 'A') { U.uVidA.value = rec.tex; U.uKeyCCa.value.fromArray(rec.key.cc); U.uKeyPa.value.fromArray(rec.p); U.uRect.value.set(r[0], r[1], r[2], r[3]); }
    else { U.uVidB.value = rec.tex; U.uKeyCCb.value.fromArray(rec.key.cc); U.uKeyPb.value.fromArray(rec.p); U.uRectB.value.set(r[0], r[1], r[2], r[3]); }
  }

  /** 起播某条：talk 随机偏移与速率；返回在第一帧可用时 resolve 的 Promise（失败 resolve false） */
  play(rec) {
    const el = rec.el;
    el.loop = false;
    if (rec.kind === 'talk') {
      el.playbackRate = R(0.92, 1.08);
      const d = el.duration && isFinite(el.duration) ? el.duration : 5;
      try { el.currentTime = R(0, d * 0.7); } catch (e) { /* */ }
    } else {
      el.playbackRate = 1;
      try { el.currentTime = 0; } catch (e) { /* */ }
    }
    const p = el.play();
    return new Promise(res => {
      let done = false;
      const fin = v => { if (!done) { done = true; res(v); } };
      setTimeout(() => fin(false), 3000);                 // 元素被销毁或卡住时别让调用方永远等下去
      const frame = () => (el.requestVideoFrameCallback ? el.requestVideoFrameCallback(() => fin(true)) : setTimeout(() => fin(true), 60));
      if (p && p.then) p.then(frame, () => fin(false)); else frame();
    });
  }

  wantVideo() {
    if (this.full || this.swapping) return false;   // 全身远景只有静帧；半身 ⇄ 全身切换的淡出期间也不起视频
    if (!this.meta || !this.meta.video || !this.layer.videoAllowed || this.anim.alpha < 0.05 || this.leaving) return false;
    return this.talking || this.exprWant === this.vbase || !(this.meta.exprs || {})[this.exprWant];
  }

  /** 静帧 → 视频（淡入约 0.3 秒） */
  async videoIn() {
    if (!this.ensureVideos()) return;
    if (!this.layer.budget.acquire(this)) { this.vRetry = 1.0; return; }    // 解码预算满了：先靠静帧呼吸，稍后再试
    const kind = this.talking && this.vids.talk && !this.patch ? 'talk' : 'idle';
    const rec = this.vids[kind];
    if (!rec || !rec.ok) { this.layer.budget.release(this); return; }
    this.vBusy = true;
    const gen = this.vGen;
    const ok = await this.play(rec);
    if (gen !== this.vGen) return;                        // 期间换了造型/被销毁
    if (!ok || this.disposed) { this.vBusy = false; this.layer.budget.release(this); if (!ok) this.layer.pendingPlay.add(this); return; }
    this.bindSlot('A', rec); this.anim.vx = 0;
    this.vActive = kind; this.vOn = true; this.vHold = false;
    await this.tw.to(this.anim, { vid: 1 }, 0.3, ease.inOutSine);
    if (gen === this.vGen) this.vBusy = false;
  }

  /** 视频 → 表情静帧（约 0.3 秒），然后停掉解码 */
  async videoOut() {
    this.vBusy = true;
    const gen = this.vGen;
    await this.tw.to(this.anim, { vid: 0 }, 0.3, ease.inOutSine);
    if (gen !== this.vGen) return;
    if (this.vids) for (const k of ['idle', 'talk']) { const r = this.vids[k]; if (r) { try { r.el.pause(); } catch (e) { /* */ } } }
    this.vOn = false; this.vActive = null; this.vHold = false; this.anim.vx = 0; this.patchOn = false;
    this.layer.budget.release(this);
    this.vBusy = false;
  }

  /** 说话补丁淡入：idle 继续播，补丁叠在头到胸口 */
  async patchIn() {
    const rec = this.vids.talk;
    this.vBusy = true;
    const gen = this.vGen;
    const ok = await this.play(rec);
    if (gen !== this.vGen) return;
    if (!ok || this.disposed || !this.vOn) { this.vBusy = false; return; }
    this.bindSlot('B', rec);
    this.patchOn = true;
    // 补丁与底下 idle 的表情可能不同（如 04_a：talk 是 soft、idle 带笑），过渡放柔：约 0.35 秒
    await this.tw.to(this.anim, { vx: 1 }, (this.meta.video && this.meta.video.xfade) || 0.35, ease.inOutSine);
    if (gen === this.vGen) this.vBusy = false;
  }

  async patchOut() {
    this.vBusy = true;
    const gen = this.vGen;
    await this.tw.to(this.anim, { vx: 0 }, (this.meta.video && this.meta.video.xfade) || 0.35, ease.inOutSine);
    if (gen !== this.vGen) return;
    const r = this.vids && this.vids.talk;
    if (r) { try { r.el.pause(); } catch (e) { /* */ } }
    this.patchOn = false;
    this.vBusy = false;
  }

  /** idle ⇄ talk：两路同时解码约 0.25 秒交叉淡化 */
  async switchTo(kind) {
    const rec = this.vids[kind], old = this.vids[this.vActive];
    if (!rec || !rec.ok) return;
    this.vBusy = true;
    const gen = this.vGen;
    const ok = await this.play(rec);
    if (gen !== this.vGen) return;
    if (!ok || this.disposed || !this.vOn) { this.vBusy = false; return; }
    this.bindSlot('B', rec);
    this.anim.vx = 0;
    await this.tw.to(this.anim, { vx: 1 }, (this.meta.video && this.meta.video.xfade) || 0.25, ease.inOutSine);
    if (gen !== this.vGen) return;
    this.bindSlot('A', rec); this.anim.vx = 0;
    if (old && old !== rec) { try { old.el.pause(); } catch (e) { /* */ } }
    this.vActive = kind; this.vHold = false;
    this.vBusy = false;
  }

  /** 一遍播完：idle 在休止帧上随机停 0–2.5 秒再播；talk 立刻换个起点再播 */
  onEnded(rec) {
    if (this.patch && rec.kind === 'talk') { if (this.vOn && this.patchOn && this.talking && !this.disposed) this.play(rec); return; }
    if (!this.vOn || rec.kind !== this.vActive || this.disposed) return;
    if (rec.kind === 'talk') { if (this.talking) this.play(rec); return; }
    this.vHold = true;
    clearTimeout(this.holdTimer);
    this.holdTimer = setTimeout(() => {
      if (!this.vOn || this.vActive !== 'idle' || this.disposed) return;
      this.vHold = false;
      this.play(rec);
    }, R(0, 2500));
  }

  setTalking(on) { this.talking = on; }

  destroyVideos() {
    clearTimeout(this.holdTimer);
    this.vGen = (this.vGen || 0) + 1;       // 让所有在途的异步切换作废
    this.vBusy = false;
    if (!this.vids) return;
    for (const k of ['idle', 'talk']) { const r = this.vids[k]; if (r) { destroyVideo(r.el); r.tex.dispose(); } }
    this.vids = null; this.vOn = false; this.vActive = null; this.anim.vid = 0; this.anim.vx = 0; this.patchOn = false;
    this.u.uVidA.value = null; this.u.uVidB.value = null;
    this.layer.budget.release(this);
  }

  updateVideo(dt) {
    if (!this.meta || !this.meta.video || this.vBusy) return;
    if (this.vRetry > 0) { this.vRetry -= dt; return; }
    const want = this.wantVideo();
    if (want && !this.vOn && !this.layer.pendingPlay.has(this)) { this.videoIn(); return; }
    if (!want && this.vOn) { this.videoOut(); return; }
    if (this.vOn && this.patch) {
      const wantTalk = this.talking && this.vids.talk && this.vids.talk.ok;
      if (wantTalk && !this.patchOn) this.patchIn();
      else if (!wantTalk && this.patchOn) this.patchOut();
      return;
    }
    if (this.vOn) {
      const k = this.talking && this.vids.talk && this.vids.talk.ok ? 'talk' : 'idle';
      if (k !== this.vActive) this.switchTo(k);
    }
  }

  update(dt, env) {
    const u = this.u, a = this.anim, p = this.pos;
    u.uTime.value += dt;
    this.updateVideo(dt);
    // 视频在动时着色器只留很轻的摇晃；停在休止帧或静帧时呼吸照常
    const live = a.vid * (this.vHold ? 0.2 : 1);
    u.uBreath.value = 1 - live * 0.85;
    u.uSway.value = 1 - live * 0.6;
    const talkLevel = this.talking ? (0.35 + 0.65 * (env.voiceLevel || 0)) : 0;
    u.uTalk.value += ((talkLevel * (1 - a.vid * 0.8)) - u.uTalk.value) * (1 - Math.exp(-dt * 10));
    u.uMix.value = a.mix;
    u.uVidMix.value = a.vid;
    u.uVidX.value = a.vx;
    u.uAlpha.value = a.alpha * (this.ready ? 1 : 0);
    u.uBlur.value = a.blur + a.dim * 4;
    u.uDim.value = a.dim;
    // 两人同框：说话的人在前、略大；另一个略退后（以底边为锚）
    const duo = this.layer.duo && this.dist !== 'far';
    const s = a.scale * (duo ? 0.95 + 0.07 * a.front : 1);
    this.mesh.position.set(p.x + a.ox, p.y + a.oy - (1 - s) * p.H * 0.5, 0);
    this.mesh.scale.set(p.W * s, p.H * s, 1);
    this.halo.position.copy(this.mesh.position); this.halo.scale.copy(this.mesh.scale);
    // 底部渐隐只在底边真的露在画面里时启用，按露出程度（舞台每帧按屏幕坐标算好的 exposeK）连续过渡；
    // 底边在画外时为 0：人物一直实到屏幕下缘（立绘被屏幕自然裁切）。远景再加空气透视
    const far = this.dist === 'far' ? 1 : 0;
    u.uFadeB.value = FADE_LEN;
    u.uFadeP.value = 1.7;
    u.uFadeK.value = this.full ? 0 : (this.exposeK ?? (this.cover ? 0 : 1));   // 全身图没有截断线，不渐隐
    u.uHazeAmt.value = (this.full ? FULL_HAZE : 0.13) * far;
    // 全身远景：脚下一块很软的接地阴影
    // 全身远景：避开“半只鞋卡在下缘”的上下挪动（舞台按当前镜头算好的 shoeNudge，角色组坐标）
    if (this.full && this.shoeNudge) { this.mesh.position.y += this.shoeNudge; this.halo.position.y = this.mesh.position.y; }
    if (this.full && this.footFit && this.feetOnScreen && this.footFit.mode === 'ground') {     // 接地阴影只在 ground 方式（脚踩地面线）画
      const fw = p.W * s * 0.62;
      this.foot.visible = a.alpha > 0.01;
      this.foot.position.set(p.x + a.ox + (((this.full.eye || [0.5])[0]) - 0.5) * p.W * s * 0.3, this.footFit.footY + a.oy + (this.shoeNudge || 0) + 0.004, 0);
      this.foot.scale.set(fw, fw * 0.16, 1);
      this.footMat.uniforms.uA.value = 0.3 * a.alpha;
    } else this.foot.visible = false;
    if (env.haze) u.uHazeC.value.fromArray(env.haze);
    u.uHalo.value = HALO * (this.ready ? 1 : 0);
    const g = env.grade;
    u.uAmb.value.fromArray(g.charAmbient || [1, 1, 1]);
    u.uAmbAmt.value = Math.min(0.05, g.charAmbientAmt || 0);
    u.uLift.value = g.charLift ?? 0.06;
    u.uRim.value = (g.rim ?? 0.35) * (env.rimMul ?? 1);
    u.uExposure.value = env.charExposure ?? 1.05;
    // 边缘光颜色固定为白/极浅暖白（不取光源的彩色）
    u.uRimC.value.fromArray(g.rimColor || [1, 0.98, 0.95]);
    if (env.key) {
      const ex = p.x + (this.eye ? (this.eye[0] - 0.5) * p.W : 0);
      const ey = p.y + (this.eye ? (0.5 - this.eye[1]) * p.H : 0.3);
      const dx = env.key.wx - ex, dy = env.key.wy - ey;
      const len = Math.hypot(dx, dy) || 1;
      u.uRimDir.value.set(dx / len, dy / len);
    } else {
      u.uRimDir.value.set(0.3, 0.95);
    }
  }

  eyeWorld() {
    const p = this.pos;
    return [p.x + ((this.eye ? this.eye[0] : 0.5) - 0.5) * p.W, p.y + (0.5 - (this.eye ? this.eye[1] : 0.22)) * p.H];
  }

  dispose() {
    this.disposed = true;
    this.destroyVideos();
    this.layer.group.remove(this.mesh, this.halo, this.foot);
    this.geo.dispose(); this.mat.dispose(); this.haloMat.dispose(); this.footGeo.dispose(); this.footMat.dispose();
  }
}

export class CharacterLayer {
  constructor(group, { assets, tweens, budget }) {
    this.group = group;
    this.assets = assets;
    this.tweens = tweens;
    this.budget = budget;
    this.actors = new Map();
    this.aspect = 0.5625;
    this.eyeline = null;
    this.owner = 'misc';
    this.videoAllowed = false;     // 首次点按之后才允许播放视频
    this.pendingPlay = new Set();
    this.focusId = null;
    this.focusMode = 'char';
    this.warned = new Set();
    this.duo = false;          // 两个及以上（非远景）人物同框
    this.duoMode = 'bottom';   // 两人同框的缩小方式：'bottom'（以底边为锚，默认）| 'eye'（以视平线为准，?duo=eye 对比用）
    this.duoK = 0.9;           // 'bottom' 方式的缩放系数（0.8–0.9；0.9 时三个同框画面两张脸都不重叠）
    this.farMode = 'head';     // 远景全身立绘的定尺寸方式：'head'（头部大小与原远景一致，默认）| 'ground'（脚踩地面线，?far=ground）
    this.ground = null;        // 当前底图的地面线（manifest plates[].ground，自上而下 0..1）
    this.frontId = null;       // 两人同框时在前面的人（最近一个说话的人）
  }
  has(id) { const a = this.actors.get(id); return !!(a && !a.leaving); }

  /** stage.chars：整体替换在场角色 */
  async setCast(list) {
    const want = new Map();
    for (const c of list || []) if (c && c.id) want.set(c.id, c);
    // 离场
    for (const [id, a] of this.actors) {
      if (!want.has(id) && !a.leaving) {
        a.leaving = true;
        a.exit(a.outStyle || 'fade').then(() => { a.dispose(); if (this.actors.get(id) === a) this.actors.delete(id); });
      }
    }
    // 两人同框（≥2 个非远景人物）：先定构图再站位，这样新入场的人直接站到同框的位置
    const rank = { far: 0, mid: 1, close: 2 };
    const near = [...want.values()].filter(c => this.assets.sprite(c.look) && (c.dist || 'mid') !== 'far');
    this.duo = near.length >= 2;
    if (this.duo && !near.some(c => c.id === this.frontId)) {
      const pick = [...near].map((c, i) => [c, i]).sort((x, y) => (rank[y[0].dist || 'mid'] ?? 1) - (rank[x[0].dist || 'mid'] ?? 1) || x[1] - y[1])[0];
      this.frontId = pick ? pick[0].id : null;
    }
    const frontOf = id => (!this.duo || id === this.frontId ? 1 : 0);
    // 入场 / 更新
    const jobs = [];
    let order = 0;
    for (const [id, c] of want) {
      const look = c.look;
      if (!this.assets.sprite(look)) {
        if (!this.warned.has(look)) { this.warned.add(look); console.info('[云绮传] 缺角色图，不显示：', id, look); }
        continue;
      }
      let a = this.actors.get(id);
      if (a && a.leaving) { a.dispose(); this.actors.delete(id); a = null; }
      const isNew = !a;
      if (isNew) { a = new Actor(this, c); this.actors.set(id, a); a.anim.front = frontOf(id); }
      else if (Math.abs(a.anim.front - frontOf(id)) > 0.01) this.tweens.to(a.anim, { front: frontOf(id) }, 0.55, ease.inOutSine);
      a.outStyle = c.out || 'fade';
      a.order = order++;
      jobs.push((async () => {
        const ok = await a.setLook(look, c.expr || 'neutral', c.dist || 'mid');
        if (!ok) { a.dispose(); this.actors.delete(id); return; }
        a.place(c.slot || 'C', c.dist || 'mid', isNew);
        if (a.swapIn) { a.swapIn = false; this.tweens.to(a.anim, { alpha: 1 }, 0.35, ease.outSine); }
        if (isNew) await a.enter(c.in || 'fade');
      })());
    }
    this.sortOrder();
    await Promise.all(jobs);
    this.sortOrder();                    // 景别在站位时才确定
  }

  sortOrder() {
    // 远景最后；两人同框时前面的人（说话的人）在最上；其余近的在前、同景别按出场顺序
    const rank = { far: 0, mid: 1, close: 2 };
    const fr = a => (this.duo && a.dist !== 'far' ? (a.id === this.frontId ? 1 : 0) : 0);
    const list = [...this.actors.values()].sort((x, y) => (x.dist === 'far' ? 0 : 1) - (y.dist === 'far' ? 0 : 1) || fr(x) - fr(y) || (rank[x.dist] ?? 1) - (rank[y.dist] ?? 1) || x.order - y.order);
    list.forEach((a, i) => { a.foot.renderOrder = 10 + i * 3; a.halo.renderOrder = 11 + i * 3; a.mesh.renderOrder = 12 + i * 3; });
  }

  /**
   * 身后背景的局部压暗（在背景调色里做，不碰人物颜色）：焦点人物；没有焦点且只有一个人在场时就是他。
   * 返回最多两块：{ x, y, rx, ry（角色组世界坐标）, k（0..1 强度，已乘透明度与人物浅色程度）}
   */
  spots(dt) {
    const live = [...this.actors.values()].filter(a => !a.leaving && a.ready);
    const focus = (this.focusId && this.actors.get(this.focusId)) || (live.length === 1 ? live[0] : null);
    const out = [];
    for (const a of this.actors.values()) {
      const want = a === focus && this.focusMode !== 'bg' && !a.leaving ? 1 : 0;
      a.anim.spot += (want - a.anim.spot) * (1 - Math.exp(-dt * 2.2));
      if (a.anim.spot < 0.01 || a.anim.alpha < 0.01) continue;
      const p = a.pos, e = a.eye || [0.5, 0.22];
      const ex = p.x + (e[0] - 0.5) * p.W, ey = p.y + (0.5 - e[1]) * p.H;
      const light = clamp((a.lum - 0.36) / 0.22, 0, 1);      // 浅色衣服才需要：深色人物压暗身后反而减少分离
      out.push({ x: ex, y: ey - p.H * 0.22, rx: p.W * 0.62, ry: p.H * 0.62, k: a.anim.spot * a.anim.alpha * light });
    }
    return out.sort((x, y) => y.k - x.k).slice(0, 2);
  }

  speak(id) {
    for (const [k, a] of this.actors) a.setTalking(k === id);
  }

  /** 缺表情静帧：用默认表情顶上，控制台列一次 */
  noteExpr(look, expr) {
    const k = look + '/' + expr;
    if (this.warned.has(k)) return;
    this.warned.add(k);
    console.info('[云绮传] 缺表情静帧，用默认表情：', k);
  }

  /** 焦点：char 模式下说话者清晰、其余变暗虚化；bg 模式全体虚化 */
  setFocus(id, mode = 'char') {
    this.focusId = id; this.focusMode = mode;
    // 两人同框：谁说话谁到前面（不说话时保持上一位在前）
    if (this.duo && id && this.actors.has(id) && id !== this.frontId) {
      this.frontId = id;
      for (const [k, a] of this.actors) this.tweens.to(a.anim, { front: k === id ? 1 : 0 }, 0.55, ease.inOutSine);
      this.sortOrder();
    }
    for (const [k, a] of this.actors) {
      const dim = mode === 'bg' ? 0.6 : (id && k !== id && this.actors.size > 1 ? 1 : 0);
      if (Math.abs(a.anim.dim - dim) > 0.01) this.tweens.to(a.anim, { dim }, 0.45, ease.inOutSine);
    }
  }

  focusPoint() {
    const a = (this.focusId && this.actors.get(this.focusId)) || [...this.actors.values()].find(x => !x.leaving);
    return a ? a.eyeWorld() : null;
  }

  enableVideo() {
    this.videoAllowed = true;
    this.pendingPlay.clear();
  }

  clear(instant) {
    this.duo = false; this.frontId = null;
    for (const [id, a] of [...this.actors]) {
      if (instant) { a.dispose(); this.actors.delete(id); }
      else if (!a.leaving) {
        a.leaving = true;
        a.exit('fade').then(() => { a.dispose(); if (this.actors.get(id) === a) this.actors.delete(id); });
      }
    }
  }

  /** 画幅变化后重新站位 */
  relayout() {
    for (const a of this.actors.values()) if (a.slot) a.place(a.slot, a.dist, true);
  }


  update(dt, env) {
    for (const a of this.actors.values()) a.update(dt, env);
  }

  get videoCount() { return this.budget.used; }
}
