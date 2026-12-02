// 后期处理（自写全屏 pass，不依赖 three/examples）：
//   背景层 → 景深虚化（背景单独模糊） → 合成前景（角色/粒子/手/镜） → 全帧虚焦（睁眼用）
//   → 泛光（13 点下采样 + 帐篷上采样） → 终合成：调色、暗角、颗粒、色差、遮幅、眼睑、黑场。
const T = window.YQThree;

const VS = /* glsl */`
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const FS_COPY = /* glsl */`
uniform sampler2D tSrc; varying vec2 vUv;
void main(){ gl_FragColor = vec4(texture2D(tSrc, vUv).rgb, 1.0); }`;

// 9 点高斯（线性采样合并成 5 次取样）
const FS_BLUR = /* glsl */`
uniform sampler2D tSrc; uniform vec2 uDir; varying vec2 vUv;
void main(){
  vec3 c = texture2D(tSrc, vUv).rgb * 0.2270270270;
  c += texture2D(tSrc, vUv + uDir * 1.3846153846).rgb * 0.3162162162;
  c += texture2D(tSrc, vUv - uDir * 1.3846153846).rgb * 0.3162162162;
  c += texture2D(tSrc, vUv + uDir * 3.2307692308).rgb * 0.0702702703;
  c += texture2D(tSrc, vUv - uDir * 3.2307692308).rgb * 0.0702702703;
  gl_FragColor = vec4(c, 1.0);
}`;

// 13 点下采样（Jimenez 2014）；第一级带软阈值预滤波
const FS_DOWN = /* glsl */`
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uPre; uniform float uThreshold; uniform float uKnee;
varying vec2 vUv;
vec3 S(vec2 o){ return texture2D(tSrc, vUv + o * uTexel).rgb; }
vec3 prefilter(vec3 c){
  float br = max(c.r, max(c.g, c.b));
  float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  float w = max(soft, br - uThreshold) / max(br, 1e-4);
  return c * w;
}
void main(){
  vec3 a = S(vec2(-2., 2.)), b = S(vec2(0., 2.)), c = S(vec2(2., 2.));
  vec3 d = S(vec2(-1., 1.)), e = S(vec2(1., 1.));
  vec3 f = S(vec2(-2., 0.)), g = S(vec2(0., 0.)), h = S(vec2(2., 0.));
  vec3 i = S(vec2(-1., -1.)), j = S(vec2(1., -1.));
  vec3 k = S(vec2(-2., -2.)), l = S(vec2(0., -2.)), m = S(vec2(2., -2.));
  vec3 o = g * 0.125 + (a + c + k + m) * 0.03125 + (b + f + h + l) * 0.0625 + (d + e + i + j) * 0.125;
  if (uPre > 0.5) o = prefilter(min(o, vec3(8.0)));
  gl_FragColor = vec4(o, 1.0);
}`;

const FS_UP = /* glsl */`
uniform sampler2D tLow; uniform sampler2D tHigh; uniform vec2 uTexel; uniform float uScatter;
varying vec2 vUv;
vec3 L(vec2 o){ return texture2D(tLow, vUv + o * uTexel).rgb; }
void main(){
  vec3 up = L(vec2(0.)) * 4.0
    + (L(vec2(-1., 0.)) + L(vec2(1., 0.)) + L(vec2(0., -1.)) + L(vec2(0., 1.))) * 2.0
    + (L(vec2(-1., -1.)) + L(vec2(1., -1.)) + L(vec2(-1., 1.)) + L(vec2(1., 1.)));
  up /= 16.0;
  gl_FragColor = vec4(texture2D(tHigh, vUv).rgb + up * uScatter, 1.0);
}`;

// 背景层调色（与人物层分开）：景深虚化 + 自动曝光/白平衡中和 + 轻微色温倾向 + 夜景偏蓝（只在这里）
// 人物在场时背景虚化、略提亮、对比略降，让人物从背景里跳出来。
const FS_BG = /* glsl */`
uniform sampler2D tSharp; uniform sampler2D tBlur; uniform float uDof; uniform float uDim;
uniform vec3 uGain;            // 自动曝光 × 白平衡中和 × 色温倾向 × 曝光
uniform float uSat, uContrast, uLift, uNight;
uniform vec4 uSpotA, uSpotB;   // 焦点人物身后的局部压暗：中心 uv、半径 uv
uniform vec2 uSpotK;           // 两块的强度（已含 10–15% 的上限）
varying vec2 vUv;
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main(){
  vec3 c = mix(texture2D(tSharp, vUv).rgb, texture2D(tBlur, vUv).rgb, uDof);
  c *= uGain;
  // 暗部只抬不压
  c = c + uLift * (1.0 - c) * (1.0 - smoothstep(0.0, 0.5, luma(c)));
  float l = luma(c);
  c = mix(vec3(l), c, uSat);
  c = (c - 0.5) * uContrast + 0.5;
  // 夜景：暗部与中间调偏深蓝，亮处（灯火、窗光）不动
  vec3 nightCol = vec3(0.62, 0.74, 1.05);
  c *= mix(vec3(1.0), mix(nightCol, vec3(1.0), smoothstep(0.15, 0.75, l)), uNight);
  // 人物身后：范围大、边缘软的压暗 + 略降饱和（只在背景层，人物颜色不受影响）
  if (uSpotK.x + uSpotK.y > 0.001) {
    float wa = smoothstep(1.0, 0.0, length((vUv - uSpotA.xy) / max(uSpotA.zw, vec2(1e-3))));
    float wb = smoothstep(1.0, 0.0, length((vUv - uSpotB.xy) / max(uSpotB.zw, vec2(1e-3))));
    float w = max(wa * uSpotK.x, wb * uSpotK.y);
    c = mix(c, vec3(luma(c)), w * 0.8);
    c *= 1.0 - w;
  }
  gl_FragColor = vec4(max(c, 0.0) * uDim, 1.0);
}`;

// 终合成：整屏不做色彩罩染、不压暗。只有：虚焦（睁眼）、高调柔光泛光、极轻暗角、眼睑、遮幅、黑场。
const FS_FINAL = /* glsl */`
uniform sampler2D tMain; uniform sampler2D tBloom; uniform sampler2D tSoft;
uniform float uDefocus, uBloom, uExposure, uTime, uGrain, uVignette, uLetterbox, uLid, uLidY, uWarm, uFade, uAspect, uDpr, uCA;
uniform vec3 uInk;
varying vec2 vUv;

