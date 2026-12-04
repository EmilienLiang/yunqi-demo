// 近景层：第一人称的手、镜中倒影、全屏高潮镜头（clip）。
import { ease, clipBufferOn } from '../util.js?v=202612041847-7b3fe7';
import { makeVideo, destroyVideo, watchMedia } from '../assets.js?v=202612041847-7b3fe7';
const T = window.YQThree;

const VS = /* glsl */`
uniform float uTime, uSway;
varying vec2 vUv;
void main(){
  vec3 p = position;
  // 手：离眼睛最近，随呼吸轻轻起伏，越往上（指尖）摆动越明显
  float y = uv.y;
  p.x += sin(uTime * 0.9) * 0.004 * y * uSway;
  p.y += sin(uTime * 1.37 + 1.0) * 0.003 * y * uSway;
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const HAND_FS = /* glsl */`
uniform sampler2D uTex; uniform float uAlpha; uniform vec2 uTexel; uniform float uBlur;
uniform float uExposure;
varying vec2 vUv;
void main(){
  vec2 r = uTexel * uBlur;
  vec4 c = texture2D(uTex, vUv) * 0.36
    + (texture2D(uTex, vUv + vec2(r.x, 0.0)) + texture2D(uTex, vUv - vec2(r.x, 0.0)) + texture2D(uTex, vUv + vec2(0.0, r.y)) + texture2D(uTex, vUv - vec2(0.0, r.y))) * 0.16;
  // 柔和投影：手的轮廓模糊后略向下偏（光从上方来），压在手底下
  vec2 so = vUv + vec2(0.0, uTexel.y * 30.0), sr = uTexel * 22.0;
  float sh = texture2D(uTex, so).a * 0.2
    + (texture2D(uTex, so + vec2(sr.x, 0.0)).a + texture2D(uTex, so - vec2(sr.x, 0.0)).a + texture2D(uTex, so + vec2(0.0, sr.y)).a + texture2D(uTex, so - vec2(0.0, sr.y)).a) * 0.12
    + (texture2D(uTex, so + sr * 1.8).a + texture2D(uTex, so - sr * 1.8).a + texture2D(uTex, so + sr * vec2(1.8, -1.8)).a + texture2D(uTex, so + sr * vec2(-1.8, 1.8)).a) * 0.08;
  sh *= 0.3 * uAlpha;
  if (c.a < 0.002 && sh < 0.002) discard;
  vec3 col = c.a > 0.002 ? c.rgb / c.a : vec3(0.0);
  // 和人物一样不染场景色；只略提亮，下缘出画处轻轻收一点
  col = pow(max(col, 0.0), vec3(0.95)) * uExposure;
  col *= mix(0.88, 1.0, smoothstep(0.0, 0.45, vUv.y));
  float a = c.a * uAlpha;
  gl_FragColor = vec4(col * a, a + sh * (1.0 - a));
}`;

const MIRROR_FS = /* glsl */`
uniform sampler2D uTex; uniform float uAlpha, uTime, uOval, uAspect;
uniform vec2 uTexel;
varying vec2 vUv;
void main(){
  vec2 uv = vUv;
  // 铜镜：极轻的波纹，像呼吸带动了镜面
  uv += vec2(sin(uv.y * 14.0 + uTime * 0.8), cos(uv.x * 12.0 + uTime * 0.6)) * 0.0016;
  vec2 r = uTexel * 2.2;
  vec3 c = texture2D(uTex, uv).rgb * 0.4
    + (texture2D(uTex, uv + vec2(r.x, 0.0)).rgb + texture2D(uTex, uv - vec2(r.x, 0.0)).rgb + texture2D(uTex, uv + vec2(0.0, r.y)).rgb + texture2D(uTex, uv - vec2(0.0, r.y)).rgb) * 0.15;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  vec3 bronze = vec3(1.08, 0.84, 0.58);
  c = mix(c, vec3(l) * bronze, 0.16) + vec3(0.02, 0.015, 0.008);   // 一点点铜镜的暖，脸色仍是干净的
  // 斜扫的一道镜光
  float sheen = smoothstep(0.18, 0.0, abs((vUv.x + vUv.y * 0.6) - mod(uTime * 0.06, 2.2) + 0.3));
  c += vec3(1.0, 0.92, 0.76) * sheen * 0.08;
  float a = 1.0;
  if (uOval > 0.5) {
    vec2 p = (vUv - 0.5) * 2.0;
    float d = length(p);
    float edge = smoothstep(1.0, 0.94, d);
    c *= mix(0.55, 1.0, smoothstep(1.0, 0.6, d));
    // 一圈铜框
    float ring = smoothstep(0.035, 0.0, abs(d - 0.975));
    c = mix(c, vec3(0.62, 0.46, 0.26) * (0.8 + 0.4 * (p.y * 0.5 + 0.5)), ring * 0.9);
    a = max(edge, ring * 0.95);
    a *= smoothstep(1.02, 0.99, d);
  }
  a *= uAlpha;
  gl_FragColor = vec4(c * a, a);
}`;

const CLIP_FS = /* glsl */`
uniform sampler2D uTex; uniform float uAlpha; uniform vec2 uScale;
varying vec2 vUv;
void main(){
  vec2 uv = (vUv - 0.5) * uScale + 0.5;
  vec3 c = texture2D(uTex, uv).rgb;
  gl_FragColor = vec4(c * uAlpha, uAlpha);
}`;
const PLAIN_VS = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

// 手势位置：图像下缘相对屏幕下缘的位置（以图高为单位，负数 = 在画外）
// 手贴着画面下缘入画，露出的高度不超过屏高约 42%（HAND_MAX × (1 + y)），不挡对面人物的脸
const HAND_POSE = {
  raise: { y: -0.08, x: 0, rot: 0, s: 1 },
  hold: { y: -0.12, x: 0, rot: 0, s: 1 },
  lower: { y: -0.48, x: 0.02, rot: -0.04, s: 1 },
  offer: { y: -0.05, x: -0.05, rot: 0.05, s: 1 },
  away: { y: -1.08, x: 0.06, rot: -0.12, s: 1 },
};
const HAND_MAX = 0.44;   // 手部图层高度上限（屏高比例）；manifest 的 h_screen 更小时用它

export class HandLayer {
  constructor(group, { assets, tweens }) {
    this.assets = assets; this.tw = tweens;
    this.u = {
      uTex: { value: null }, uAlpha: { value: 0 }, uTexel: { value: new T.Vector2(1 / 1200, 1 / 1200) }, uBlur: { value: 1.6 },
      uExposure: { value: 1.03 },
      uTime: { value: 0 }, uSway: { value: 1 },
    };
    this.mat = new T.ShaderMaterial({ vertexShader: VS, fragmentShader: HAND_FS, uniforms: this.u, transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true });
    this.geo = new T.PlaneGeometry(1, 1, 4, 8);
    this.mesh = new T.Mesh(this.geo, this.mat);
    this.mesh.renderOrder = 100;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    group.add(this.mesh);
    this.pose = { ...HAND_POSE.away, a: 0 };
    this.dk = { v: 0 };            // 出现选项卡片时手下沉并淡出（0..1）
    this.sprite = null; this.act = null;
    this.aspect = 0.5625;
    this.busy = Promise.resolve();
  }

  /** stage.hand：{ sprite, act } 或 null（收手） */
  set(h) {
    this.busy = this.busy.then(() => this._set(h)).catch(() => {});
    return this.busy;
  }
  async _set(h) {
    if (!h || !h.sprite) {
      if (this.act) { this.act = null; await this.tw.to(this.pose, { ...HAND_POSE.away, a: 0 }, 0.6, ease.inCubic); }
      if (!this.act) { this.u.uTex.value = null; this.sprite = null; this.meta = null; }   // 收手后不再引用纹理（换场会释放）
      return;
    }
    const meta = this.assets.hand(h.sprite);
    if (!meta) { console.info('[云绮传] 缺手部图层：', h.sprite); return; }
    if (this.sprite !== h.sprite && this.act) {
      await this.tw.to(this.pose, { ...HAND_POSE.away, a: 0 }, 0.45, ease.inCubic);
    }
    const tex = await this.assets.texture(meta.src, this.owner || 'misc');
    if (!tex) return;
    if (this.sprite !== h.sprite) {
      this.sprite = h.sprite; this.meta = meta;
      this.u.uTex.value = tex;
      this.u.uTexel.value.set(1 / (meta.w || tex.userData.w || 1200), 1 / (meta.h || tex.userData.h || 1200));
      Object.assign(this.pose, HAND_POSE.away);
    }
    const act = HAND_POSE[h.act] ? h.act : 'raise';
    this.act = act;
    const P = HAND_POSE[act];
    await this.tw.to(this.pose, { ...P, a: 1 }, act === 'lower' ? 0.6 : 0.85, act === 'lower' ? ease.inOutSine : ease.outCubic);
  }

  /** 选择时让位：手下沉到卡片以下并淡出；选完再回来 */
  duck(on) { return this.tw.to(this.dk, { v: on ? 1 : 0 }, on ? 0.5 : 0.7, ease.inOutSine); }

  update(dt, env) {
    const m = this.meta;
    this.u.uTime.value += dt;
    this.mesh.visible = !!(m && this.pose.a > 0.002 && this.dk.v < 0.995);
    if (!this.mesh.visible) return;
    const ar = (m.w && m.h) ? m.w / m.h : 1;
    const H = Math.min(m.h_screen || m.scale || HAND_MAX, HAND_MAX) * this.pose.s;   // 图高占屏高
    const W = H * ar;
    // 略偏向画面一侧（右手），把画面正中留给对面的人
    const mx = m.x ?? 0.6;
    const cx = (mx - 0.5 + (mx >= 0.5 ? 0.05 : -0.05)) * this.aspect + this.pose.x * this.aspect;
    const bottom = -0.5 + this.pose.y * H - this.dk.v * H * 0.6;
    this.mesh.position.set(cx, bottom + H * 0.5, 0);
    this.mesh.scale.set(W, H, 1);
    this.mesh.rotation.z = this.pose.rot + (this.act === 'hold' ? Math.sin(this.u.uTime.value * 9) * 0.0015 : 0);
    this.u.uAlpha.value = Math.min(1, this.pose.a * 1.4) * (1 - this.dk.v);
  }
  dispose() { this.geo.dispose(); this.mat.dispose(); }
}

export class MirrorLayer {
  constructor(group, { assets, tweens }) {
    this.assets = assets; this.tw = tweens;
    this.u = { uTex: { value: null }, uAlpha: { value: 0 }, uTime: { value: 0 }, uOval: { value: 1 }, uAspect: { value: 0.75 }, uTexel: { value: new T.Vector2(1 / 1200, 1 / 1600) } };
    this.mat = new T.ShaderMaterial({ vertexShader: PLAIN_VS, fragmentShader: MIRROR_FS, uniforms: this.u, transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true });
    this.geo = new T.PlaneGeometry(1, 1);
    this.mesh = new T.Mesh(this.geo, this.mat);
    this.mesh.renderOrder = 110;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    group.add(this.mesh);
    this.anim = { a: 0, s: 0.97 };
    this.id = null;
    this.aspect = 0.5625;
  }
  get active() { return !!this.id; }
  async set(id) {
    if (!id) {
      if (!this.id) return;
      this.id = null;
      await this.tw.to(this.anim, { a: 0, s: 0.985 }, 0.7, ease.inOutSine);
      if (!this.id) this.u.uTex.value = null;
      return;
    }
    const meta = this.assets.mirror(id);
    if (!meta) { console.info('[云绮传] 缺镜中倒影图层：', id); return; }
    if (this.id && this.id !== id) await this.tw.to(this.anim, { a: 0 }, 0.4, ease.inOutSine);
    const tex = await this.assets.texture(meta.src, this.owner || 'misc');
    if (!tex) return;
    this.id = id; this.meta = meta;
    this.u.uTex.value = tex;
    this.u.uOval.value = meta.frame === 'none' ? 0 : 1;
    this.u.uTexel.value.set(1 / (meta.w || tex.userData.w), 1 / (meta.h || tex.userData.h));
    this.anim.s = 0.965;
    await this.tw.to(this.anim, { a: 1, s: 1 }, 1.1, ease.outCubic);
  }
  update(dt) {
    this.u.uTime.value += dt;
    this.mesh.visible = this.anim.a > 0.002 && !!this.u.uTex.value;
    if (!this.mesh.visible) return;
    const m = this.meta || {};
    const ar = (m.w && m.h) ? m.w / m.h : 0.75;
    const W = (m.width ?? 0.78) * this.aspect * this.anim.s;
    const H = W / ar;
    const at = m.at || [0.5, 0.42];
    this.mesh.position.set((at[0] - 0.5) * this.aspect, 0.5 - at[1], 0);
    this.mesh.scale.set(W, H, 1);
    this.u.uAlpha.value = this.anim.a;
  }
  dispose() { this.geo.dispose(); this.mat.dispose(); }
}

/** 高潮镜头：全屏视频，经由同一条后期链（颗粒、暗角一致） */
export class ClipLayer {
  constructor(group, { assets, tweens, audio }) {
    this.assets = assets; this.tw = tweens; this.audio = audio;
    this.smart = clipBufferOn();   // 缓冲策略开关（见 util.js clipBufferOn）：关着时 park / prime / bufferFor / resumePreload 都不起作用
    this.u = { uTex: { value: null }, uAlpha: { value: 0 }, uScale: { value: new T.Vector2(1, 1) } };
    this.mat = new T.ShaderMaterial({ vertexShader: PLAIN_VS, fragmentShader: CLIP_FS, uniforms: this.u, transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true });
    this.geo = new T.PlaneGeometry(1, 1);
    this.mesh = new T.Mesh(this.geo, this.mat);
    this.mesh.renderOrder = 200;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    group.add(this.mesh);
    this.anim = { a: 0 };
    this.el = null;            // 复用同一个视频元素（首次点按时“解锁”出声）
    this.aspect = 0.5625;
    this.playing = false;
  }

  /** 首次点按时调用：在用户手势里让这个元素播放一次，之后才能带声播放（iOS） */
  bless(firstUrl) {
    if (!this.el) { this.el = makeVideo(firstUrl || ''); watchMedia(this.el, this.assets, 'clip', { shouldPlay: () => this.playing }); }
    if (!this.blessed) {
      this.el.muted = false;
      this.el.removeAttribute('muted');
      this.routed = this.audio.routeElement(this.el, 'sfx');   // 接进音效总线（音量设置、静音都管得到）
      this.blessed = true;
    }
    if (!firstUrl) return;
    if (!this.el.getAttribute('src')) this.el.src = firstUrl;
    this.blessUrl = this.el.getAttribute('src');
    try {
      this.audio.setRouteGain(this.routed, 0);
      const p = this.el.play();
      if (p && p.then) p.then(() => { this.el.pause(); this.el.currentTime = 0; this.audio.setRouteGain(this.routed, 1); if (this.smart) this.park(); }).catch(() => { this.audio.setRouteGain(this.routed, 1); if (this.smart) this.park(); });
    } catch (e) { /* */ }
  }

  /**
   * 解锁播完一下就把地址摘掉，停止整段缓冲：首次点按紧接着就是第一场的预载，慢网络下这段高潮镜头（2.7MB）
   * 会和预载抢带宽，第一场进场因此多等约 3 秒（350ms/5Mbit 模拟：16.2 → 13.4 秒）。
   * 元素已经在手势里播放过（iOS 的解锁跟着元素走，不跟地址），之后换回地址照样能带声播放。
   * 只摘解锁用的那段：已经被 prime() 换成本场要先播的镜头、或正在播镜头时不摘。
   */
  park() {
    if (this.playing || !this.el) return;
    const src = this.el.getAttribute('src');
    if (!src || src !== this.blessUrl || this.primed) return;
    this.parked = src;
    this.el.removeAttribute('src');
    try { this.el.load(); } catch (e) { /* */ }
  }
  /**
   * 提前缓冲一段镜头（导演在一场的进场素材到齐后，对本场最先播的那段调用）：元素空闲时换上地址整段缓冲。
   * 解锁用的那段还挂着没摘时记为「摘下」，以后由 resumePreload 放回。
   * 返回 Promise：缓冲到结尾（或出错、被换掉）时 resolve（true = 缓冲完）；调用方自己加超时。
   */
  prime(url) {
    if (!this.smart || !url || this.playing) return Promise.resolve(false);
    if (!this.el) { this.el = makeVideo(url); watchMedia(this.el, this.assets, 'clip', { shouldPlay: () => this.playing }); }
    const el = this.el, cur = el.getAttribute('src');
    if (cur && cur === this.blessUrl && cur !== url && !this.parked) this.parked = cur;
    if (this.parked === url) this.parked = null;
    this.primed = url;
    if (cur !== url) el.src = url;
    return new Promise(res => {
      let done = false;
      const fin = ok => { if (done) return; done = true; for (const [k, f] of evs) el.removeEventListener(k, f); res(ok); };
      const full = () => { try { const b = el.buffered, d = el.duration; if (d && b.length && b.end(b.length - 1) >= d - 0.3) fin(true); } catch (e) { /* */ } };
      const evs = [['progress', full], ['suspend', full], ['canplaythrough', full], ['loadeddata', full], ['error', () => fin(false)],
        ['emptied', () => { if (el.getAttribute('src') !== url) fin(false); }]];
      for (const [k, f] of evs) el.addEventListener(k, f);
      full();
    });
  }
  /**
   * 开播前确认缓冲：元素上不是这段就先换上（同 prime）。已经够播完返回 true；否则返回 Promise，
   * 缓冲到可以一口气播完（readyState 4 或缓冲到结尾）、或 8 秒上限、或 2.5 秒没有新数据时 resolve。
   */
  bufferFor(url) {
    if (!this.smart || this.playing) return true;
    if (!this.el || this.el.getAttribute('src') !== url) this.prime(url);
    const el = this.el;
    const enough = () => {
      try {
        if (el.readyState >= 4) return true;
        const b = el.buffered, d = el.duration;
        return !!(d && b.length && b.end(b.length - 1) >= d - 0.3);
      } catch (e) { return false; }
    };
    if (enough()) return true;
    return new Promise(res => {
      const t0 = performance.now();
      let last = t0;
      const evs = ['progress', 'canplaythrough', 'loadeddata', 'suspend', 'error'];
      const fin = () => { clearInterval(iv); evs.forEach(e => el.removeEventListener(e, onEv)); res(); };
      const tick = () => { const n = performance.now(); if (enough() || n - t0 > 8000 || n - last > 2500) fin(); };
      const onEv = () => { last = performance.now(); tick(); };
      const iv = setInterval(tick, 200);
      evs.forEach(e => el.addEventListener(e, onEv));
    });
  }

  /**
   * 进到一场的第二节以后调用：把解锁时摘掉的那段放回去缓冲（原来解锁时就整段缓冲，现在挪到预载和本场首段镜头之后）。
   * 元素正在播、或提前缓冲的镜头还没播到时先不换，下一节再试。
   */
  resumePreload() {
    if (!this.smart || !this.parked || !this.el || this.playing || this.primed) return;
    if (this.el.getAttribute('src') !== this.parked) this.el.src = this.parked;
    this.parked = null;
  }

  /** 播放；返回在播完或被跳过后 resolve 的 Promise。skipSignal 可提前结束。 */
  async play(id, { skip, speed = 1, fadeIn = 0.35 } = {}) {
    const meta = this.assets.clip(id);
    if (!meta) { console.info('[云绮传] 缺高潮镜头：', id); return; }
    const url = this.assets.url(meta.src);
    if (!this.el) { this.el = makeVideo(url); watchMedia(this.el, this.assets, 'clip', { shouldPlay: () => this.playing }); }     // 还没有过用户手势：只能静音播放
    const el = this.el;
    const wantSound = meta.audio !== false && !meta.audioSrc && !!this.blessed && !this.audio.muted;
    el.muted = !wantSound;
    if (this.parked === url) this.parked = null;          // 正要播的就是摘掉的那段：不用再放回
    this.primed = null;                                    // 提前缓冲的那段播到了（或被别的镜头占用了）
    if (el.getAttribute('src') !== url) { el.src = url; }
    el.loop = false;
    el.playbackRate = Math.min(4, speed);
    try { el.currentTime = 0; } catch (e) { /* */ }
    const tex = new T.VideoTexture(el);
    tex.colorSpace = T.NoColorSpace; tex.generateMipmaps = false; tex.minFilter = T.LinearFilter;
    this.u.uTex.value = tex;
    let ok = true;
    try { await el.play(); } catch (e) {
      // 带声被拒：退回静音播放
      el.muted = true;
      try { await el.play(); } catch (e2) { ok = false; }
      if (ok) console.info('[云绮传] 高潮镜头无法带声播放，已静音：', id);
    }
    if (!ok) { this.assets.noteFail(url, 'clip play rejected'); tex.dispose(); return; }
    let sidecar = null;
    if (meta.audioSrc) sidecar = this.audio.playOneShot(this.assets.url(meta.audioSrc), 'sfx');
    this.playing = true;
    this.updateScale(meta);
    this.mesh.visible = true;
    // fadeIn：淡入时长（缺省 0.35 秒；开场半睁眼接睁眼镜头时 1 秒，慢慢交叉淡入）
    this.tw.to(this.anim, { a: 1 }, fadeIn, fadeIn > 0.35 ? ease.inOutSine : ease.outCubic);
    const dur = (meta.dur || el.duration || 5) / Math.max(0.25, speed);
    await new Promise(res => {
      let done = false;
      const fin = () => { if (!done) { done = true; el.removeEventListener('ended', fin); off && off(); clearTimeout(to); res(); } };
      el.addEventListener('ended', fin);
      const to = setTimeout(fin, (dur + 1.5) * 1000);
      const off = skip ? skip.once(fin) : null;
    });
    if (sidecar) sidecar.stop(0.3);
    await this.tw.to(this.anim, { a: 0 }, 0.4, ease.inOutSine);
    try { el.pause(); } catch (e) { /* */ }
    this.playing = false;
    this.mesh.visible = false;
    this.u.uTex.value = null;
    tex.dispose();
  }

  updateScale(meta) {
    const vw = this.el.videoWidth || (meta && meta.w) || 720, vh = this.el.videoHeight || (meta && meta.h) || 1280;
    const va = vw / vh, sa = this.aspect;
    // cover：短边撑满
    if (va > sa) this.u.uScale.value.set(sa / va, 1); else this.u.uScale.value.set(1, va / sa);
  }

  update() {
    this.mesh.visible = this.anim.a > 0.002 && !!this.u.uTex.value;
    if (!this.mesh.visible) return;
    this.mesh.position.set(0, 0, 0);
    this.mesh.scale.set(this.aspect * 1.02, 1.02, 1);
    this.u.uAlpha.value = this.anim.a;
    if (this.el && this.el.videoWidth) this.updateScale();
  }
  dispose() { if (this.el) destroyVideo(this.el); this.geo.dispose(); this.mat.dispose(); }
}
