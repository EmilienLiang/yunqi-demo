// 埋点接口：默认只写本地（localStorage 'yq.telemetry'，最多 500 条），不联网。
// 需要上报时，在 index.html 里于 main.js 之前设置：
//   window.YQ_CONFIG = { telemetry: { endpoint: 'https://…', sample: 1 } }
// 事件：start（开始）、scene（每场到达）、choice（每次选择）、finish（通关）、replay（重玩）、tokenbox（打开信物匣）
const KEY = 'yq.telemetry';
const MAX = 500;

let session = Math.random().toString(36).slice(2, 10);

export function track(name, data = {}) {
  const ev = { t: Date.now(), s: session, e: name, ...data };
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]');
    list.push(ev);
    if (list.length > MAX) list.splice(0, list.length - MAX);
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch (e) { /* 存不下就算了 */ }
  const cfg = (window.YQ_CONFIG && window.YQ_CONFIG.telemetry) || null;
  if (cfg && cfg.endpoint && Math.random() < (cfg.sample ?? 1)) {
    try {
      const body = JSON.stringify(ev);
      if (navigator.sendBeacon) navigator.sendBeacon(cfg.endpoint, body);
      else fetch(cfg.endpoint, { method: 'POST', body, keepalive: true }).catch(() => {});
    } catch (e) { /* */ }
  }
  if (window.__game && window.__game.onTrack) window.__game.onTrack(ev);
  return ev;
}

export function readTelemetry() { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { return []; } }
export function newSession() { session = Math.random().toString(36).slice(2, 10); }
