// 镜头：常驻手持呼吸 + 指令运镜（push/pull/pan/tilt/shake/settle）+ 触摸环顾 + 说话时轻推。
// 输出的是“2.5D 镜头参数”：look（在底图上的朝向，-1..1）、zoom、roll、手持位移、焦点。
// 舞台按层深把这些参数换算成每一层的位移与缩放（视差）。
import { clamp, damp, ease, fbm1, noise1 } from '../util.js?v=202612012155-b363fd';

export class CameraRig {
  constructor(tweens) {
    this.tw = tweens;
    // 数据驱动的基础机位（由 stage.look 与 cam 指令补间）
    this.base = { lx: 0, ly: 0, zoom: 1 };
    // 运镜目标：相对运镜（push/pan/tilt）在「目标」上累加，而不是在正在补间的当前值上累加——
    // 这样上一段运镜没走完就来下一段、或点按跳屏时一次补上好几段 cue，最终机位都和逐段播完一致
    this.goal = { lx: 0, ly: 0, zoom: 1 };
    // 自动：说话轻推、我说话时前倾
    this.auto = { push: 0 };
    this.autoTarget = 0;
    // 玩家环顾（拖动 / 陀螺仪），松手后缓慢回正
    this.drag = { x: 0, y: 0 };
    this.dragTarget = { x: 0, y: 0 };
    this.dragIdle = 0;
    this.dragging = false;
    this.gyro = { x: 0, y: 0 };
    // 手持强度（选择时略收）
    this.handheld = 1;
    this.handheldTarget = 1;
    this.shakeAmp = 0; this.shakeDecay = 1;
    this.focus = { x: 0, y: 0.12 };      // 推近时的焦点（世界坐标）
    this.focusTarget = { x: 0, y: 0.12 };
    this.t = 0;
    this.out = { lx: 0, ly: 0, zoom: 1, roll: 0, hx: 0, hy: 0, fx: 0, fy: 0 };
  }

  /** stage.look：[x, y] -1..1 */
  setLook(look, dur = 1.6) {
    if (!Array.isArray(look)) return;
    this.goal.lx = clamp(look[0], -1, 1); this.goal.ly = clamp(look[1], -1, 1);
    this.tw.to(this.base, { lx: this.goal.lx, ly: this.goal.ly }, dur, ease.inOutSine);
  }

  /** stage.cam：{ move, amt, dur, focus } */
  move(cam) {
    if (!cam || !cam.move) return;
    const amt = cam.amt ?? 0.5;
    const dur = cam.dur ?? 2.4;
    const b = this.base, g = this.goal;
    const go = (props, e = ease.inOutSine) => { Object.assign(g, props); this.tw.to(b, props, dur, e); };
    switch (cam.move) {
      case 'push': go({ zoom: clamp(g.zoom + 0.16 * amt, 1, 1.5) }); break;
      case 'pull': go({ zoom: clamp(g.zoom - 0.16 * amt, 1, 1.5) }); break;
      case 'pan_l': go({ lx: clamp(g.lx - 0.9 * amt, -1, 1) }); break;
      case 'pan_r': go({ lx: clamp(g.lx + 0.9 * amt, -1, 1) }); break;
      case 'tilt_up': go({ ly: clamp(g.ly + 0.9 * amt, -1, 1) }); break;
      case 'tilt_down': go({ ly: clamp(g.ly - 0.9 * amt, -1, 1) }); break;
      case 'shake': this.shake(amt, cam.dur ?? 0.7); break;
      case 'settle': go({ zoom: 1, lx: 0, ly: 0 }, ease.inOutCubic); break;
      default: console.info('[云绮传] 未知运镜指令：', cam.move);
    }
  }

