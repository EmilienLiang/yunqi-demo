// 程序生成的纸与墨底纹（不下载任何图片）。
// paperTexture：洒金笺——米色纸底、纤维、洒金碎片。inkTexture：水墨底——墨色上的淡淡晕染与纸纹。

function rnd(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

export function paperTexture(w = 640, h = 260) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  const R = rnd(7);
  g.fillStyle = '#efe6d4';
  g.fillRect(0, 0, w, h);
  // 纸面深浅的斑驳
  for (let i = 0; i < 26; i++) {
    const x = R() * w, y = R() * h, r = 30 + R() * 120;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    const dark = R() < 0.55;
    grd.addColorStop(0, dark ? 'rgba(170,140,95,0.07)' : 'rgba(255,250,238,0.10)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // 纤维
  g.lineCap = 'round';
  for (let i = 0; i < 700; i++) {
    const x = R() * w, y = R() * h, l = 4 + R() * 16, a = R() * Math.PI;
    g.strokeStyle = `rgba(${130 + R() * 40 | 0},${105 + R() * 30 | 0},70,${0.04 + R() * 0.06})`;
    g.lineWidth = 0.4 + R() * 0.6;
    g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + Math.cos(a) * l * 0.5 + R() * 3, y + Math.sin(a) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
  }
  // 洒金：不规则的小金箔
  for (let i = 0; i < 150; i++) {
    const x = R() * w, y = R() * h, s = R() < 0.85 ? 1.2 + R() * 3.2 : 4 + R() * 5;
    const n = 4 + (R() * 3 | 0);
    g.beginPath();
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + R() * 0.6, rr = s * (0.5 + R() * 0.7);
      const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
      k ? g.lineTo(px, py) : g.moveTo(px, py);
    }
    g.closePath();
    const t = R();
    g.fillStyle = `rgba(${196 + t * 40 | 0},${152 + t * 50 | 0},${70 + t * 50 | 0},${0.55 + R() * 0.4})`;
    g.fill();
  }
  // 边缘略旧
  const v = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(120,90,50,0.18)');
  g.fillStyle = v; g.fillRect(0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.86);
}

export function inkTexture(w = 390, h = 844) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  const R = rnd(11);
  g.fillStyle = '#14100e';
  g.fillRect(0, 0, w, h);
  // 淡墨晕染：几团偏暖的灰在墨底上化开
  for (let i = 0; i < 46; i++) {
    const x = w * (0.1 + R() * 0.8), y = h * (0.15 + R() * 0.8), r = 50 + R() * 230;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    const a = 0.012 + R() * 0.03;
    grd.addColorStop(0, `rgba(226,210,186,${a})`);
    grd.addColorStop(0.6, `rgba(226,210,186,${a * 0.4})`);
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // 横向的远山淡墨
  for (let k = 0; k < 3; k++) {
    const y0 = h * (0.62 + k * 0.08);
    g.save();
    g.translate(0, y0);
    g.scale(1, 0.34);
    for (let i = 0; i < 9; i++) {
      const x = R() * w, r = 80 + R() * 160;
      const grd = g.createRadialGradient(x, R() * 40 - 20, 0, x, 0, r);
      grd.addColorStop(0, `rgba(205,190,165,${0.018 + k * 0.008})`);
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd; g.fillRect(x - r, -r, r * 2, r * 2);
    }
    g.restore();
  }
  // 更深的墨池
  for (let i = 0; i < 10; i++) {
    const x = R() * w, y = R() * h, r = 60 + R() * 140;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, 'rgba(0,0,0,0.28)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // 纸纹
  for (let i = 0; i < 2600; i++) {
    g.fillStyle = `rgba(239,230,212,${0.012 + R() * 0.03})`;
    g.fillRect(R() * w, R() * h, 0.6 + R(), 0.6 + R());
  }
  const v = g.createRadialGradient(w / 2, h * 0.45, h * 0.2, w / 2, h * 0.45, h * 0.75);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.55)');
  g.fillStyle = v; g.fillRect(0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.84);
}