float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main(){
  vec2 uv = vUv;
  vec2 q = uv - 0.5;
  vec3 c;
  if (uCA > 0.001) {
    vec2 ca = q * dot(q, q) * uCA * 0.012;
    c = vec3(texture2D(tMain, uv - ca).r, texture2D(tMain, uv).g, texture2D(tMain, uv + ca).b);
  } else c = texture2D(tMain, uv).rgb;
  if (uDefocus > 0.001) c = mix(c, texture2D(tSoft, uv).rgb, clamp(uDefocus, 0.0, 1.0));
  // 开场半睁眼（uWarm 0..1，其余时候为 0）：暗处更沉、亮处成团，偏暖橙——糊成一片的喜房里，灯火和窗光是一团团暖色光斑
  if (uWarm > 0.001) c = mix(c, pow(c, vec3(1.7)) * vec3(1.52, 1.1, 0.72), uWarm);
  // 柔光：屏幕叠加式合成（亮处不会被顶成死白，五官不被糊掉）
  vec3 b = texture2D(tBloom, uv).rgb * uBloom;
  c = 1.0 - (1.0 - c) * (1.0 - min(b, vec3(1.0)));
  c *= uExposure;
  c = clamp(c, 0.0, 1.0);

  // 极轻暗角
  if (uVignette > 0.001) {
    vec2 vq = q; vq.x *= uAspect * 1.25;
    float v = smoothstep(0.95, 0.18, length(vq) * 1.08);
    c *= mix(1.0, v, uVignette);
  }
  // 颗粒（默认关闭）
  if (uGrain > 0.0005) {
    float g = hash12(floor(gl_FragCoord.xy / max(uDpr * 0.9, 1.0)) + fract(uTime * 7.31) * 517.0) - 0.5;
    c += g * uGrain;
  }

  // 眼睑：上睑下落得多、下睑上抬得少；合拢处透出暗红的光
  if (uLid > 0.001) {
    vec2 p = uv - vec2(0.5, 0.5 - 0.12 * uLid + uLidY);     // uLidY：眼缝上移（只有开场半睁眼用，其余为 0）
    p.x *= uAspect;
    float w = 0.62;
    float hx = sqrt(max(0.0, 1.0 - (p.x * p.x) / (w * w)));
    float open = 1.0 - uLid;
    float h = open * 0.78 * hx;
    float d = abs(p.y) - h;
    float soft = 0.012 + 0.07 * uLid;
    float mask = 1.0 - smoothstep(-soft, soft, d);
    c *= 1.0 - 0.55 * smoothstep(-0.10, 0.0, d) * uLid;
    vec3 lidc = vec3(0.075, 0.022, 0.016) * (0.5 + 0.5 * uExposure) * (1.0 - 0.25 * uLid);
    c = mix(lidc, c, mask);
  }

  // 电影遮幅
  if (uLetterbox > 0.0005) {
    float px = 1.0 / 900.0;
    float bar = smoothstep(uLetterbox - px, uLetterbox + px, uv.y) * smoothstep(uLetterbox - px, uLetterbox + px, 1.0 - uv.y);
    c = mix(uInk * 0.6, c, bar);
  }
  c = mix(c, uInk * 0.5, uFade);
  gl_FragColor = vec4(c, 1.0);
}`;

export class Post {
  constructor(renderer) {
    this.r = renderer;
    const ext = renderer.extensions;
    const hdr = ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float');
    this.type = hdr ? T.HalfFloatType : T.UnsignedByteType;
    this.hdr = hdr;
    const mk = () => new T.WebGLRenderTarget(4, 4, {
      type: this.type, depthBuffer: false, stencilBuffer: false,
      minFilter: T.LinearFilter, magFilter: T.LinearFilter, generateMipmaps: false,
      wrapS: T.ClampToEdgeWrapping, wrapT: T.ClampToEdgeWrapping,
    });
    this.rtBg = mk(); this.rtMain = mk();
    this.rtHalfA = mk(); this.rtHalfB = mk();
    this.rtQA = mk(); this.rtQB = mk();
    this.down = [mk(), mk(), mk(), mk(), mk()];
    this.up = [mk(), mk(), mk(), mk()];

    this.cam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadScene = new T.Scene();
    this.quad = new T.Mesh(new T.PlaneGeometry(2, 2), null);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    const M = (fs, uniforms) => new T.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false });
    this.mCopy = M(FS_COPY, { tSrc: { value: null } });
    this.mBlur = M(FS_BLUR, { tSrc: { value: null }, uDir: { value: new T.Vector2() } });
    this.mDown = M(FS_DOWN, { tSrc: { value: null }, uTexel: { value: new T.Vector2() }, uPre: { value: 0 }, uThreshold: { value: 0.7 }, uKnee: { value: 0.3 } });
    this.mUp = M(FS_UP, { tLow: { value: null }, tHigh: { value: null }, uTexel: { value: new T.Vector2() }, uScatter: { value: 0.85 } });
    this.mBg = M(FS_BG, { tSharp: { value: null }, tBlur: { value: null }, uDof: { value: 0 }, uDim: { value: 1 },
      uGain: { value: new T.Vector3(1, 1, 1) }, uSat: { value: 1 }, uContrast: { value: 1 }, uLift: { value: 0 }, uNight: { value: 0 },
      uSpotA: { value: new T.Vector4(0.5, 0.5, 0.3, 0.3) }, uSpotB: { value: new T.Vector4(0.5, 0.5, 0.3, 0.3) }, uSpotK: { value: new T.Vector2(0, 0) } });
    this.mFinal = M(FS_FINAL, {
      tMain: { value: null }, tBloom: { value: null }, tSoft: { value: null },
      uDefocus: { value: 0 }, uBloom: { value: 0.6 }, uExposure: { value: 1 }, uTime: { value: 0 },
      uGrain: { value: 0.045 }, uVignette: { value: 0.35 }, uLetterbox: { value: 0 }, uLid: { value: 0 }, uLidY: { value: 0 }, uWarm: { value: 0 },
      uFade: { value: 0 }, uAspect: { value: 0.5 }, uDpr: { value: 1 }, uCA: { value: 0.3 },
      uInk: { value: new T.Vector3(0.078, 0.063, 0.055) },
    });
    this.w = 4; this.h = 4;
  }

  setSize(w, h, dpr) {
    this.w = w; this.h = h; this.dpr = dpr;
    this.rtBg.setSize(w, h); this.rtMain.setSize(w, h);
    const hw = Math.max(2, w >> 1), hh = Math.max(2, h >> 1);
    this.rtHalfA.setSize(hw, hh); this.rtHalfB.setSize(hw, hh);
    const qw = Math.max(2, w >> 2), qh = Math.max(2, h >> 2);
    this.rtQA.setSize(qw, qh); this.rtQB.setSize(qw, qh);
    let dw = w, dh = h;
    for (let i = 0; i < this.down.length; i++) {
      dw = Math.max(2, dw >> 1); dh = Math.max(2, dh >> 1);
      this.down[i].setSize(dw, dh);
      if (i < this.up.length) this.up[i].setSize(dw, dh);
    }
  }

  pass(mat, target) {
    this.quad.material = mat;
    this.r.setRenderTarget(target);
    this.r.render(this.quadScene, this.cam);
  }

  /** 把 src 模糊进 (A,B) 这对目标，结果在 A */
  blur(src, A, B, radius, iterations = 2) {
    this.mCopy.uniforms.tSrc.value = src;
    this.pass(this.mCopy, A);
    const tw = 1 / A.width, th = 1 / A.height;
    for (let i = 0; i < iterations; i++) {
      const r = radius * (1 + i * 0.75);
      this.mBlur.uniforms.tSrc.value = A.texture; this.mBlur.uniforms.uDir.value.set(tw * r, 0);
      this.pass(this.mBlur, B);
      this.mBlur.uniforms.tSrc.value = B.texture; this.mBlur.uniforms.uDir.value.set(0, th * r);
      this.pass(this.mBlur, A);
    }
    return A.texture;
  }

  /**
   * 一帧的完整合成。
   * p: { dof, bgDim, defocus, bloom, threshold, exposure, grain, vignette, letterbox, lid, fade, time, aspect, grade }
   */
  render(bgScene, fgScene, camera, p) {
    const r = this.r;
    r.setClearColor(0x000000, 1);
    // 1. 背景层
    r.setRenderTarget(this.rtBg); r.clear(); r.render(bgScene, camera);
    // 2. 景深：背景单独模糊
    let blurTex = this.rtBg.texture;
    if (p.dof > 0.003) blurTex = this.blur(this.rtBg.texture, this.rtHalfA, this.rtHalfB, 1.2 + p.dof * 3.0, 2);
    // 3. 合成主画面
    this.mBg.uniforms.tSharp.value = this.rtBg.texture;
    this.mBg.uniforms.tBlur.value = blurTex;
    this.mBg.uniforms.uDof.value = Math.min(1, p.dof * 1.15);
    this.mBg.uniforms.uDim.value = p.bgDim;
    const bu = this.mBg.uniforms, bg = p.bg;
    bu.uGain.value.fromArray(bg.gain); bu.uSat.value = bg.sat; bu.uContrast.value = bg.contrast; bu.uLift.value = bg.lift; bu.uNight.value = bg.night;
    const sp = bg.spots || [];
    bu.uSpotK.value.set(sp[0] ? sp[0].k : 0, sp[1] ? sp[1].k : 0);
    if (sp[0]) bu.uSpotA.value.fromArray(sp[0].uv);
    if (sp[1]) bu.uSpotB.value.fromArray(sp[1].uv);
    this.pass(this.mBg, this.rtMain);
    r.setRenderTarget(this.rtMain);
    r.render(fgScene, camera);
    // 4. 全帧虚焦（睁眼、晕眩）
    let soft = this.rtMain.texture;
    //    blurR：指定模糊半径（开场半睁眼用较小的半径、全量混合：很糊但还认得出灯火的光斑）；缺省按 defocus 算
    if (p.defocus > 0.003) soft = this.blur(this.rtMain.texture, this.rtQA, this.rtQB, p.blurR || 1.5 + p.defocus * 2.5, 3);
    // 5. 泛光：默认只从背景层（底图 + 光源）取高光——灯火会漫过人物轮廓，但白衣服自己不发光；
    //    放高潮镜头时从整帧取
    const g = p.grade;
    this.mDown.uniforms.uThreshold.value = p.threshold;
    this.mDown.uniforms.uKnee.value = 0.18;
    // 高调柔光：整帧取高光（皮肤高光、白衣、灯火、窗光都有一圈柔和光晕），阈值略高、半径大、强度克制
    let src = this.rtMain;
    for (let i = 0; i < this.down.length; i++) {
      const dst = this.down[i];
      this.mDown.uniforms.tSrc.value = src.texture;
      this.mDown.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
      this.mDown.uniforms.uPre.value = i === 0 ? 1 : 0;
      this.pass(this.mDown, dst);
      src = dst;
    }
    let low = this.down[this.down.length - 1];
    for (let i = this.up.length - 1; i >= 0; i--) {
      this.mUp.uniforms.tLow.value = low.texture;
      this.mUp.uniforms.tHigh.value = this.down[i].texture;
      this.mUp.uniforms.uTexel.value.set(1 / low.width, 1 / low.height);
      this.mUp.uniforms.uScatter.value = 0.95;
      this.pass(this.mUp, this.up[i]);
      low = this.up[i];
    }
    // 6. 终合成
    const u = this.mFinal.uniforms;
    u.tMain.value = this.rtMain.texture;
    u.tBloom.value = this.up[0].texture;
    u.tSoft.value = soft;
    u.uDefocus.value = p.defocus;
    u.uBloom.value = p.bloom;
    u.uExposure.value = p.exposure;
    u.uTime.value = p.time;
    u.uGrain.value = p.grain;
    u.uVignette.value = p.vignette;
    u.uLetterbox.value = p.letterbox;
    u.uLid.value = p.lid;
    u.uLidY.value = p.lidY || 0;
    u.uWarm.value = p.warm || 0;
    u.uFade.value = p.fade;
    u.uAspect.value = p.aspect;
    u.uDpr.value = this.dpr || 1;
    this.pass(this.mFinal, null);
  }

  dispose() {
    for (const rt of [this.rtBg, this.rtMain, this.rtHalfA, this.rtHalfB, this.rtQA, this.rtQB, ...this.down, ...this.up]) rt.dispose();
  }
}