  shake(amt = 0.5, dur = 0.7) { this.shakeAmp = Math.max(this.shakeAmp, 0.014 * amt); this.shakeDecay = 1 / Math.max(0.1, dur); }
  setAutoPush(v) { this.autoTarget = v; }
  setFocus(x, y) { this.focusTarget.x = x; this.focusTarget.y = y; }
  reset() {
    this.tw.kill(this.base);
    Object.assign(this.base, { lx: 0, ly: 0, zoom: 1 });
    Object.assign(this.goal, { lx: 0, ly: 0, zoom: 1 });
    this.auto.push = 0; this.autoTarget = 0;
    this.drag.x = this.drag.y = 0; this.dragTarget.x = this.dragTarget.y = 0;
    this.shakeAmp = 0;
  }

  /** 拖动环顾：dx, dy 为 -1..1 的增量 */
  dragBy(dx, dy) {
    this.dragging = true; this.dragIdle = 0;
    this.dragTarget.x = clamp(this.dragTarget.x + dx, -0.85, 0.85);
    this.dragTarget.y = clamp(this.dragTarget.y + dy, -0.6, 0.6);
  }
  dragEnd() { this.dragging = false; this.dragIdle = 0; }
  setGyro(x, y) { this.gyro.x = clamp(x, -0.4, 0.4); this.gyro.y = clamp(y, -0.3, 0.3); }

  update(dt) {
    this.t += dt;
    const t = this.t;
    // 松手 1.6 秒后缓慢回正：注意力回到对面的人身上
    if (!this.dragging) {
      this.dragIdle += dt;
      if (this.dragIdle > 1.6) {
        this.dragTarget.x = damp(this.dragTarget.x, 0, 0.9, dt);
        this.dragTarget.y = damp(this.dragTarget.y, 0, 0.9, dt);
      }
    }
    this.drag.x = damp(this.drag.x, this.dragTarget.x, 7, dt);
    this.drag.y = damp(this.drag.y, this.dragTarget.y, 7, dt);
    this.auto.push = damp(this.auto.push, this.autoTarget, 0.55, dt);
    this.handheld = damp(this.handheld, this.handheldTarget, 1.5, dt);
    this.focus.x = damp(this.focus.x, this.focusTarget.x, 1.2, dt);
    this.focus.y = damp(this.focus.y, this.focusTarget.y, 1.2, dt);

    // 手持呼吸：两个八度的慢噪声 + 极轻的滚转与缩放呼吸
    const h = this.handheld;
    const hx = (fbm1(t * 0.23 + 11.3) - 0.5) * 0.0055 * h;
    const hy = (fbm1(t * 0.19 + 47.1) - 0.5) * 0.0045 * h + Math.sin(t * 0.42) * 0.0007 * h;
    const roll = (fbm1(t * 0.13 + 91.7) - 0.5) * 0.0042 * h;
    const zb = Math.sin(t * 0.31) * 0.0018 * h;

    // 震动：高频噪声，指数衰减
    let sx = 0, sy = 0, sr = 0;
    if (this.shakeAmp > 1e-5) {
      sx = (noise1(t * 31.0) - 0.5) * 2 * this.shakeAmp;
      sy = (noise1(t * 29.0 + 7.7) - 0.5) * 2 * this.shakeAmp;
      sr = (noise1(t * 23.0 + 3.1) - 0.5) * this.shakeAmp * 0.8;
      this.shakeAmp *= Math.exp(-dt * 3.2 * this.shakeDecay);
    }
    const o = this.out;
    o.lx = clamp(this.base.lx + this.drag.x + this.gyro.x, -1.2, 1.2);
    o.ly = clamp(this.base.ly + this.drag.y + this.gyro.y, -1.2, 1.2);
    o.zoom = Math.max(1, this.base.zoom + this.auto.push + zb + 0.002);
    // 酒意：镜头慢慢晃
    const hz = this.haze || 0;
    o.roll = roll + sr + Math.sin(t * 0.37) * 0.012 * hz;
    o.hx = hx + sx + Math.sin(t * 0.29) * 0.006 * hz; o.hy = hy + sy + Math.sin(t * 0.41 + 1) * 0.004 * hz;
    o.fx = this.focus.x; o.fy = this.focus.y;
    return o;
  }
}
