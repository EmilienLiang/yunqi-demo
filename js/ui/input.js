// 输入：把指针/键盘归一成 tap / swipe / hold / look（环顾拖动）事件。
// 交互控件（卡片、微光点、菜单等）带 data-ui 属性，按在它们上面不会触发舞台手势。

export class Input {
  constructor(el) {
    this.el = el;
    this.fns = {};
    this.expectSwipe = null;     // 'h' | 'v'：期待某个方向的滑动时，那条轴上的拖动不再用于环顾
    this.p = null;
    this.enabled = true;
    el.addEventListener('pointerdown', e => this.down(e));
    window.addEventListener('pointermove', e => this.move(e), { passive: true });
    window.addEventListener('pointerup', e => this.up(e));
    window.addEventListener('pointercancel', e => this.up(e, true));
    window.addEventListener('keydown', e => this.key(e, true));
    window.addEventListener('keyup', e => this.key(e, false));
    el.addEventListener('contextmenu', e => e.preventDefault());
    this.setupGyro();
  }
  on(name, fn) { (this.fns[name] || (this.fns[name] = new Set())).add(fn); return () => this.fns[name].delete(fn); }
  emit(name, v) { const s = this.fns[name]; if (s) for (const f of [...s]) f(v); }

  down(e) {
    if (!this.enabled || e.button > 0) return;
    if (e.target.closest && e.target.closest('[data-ui]')) return;
    if (this.p) return;
    this.p = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, t0: performance.now(), moved: false, axis: null };
    this.emit('down', this.p);
    this.emit('holdstart', this.p);
  }
  move(e) {
    const p = this.p;
    if (!p || e.pointerId !== p.id) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    const tx = p.x - p.x0, ty = p.y - p.y0;
    if (!p.moved && Math.hypot(tx, ty) > 10) { p.moved = true; p.axis = Math.abs(tx) > Math.abs(ty) ? 'h' : 'v'; }
    if (p.moved && p.axis !== this.expectSwipe) {
      const w = this.el.clientWidth || 390;
      this.emit('look', { dx: -dx / w * 1.6, dy: dy / w * 1.2 });
    }
    if (Math.hypot(tx, ty) > 42) this.emit('holdmove', p);
  }
  up(e, cancel) {
    const p = this.p;
    if (!p || e.pointerId !== p.id) return;
    this.p = null;
    const dur = performance.now() - p.t0;
    const tx = p.x - p.x0, ty = p.y - p.y0, d = Math.hypot(tx, ty);
    this.emit('holdend', { dur });
    this.emit('lookend');
    if (cancel) return;
    if (d < 14 && dur < 600) { this.emit('tap', { x: p.x, y: p.y }); return; }
    if (d > 34 && dur < 1200) {
      const dir = Math.abs(tx) > Math.abs(ty) ? (tx > 0 ? 'right' : 'left') : (ty > 0 ? 'down' : 'up');
      this.emit('swipe', { dir, dist: d, tx, ty, dur });
    }
  }
  key(e, isDown) {
    if (!this.enabled) return;
    const k = e.key;
    if (k === ' ' || k === 'Enter') {
      e.preventDefault();
      if (isDown && !this.kdown) { this.kdown = performance.now(); this.emit('holdstart', { key: true }); }
      if (!isDown && this.kdown) { const dur = performance.now() - this.kdown; this.kdown = 0; this.emit('holdend', { dur }); if (dur < 600) this.emit('tap', { key: true }); }
      return;
    }
    if (!isDown) return;
    const map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    if (map[k]) { e.preventDefault(); this.emit('swipe', { dir: map[k], dist: 100, key: true }); }
    if (k === 'Escape') this.emit('escape');
  }

  /** 陀螺仪只做增强：只在无需授权的设备（多数安卓）上启用 */
  setupGyro() {
    if (typeof DeviceOrientationEvent === 'undefined') return;
    if (typeof DeviceOrientationEvent.requestPermission === 'function') return;   // iOS 需要授权，不弹窗
    let base = null;
    window.addEventListener('deviceorientation', e => {
      if (e.beta == null || e.gamma == null) return;
      if (!base) base = { b: e.beta, g: e.gamma };
      // 基准缓慢跟随，只表现“相对的小转动”
      base.b += (e.beta - base.b) * 0.01;
      base.g += (e.gamma - base.g) * 0.01;
      this.emit('gyro', { x: (e.gamma - base.g) / 30, y: (e.beta - base.b) / 40 });
    });
  }
}
