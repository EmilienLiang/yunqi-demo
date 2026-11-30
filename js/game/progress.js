// 进度百分比（埋点用）：把 beat 看成有向无环图，边 = beat.next 和各选项的去向。
//   每个 beat 的时长 = 这个 beat 里台词配音时长之和；选项的「当下」和「回响」取各选项里最长的那一组；可选的「观察」不计。
//   before(b) = 从开头走到 b 之前的最长配音秒数；after(b) = 从 b（含）走到结局（含结局台词）的最长配音秒数；
//   pct(b) = before / (before + after) × 100，保留一位小数。沿任何一条边都只增不减；开头是 0，结局卡记 100。
// 纯函数，不依赖浏览器（node 自测直接 import）。
const END = 'END';

/** 一组台词的配音秒数之和 */
function sumLines(lines, dur) {
  let s = 0;
  for (const l of lines || []) if (l && l.id) s += dur(l.id) || 0;
  return s;
}

/** 一个 beat 的配音时长 */
export function beatDuration(beat, dur) {
  let s = 0;
  for (const st of beat.steps || []) {
    if (st.t === 'line') s += dur(st.id) || 0;
    else if (st.t === 'choice') s += Math.max(0, ...(st.opts || []).map(o => sumLines(o.lines, dur)));
    else if (st.t === 'echo') s += Math.max(0, ...(st.lines || []).map(g => sumLines(Array.isArray(g) ? g : [g], dur)));
  }
  return s;
}

/** beat 的去向：有选项带 next 时按各选项（没写 next 的选项走 beat.next），否则 beat.next */
export function beatEdges(beat) {
  const out = new Set();
  const opts = (beat.steps || []).filter(s => s.t === 'choice').flatMap(s => s.opts || []);
  if (opts.some(o => o.next)) for (const o of opts) out.add(o.next || beat.next);
  else out.add(beat.next);
  out.delete(undefined); out.delete(null); out.delete('');
  return [...out];
}

/** 收集一个结局里的全部台词（含结局里的回响） */
function endingLines(e) {
  const out = [];
  const walk = o => {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === 'object') { if (typeof o.id === 'string' && typeof o.text === 'string') out.push(o); else Object.values(o).forEach(walk); }
  };
  walk(e && e.lines);
  return out;
}

/**
 * raw：story.json；dur(id) → 配音秒数（manifest.vo[id].dur）。
 * 返回 { pct: {beat: 0–100}, dur, before, after, total, problems: [...] }；problems 非空（有环、走不到结局、去向不存在）时 pct 为空表。
 */
export function buildProgress(raw, dur) {
  const B = (raw && raw.beats) || {};
  const start = (raw.meta && raw.meta.start) || raw.start || Object.keys(B)[0];
  const problems = [];
  const edges = {}, d = {};
  for (const [id, b] of Object.entries(B)) {
    edges[id] = beatEdges(b);
    d[id] = beatDuration(b, dur);
    for (const v of edges[id]) if (v !== END && !B[v]) problems.push(`${id} 的去向 ${v} 不存在`);
    if (!edges[id].length) problems.push(`${id} 没有去向`);
  }
  d[END] = Math.max(0, ...((raw.endings || []).map(e => sumLines(endingLines(e), dur))));
  // 拓扑序（从开头出发的深度优先；同时查环）
  const order = [], mark = {};
  const visit = (u, path) => {
    if (mark[u] === 2) return;
    if (mark[u] === 1) { problems.push('有环：' + path.concat(u).join(' → ')); return; }
    mark[u] = 1;
    for (const v of edges[u] || []) if (v !== END && B[v]) visit(v, path.concat(u));
    mark[u] = 2;
    order.push(u);
  };
  if (B[start]) visit(start, []); else problems.push('开头 ' + start + ' 不存在');
  order.reverse();                                      // 拓扑序：开头在前
  const unreached = Object.keys(B).filter(id => !mark[id]);
  if (unreached.length) problems.push('从开头走不到：' + unreached.join('、'));
  // after：逆拓扑序
  const after = { [END]: d[END] };
  for (let i = order.length - 1; i >= 0; i--) {
    const u = order[i];
    const nx = (edges[u] || []).map(v => (v === END ? after[END] : after[v])).filter(v => v != null);
    if (!nx.length) { problems.push(`${u} 走不到结局`); continue; }
    after[u] = d[u] + Math.max(...nx);
  }
  // before：拓扑序
  const before = { [start]: 0 };
  for (const u of order) {
    if (before[u] == null) continue;
    for (const v of edges[u] || []) {
      if (v === END || !B[v]) continue;
      before[v] = Math.max(before[v] ?? 0, before[u] + d[u]);
    }
  }
  const pct = {};
  if (!problems.length) {
    for (const u of order) {
      const tot = before[u] + after[u];
      pct[u] = tot > 0 ? Math.round((before[u] / tot) * 1000) / 10 : 0;
    }
  }
  return { start, pct, dur: d, before, after, edges, total: after[start] ?? null, problems };
}
