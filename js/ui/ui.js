// 界面层（DOM）：字幕、动作提示、选择卡、信物提示、微光点、菜单印记与面板、换场题卡、结局卡、标题页、加载。
// 视觉：金色细线 + 朱砂印章；除字幕、动作提示、选项外不常驻控件。
import { $, el, esc as esc0, cnNum, sleep, LOAD_HINT_MS } from '../util.js?v=202612041847-7b3fe7';

// ---------------------------------------------------------------- 间隔号
// 上屏的文字里不出现间隔号「·」（及相近的 • ・ ‧ ∙ ･）。用户的文档 2026-12-01 起已不写间隔号（文档/12_游戏界面文案.md「题签排版」：
// 字段间用空格，横排分隔线写「 - 」，竖排写「│」）；制作数据里的地点名仍有间隔号，所以显示这一层照旧兜底。
//   noDots：间隔号换成全角空格（标签与内容之间、两句说明之间）；本文件的 esc 一律先过它，模板里的文字都不会带出间隔号；
//   sepHTML：并列的几段（时间地点题签、地点、结局卡小字）之间画一条细短线（.sep：横排横线、竖排竖线），返回 HTML。
//            认三种写法：间隔号、两边带空格的横杠「 - 」、竖杠「│」。全角空格不动，照样显示成空格（幕名「第一幕　死人自己开门」）。
const DOTS = /\s*[·•・‧∙･]\s*/g;
const SEPS = /\s*[·•・‧∙･│｜|]\s*|\s+[-–—]\s+/g;
export function noDots(s) { return String(s ?? '').replace(DOTS, '　').trim(); }
export function sepHTML(s) { return String(s ?? '').split(SEPS).map(x => esc0(x.trim())).filter(Boolean).join('<i class="sep" aria-hidden="true"></i>'); }
const esc = s => esc0(noDots(s));
import { paperTexture, inkTexture } from './textures.js?v=202612041847-7b3fe7';

const HINT = { tap: '轻点', hold: '按住', swipe_up: '上滑', swipe_down: '下滑', swipe_left: '左滑', swipe_right: '右滑' };

// ---------------------------------------------------------------- 字幕断行
// 不靠浏览器的 text-wrap：需要折行时由程序选断点。优先在靠近均分位置的标点之后断；每行不少于 4 个字、不超过一行能放下的字数；
// 不把标点放到行首、不把左引号/左书名号留在行尾、不拆开数字与英文词、不拆开「……」「——」。三行及以上同样按均分求最优。
const NO_START = '，。、；：？！…—”’」』）》〉】,.;:?!)';
const NO_END = '“‘「『（《〈【(';
const PUNCT = '，、；：。？！…—';
const CLOSE_Q = '”’」』）》';
function canBreak(t, i) {                      // 在 t[i-1] 与 t[i] 之间断
  const a = t[i - 1], b = t[i];
  if (NO_START.includes(b) || NO_END.includes(a)) return false;
  if (/[0-9A-Za-z]/.test(a) && /[0-9A-Za-z]/.test(b)) return false;
  return true;
}
function afterPunct(t, i) {                    // 断点前面是标点（或「标点 + 右引号」）
  const a = t[i - 1];
  return PUNCT.includes(a) || (CLOSE_Q.includes(a) && i >= 2 && PUNCT.includes(t[i - 2]));
}
// 没有合适的标点时，尽量断在虚词边上（「的了着」之后、「在把被和……」之前），少把一个词拆成两半。
// 不用分词词典：只按几条稳妥的规则加罚分——人名与常见称谓不拆（人名取自 story.characters），
// 数字后不断（「五｜十两」「那｜两块」）、「子们儿么」前不断（「箱｜子」）、叠字与「拍了拍」不断，行首/行尾不留「一个字 + 标点」。
// 「得」不算：「问得｜我心里一酸」「笑得｜不用…」是把动词和补语拆开
const SOFT_AFTER = '的了着地过吧呢吗';
const SOFT_BEFORE = '在把被和与就都也还又从往向对给让叫跟却才便再已正替朝同只';
// 能愿动词后面不断（「没人肯｜开的门」「丫头肯｜替我说」），「有/是」后面轻罚（「只有｜小姐」）
const MODAL = '肯能会要敢想该愿';
const ADV = '还也都就才又再已正只却便很太更';
// 限定词 + 数量：「最后｜一片」「这｜一回」「第｜一次」
const DET_END = '后初头第每这那某哪';
// 时间词后面不断：「明天｜还来不来」→ 断在时间词前面
const TIMEW = ['今天', '明天', '昨天', '今日', '明日', '昨日', '今夜', '昨夜', '今晚', '明早', '此刻', '那晚', '当晚', '那天', '这天', '那夜', '这会儿', '眼下'];
// 介词：后面不断（「替｜我」），优先断在它前面；方位词：前面不断（「摊子｜前」），优先断在它后面；
// 指示词 + 量词（「那家」「这只」）后面不断。都是罚分，不是硬约束。
const PREP = '替把被给向朝往从对跟同和与在';
const LOC = '前后上下里外中内旁';
const DEM = '这那每某哪';
const MEASURE = '个家只扇件把张条根块位道副盏杯碗双片枚封句声间座辆匹本笔串段身口';
const NUM = '一二三四五六七八九十百千万两几半';
const SUFFIX = '子们儿么';
const COMPL = '出过来去进起到';
const HAN = /[\u4e00-\u9fff]/;
const TITLES = ['长公主', '大小姐', '老夫人', '小姐', '嬷嬷', '刘嬷嬷', '世子', '太子', '将军', '姑娘', '公子', '夫人', '侯府', '伯府', '千金', '殿下', '父亲', '母亲', '姐姐', '妹妹', '公主', '贵妃', '掌柜', '丫鬟', '丫头', '原身', '原主'];
// 常用双字词（虚词、趋向补语等）：拆开比在别处断更难读，罚分低于人名
const COMMON = ['方才', '刚才', '已经', '忽然', '突然', '只是', '不过', '可是', '但是', '因为', '所以', '如果', '虽然', '仿佛', '似乎', '怎么', '什么', '这么', '那么', '多少', '自己', '一直', '一起',
  '旁人', '别人', '众人', '过去', '过来', '出来', '出去', '起来', '回来', '回去', '下来', '下去', '上来', '进来', '进去', '底细', '东西', '地方', '时候', '衣裳', '银子', '酒楼', '门房', '那笔', '这笔',
  // 含介词/方位词字的常用词：这些字在词里不按介词、方位词处理（「随从」「后背」）
  '随从', '自从', '听从', '从前', '从来', '从小', '从此', '对面', '对方', '面对', '相对', '跟前', '跟随', '同样', '一同', '不同', '如同', '相同', '向来', '方向', '一向',
  '往常', '往日', '以往', '往往', '前往', '和气', '温和', '暖和', '现在', '正在', '实在', '在意', '在乎', '好在', '自在', '所在', '存在', '被子', '被褥', '把握', '把柄', '与其',
  '后背', '背后', '身后', '身前', '后头', '前头', '里头', '外头', '上头', '后来', '以后', '之后', '然后', '最后', '前面', '后面', '里面', '外面', '上面', '下面', '旁边', '身旁',
  '眼前', '面前', '跟前', '门前', '门外', '门口', '上前', '下意识', '上回', '下回', '当中', '其中', '心里', '心中', '手里', '屋里', '夜里', '这里', '那里', '哪里'];
let SUB_WORDS = TITLES;
/** 设置不拆开的词（人名）：每个名字连同其中任意两字以上的连续片段（「云汐玥」→「汐玥」「云汐」） */
export function setSubWords(names) {
  const w = new Set(TITLES);
  for (const raw of names || []) {
    for (const s of String(raw || '').replace(/（.*?）|\(.*?\)/g, '').split(/[／\/、,，\s]+/)) {
      for (let i = 0; i < s.length; i++) for (let j = i + 2; j <= s.length; j++) w.add(s.slice(i, j));
    }
  }
  SUB_WORDS = [...w].filter(x => x.length >= 2 && [...x].every(c => HAN.test(c)));
}
function wordGuard(t) {                        // guard[i] = 在 t[i-1] 与 t[i] 之间断要加的罚分（拆人名/称谓 40，拆常用词 25）
  const g = new Uint8Array(t.length + 1);
  const mark = (list, v) => { for (const w of list) for (let p = t.indexOf(w); p >= 0; p = t.indexOf(w, p + 1)) for (let i = p + 1; i < p + w.length; i++) g[i] = Math.max(g[i], v); };
  mark(COMMON, 25); mark(SUB_WORDS, 40);
  // 「A不A」「A没A」「V一V」「V了V」（能不能、来不来、探一探、拍了拍）整体不拆
  for (let p = 0; p + 2 < t.length; p++) {
    if (t[p] === t[p + 2] && '不没一了'.includes(t[p + 1]) && HAN.test(t[p])) { g[p + 1] = Math.max(g[p + 1], 40); g[p + 2] = Math.max(g[p + 2], 40); }
  }
  // 数词和量词之间（「一｜片」「两｜只」）不拆
  for (let p = 0; p + 1 < t.length; p++) if (NUM.includes(t[p]) && MEASURE.includes(t[p + 1])) g[p + 1] = Math.max(g[p + 1], 40);
  // 短引语（引号内不超过 12 字）尽量整句放在一行：「那句｜“你得还我人情”」好过「“你得｜还我人情”」
  for (const [o, cl] of [['“', '”'], ['「', '」'], ['『', '』'], ['‘', '’']]) {
    for (let p = t.indexOf(o); p >= 0; p = t.indexOf(o, p + 1)) {
      const q = t.indexOf(cl, p + 1);
      if (q < 0 || q - p - 1 > 12) continue;
      for (let i = p + 2; i < q; i++) g[i] = Math.max(g[i], 35);
    }
  }
  // 时间词之后（单独记，不算「词内」）
  g.post = new Uint8Array(t.length + 1);
  for (const w of TIMEW) for (let p = t.indexOf(w); p >= 0; p = t.indexOf(w, p + 1)) g.post[p + w.length] = 15;
  return g;
}
function breakCost(t, i, guard, n = 2) {
  const a = t[i - 1], b = t[i];
  // 「在」后面紧跟「了着过」时是动词的补语（「算在了」），不当介词；字落在常用词里（「随从」「后背」）也不按介词、方位词算
  const prepB = PREP.includes(b) && !'了着过'.includes(t[i + 1] || '') && !guard[i + 1];
  const prepA = (PREP.includes(a) && !'了着过'.includes(b) && !guard[i - 1]) || (a === '了' && PREP.includes(t[i - 2] || ''));   // 「算在了｜一只…头上」也是把介词和宾语拆开
  const locB = LOC.includes(b) && !guard[i + 1], locA = LOC.includes(a) && !guard[i - 1];
  // 「一句｜明天还来不来」「那句｜“…”」：说话的量词后面接的是话的内容，可以断
  const speechM = '句声'.includes(a) && (NUM + DEM).includes(t[i - 2] || '');
  // 能愿动词管着后面整个动作（「肯替我说」）：它后面即使接介词也不算好断点
  const soft = !MODAL.includes(a) && ((SOFT_AFTER.includes(a) && !prepA) || (SOFT_BEFORE.includes(b) && (!PREP.includes(b) || prepB)) || locA || speechM);
  // 标点离中间不远时，宁可两行稍不齐也在标点后断；三行时句中断点更贵（尽量只留一处句中断）
  const mid = n >= 3 ? 45 : 20;
  let c = afterPunct(t, i) ? 0 : soft ? mid - 10 : mid;
  c += guard[i] + (guard.post ? guard.post[i] : 0);
  if (!afterPunct(t, i) && HAN.test(a) && HAN.test(b)) {
    if (prepA) c += 12;                                         // 介词后面（「替｜我」）
    if (PREP.includes(b) && !prepB) c += 12;                     // 动词与「在了」之间（「算｜在了」）
    if (locB) c += 12;                                           // 方位词前面（「摊子｜前」）
    if (DEM.includes(a) || (DEM.includes(t[i - 2] || '') && MEASURE.includes(a))) c += 12;   // 指示词（+ 量词）后面（「那家｜酒楼」）
    if (MODAL.includes(a) && !guard[i - 1]) c += 12;            // 能愿动词后面（「肯｜替我说」）
    if ('有是'.includes(a) && !guard[i - 1]) c += 6;             // 「只有｜小姐」
    if (a === '得') c += 12;                                     // 「问得｜我心里一酸」
    if (ADV.includes(a) && !guard[i - 1]) c += 15;               // 副词后面（「还｜来不来」）：副词跟着后面的动词走
    if (DET_END.includes(a) && NUM.includes(b) && MEASURE.includes(t[i + 1] || '')) c += 20;   // 「最后｜一片」
    if (MEASURE.includes(a) && NUM.includes(t[i - 2] || '') && !speechM) c += 12;            // 数量词和名词之间（「一片｜碎玉」）
  }
  if (HAN.test(b) && !PUNCT.includes(b)) {
    if (NUM.includes(a)) c += 15;
    if (SUFFIX.includes(b)) c += 15;
    if (a === b) c += 15;                                        // 叠字（「轻轻」「悄悄」）
    // 动词和趋向补语之间（「喊｜出的」「穿｜过去」）；「去/来」后面接动词时是「去做某事」，断在它前面没问题，断在它后面不好（「去｜探一探」）
    const nx = t[i + 1] || '';
    if (HAN.test(a) && !PUNCT.includes(a) && COMPL.includes(b) && (!HAN.test(nx) || COMPL.includes(nx) || '了着的地得'.includes(nx))) c += 8;
    if ('去来'.includes(a) && HAN.test(t[i - 2] || '') && !COMPL.includes(t[i - 2] || '') && !guard[i - 1]) c += 8;
    if (HAN.test(a) && !PUNCT.includes(a) && '了着的地得吗呢吧'.includes(b)) c += 15;   // 助词不放行首（「算在｜了」）
  }
  if (i + 1 < t.length && PUNCT.includes(t[i + 1])) c += 12;   // 下一行开头只有一个字就碰到标点（「他，」）
  else if (i + 2 < t.length && PUNCT.includes(t[i + 2])) c += 6;   // 两个字就碰到标点（「一酸，」）
  if (i >= 2 && PUNCT.includes(t[i - 2]) && !PUNCT.includes(a)) c += 12;   // 上一行末尾标点后只挂一个字
  return c;
}
// ---------------------------------------------------------------- 屏尾标点
// 一屏的结尾只留 ？！……——；句号、逗号、顿号、分号、冒号去掉。结尾是右引号/右括号时符号保留，去掉紧挨在它前后的上述标点。
// 「…说：」→「…说」；「…站着呢”。」→「…站着呢”」；「“殿下”，」→「“殿下”」；「…走吧。”」→「…走吧”」；「……。」→「……」；「？”」原样。
// 只处理屏尾，句中（含折行处）的标点不动。右引号/右括号集合与数据校验一致：” ’ 」 』 ） )
const TAIL_DROP = '。，、；：,;:';
const TAIL_CLOSE = '”’」』）)';
export function subTail(text) {
  let s = String(text).replace(/\s+$/, '');
  while (s && TAIL_DROP.includes(s[s.length - 1])) s = s.slice(0, -1).replace(/\s+$/, '');
  if (s && TAIL_CLOSE.includes(s[s.length - 1])) {
    let body = s.slice(0, -1);
    while (body && TAIL_DROP.includes(body[body.length - 1])) body = body.slice(0, -1);
    s = body + s[s.length - 1];
  }
  return s;
}

/** 在 t 里选 n-1 个断点折成 n 行（动态规划求总代价最小）；punctOnly 时只允许断在标点后。排不下返回 null */
function layoutLines(t, n, maxChars, minLen, guard, punctOnly) {
  const L = t.length, target = L / n, INF = 1e9;
  // dp[k][i]：前 i 个字折成 k 行的最小代价；代价 = 各行长度偏离均分的平方 + 断点罚分
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(L + 1).fill(INF));
  const from = Array.from({ length: n + 1 }, () => new Int32Array(L + 1).fill(-1));
  dp[0][0] = 0;
  for (let k = 1; k <= n; k++) {
    for (let i = 1; i <= L; i++) {
      if (k < n && (i >= L || !canBreak(t, i) || (punctOnly && !afterPunct(t, i)))) continue;
      if (k === n && i !== L) continue;
      for (let j = Math.max(0, i - maxChars); j <= i - minLen; j++) {
        if (dp[k - 1][j] >= INF) continue;
        const len = i - j;
        const c = dp[k - 1][j] + (len - target) * (len - target) + (k < n ? breakCost(t, i, guard, n) : 0);
        if (c < dp[k][i]) { dp[k][i] = c; from[k][i] = j; }
      }
    }
  }
  if (dp[n][L] >= INF) return null;
  const cut = [];
  for (let k = n, i = L; k > 0; k--) { cut.push(i); i = from[k][i]; }
  cut.reverse();
  const lines = []; let s = 0;
  for (const e of cut) { lines.push(t.slice(s, e)); s = e; }
  return lines;
}
/** 把一段字幕折成若干行（返回行数组）；maxChars = 一行最多能放下的字数。
 *  先按最少行数求最优；若其中有断点不在标点后，而存在不超过三行、每行不少于 minLen 字、断点全在标点后的排法，
 *  就改用这种（行数尽量少，同行数里最均衡）——宁可多排一行，也不从词中间断开。 */
export function breakSub(t, maxChars, minLen = 4) {
  const L = t.length;
  if (L <= maxChars || maxChars < minLen) return [t];
  const guard = wordGuard(t);
  const n0 = Math.ceil(L / maxChars);
  let best = null;
  for (let n = n0; n <= 6 && !best; n++) best = layoutLines(t, n, maxChars, minLen, guard, false);
  if (!best) return [t];
  let pos = 0;
  const allPunct = best.slice(0, -1).every(ln => { pos += ln.length; return afterPunct(t, pos); });
  if (!allPunct) {
    for (let n = n0; n <= Math.max(3, best.length) && n <= 3; n++) {
      const alt = layoutLines(t, n, maxChars, minLen, guard, true);
      if (alt) return alt;
    }
  }
  return best;
}

export class UI {
  constructor(stageEl, ctx) {
    this.stageEl = stageEl;
    this.ctx = ctx;               // { story, state, audio, emit }
    if (ctx && ctx.story) setSubWords(Object.values(ctx.story.characters || {}).map(c => c && c.name));
    this.root = $('#ui', stageEl);
    this.fns = {};
    this.build();
  }
  on(name, fn) { (this.fns[name] || (this.fns[name] = new Set())).add(fn); }
  emit(name, v) { const s = this.fns[name]; if (s) for (const f of s) f(v); }
  sfx(id) { this.ctx.audio.sfx(id); }

  build() {
    const r = this.root;
    // 生成纸与墨的底纹（一次）
    document.documentElement.style.setProperty('--paper-img', `url(${paperTexture()})`);
    document.documentElement.style.setProperty('--ink-img', `url(${inkTexture()})`);
    r.innerHTML = `
      <div class="shade-bottom"></div>
      <div id="glints"></div>
      <div id="subs"><div class="echo-hint"><i class="d"></i><span class="k">回响</span><span class="f"></span></div>
        <div class="sub-tag"></div><div class="sub-text"></div><i class="sub-next"></i></div>
      <div id="note"><div class="slip"><i class="edge t"><i class="r"></i><b class="mark"></b><i class="r rr"></i></i><div class="body"></div><i class="edge b"><i class="bar"></i></i></div><i class="note-next"></i></div>
      <div id="caption"><i class="rule"></i><span class="t"></span><i class="rule r"></i></div>
      <div id="prompt"><div class="glyph"></div><div class="verb"></div><div class="hint"></div></div>
      <div id="choices"></div>
      <div id="token-toast"><span class="k">信物</span><i class="line"></i><span class="f"></span></div>
      <div id="flash"></div>
      <button id="seal-btn" data-ui aria-label="菜单">绮</button>
      <div id="menu" data-ui></div>
      <div id="card"><div class="cols"><div class="vcol act"></div><div class="vcol title"></div><div class="vcol place"></div></div><div class="num"></div></div>
      <div id="endcard" data-ui></div>
      <div id="sheet" data-ui></div>
      <div id="confirm" data-ui><div class="box"><p></p><div class="row"><button class="no">再想想</button><button class="go">进入</button></div></div></div>
      <div id="title" data-ui></div>
      <div id="loading"><i class="ink"></i><span>入戏中</span><div class="bar"><i></i></div></div>
    `;
    this.el = {
      shade: $('.shade-bottom', r), subs: $('#subs', r), tag: $('.sub-tag', r), text: $('.sub-text', r), next: $('.sub-next', r),
      echo: $('.echo-hint', r), echoF: $('.echo-hint .f', r),
      note: $('#note', r), noteBody: $('#note .body', r), noteBar: $('#note .bar', r), noteNext: $('#note .note-next', r),
      caption: $('#caption', r), captionT: $('#caption .t', r),
      prompt: $('#prompt', r), glyph: $('#prompt .glyph', r), verb: $('#prompt .verb', r), hint: $('#prompt .hint', r),
      choices: $('#choices', r), toast: $('#token-toast', r), toastF: $('#token-toast .f', r), flash: $('#flash', r),
      seal: $('#seal-btn', r), menu: $('#menu', r), card: $('#card', r), end: $('#endcard', r), sheet: $('#sheet', r),
      confirm: $('#confirm', r), title: $('#title', r), loading: $('#loading', r), loadBar: $('#loading .bar i', r), glints: $('#glints', r),
    };
    this.el.seal.addEventListener('click', e => { e.stopPropagation(); this.toggleMenu(); });
    this.el.menu.addEventListener('click', e => this.menuClick(e));
    this.el.sheet.addEventListener('click', e => this.sheetClick(e));
    this.el.confirm.addEventListener('click', e => {
      if (e.target.closest('.go')) { this.closeConfirm(); this.confirmCb && this.confirmCb(); }
      else if (e.target.closest('.no') || e.target === this.el.confirm) this.closeConfirm();
    });
    // 菜单打开时点空白处关闭
    this.stageEl.addEventListener('pointerdown', e => {
      if (this.menuOpen && !e.target.closest('#menu') && !e.target.closest('#seal-btn')) { e.stopPropagation(); this.toggleMenu(false); }
    }, true);
  }

  setScale(w) { this.stageEl.style.setProperty('--u', (w / 390).toFixed(4) + 'px'); }

  /** 素材负责人给了界面图（洒金笺、水墨底、印章）就换上，没有就用程序生成的底纹 */
  applySkin(assets) {
    const root = document.documentElement, ui = this.root;
    const use = (id, cssVar, cls) => {
      const rel = assets.ui(id);
      if (!rel) return;
      // CSS 变量里的相对 url 会按使用它的样式表（css/）解析，所以换成绝对地址
      const url = new URL(rel, location.href).href;
      const img = new Image();
      img.onload = () => { root.style.setProperty(cssVar, `url("${url}")`); if (cls) ui.classList.add(cls); };
      img.onerror = () => assets.noteFail(url, 'ui');
      img.src = url;
    };
    use('paper_gold', '--paper-img');
    use('ink_wash', '--inkwash-img', 'has-inkwash');
    use('seal_qi', '--seal-img', 'has-seal-img');
    use('seal_round', '--stamp-img', 'has-stamp-img');
  }

  // ================================================================ 字幕
  lineStart({ kind, name, offscreen }) {
    const s = this.el.subs;
    s.classList.remove('narr', 'thought', 'self', 'speech');
    s.classList.add(kind);
    const tag = this.el.tag;
    tag.classList.remove('self');
    if (kind === 'speech') {
      tag.innerHTML = `<i class="rule"></i><span class="name">${esc(name)}</span>${offscreen ? '<span class="off">（门外）</span>' : ''}<i class="rule r"></i>`;
      if (offscreen) tag.querySelector('.off').textContent = typeof offscreen === 'string' ? `（${noDots(offscreen)}）` : '（画外）';
      tag.classList.add('on');
    } else if (kind === 'self') {
      tag.innerHTML = `<span class="name">我</span>`;
      tag.classList.add('self', 'on');
    } else if (kind === 'thought') {
      // 心声：与角色名同一套样式（小号金字、两侧细线），和旁白区分开（两者都是云绮的声音）
      tag.innerHTML = `<i class="rule"></i><span class="name">我的心声</span><i class="rule r"></i>`;
      tag.classList.add('on');
    } else {
      tag.classList.remove('on');
    }
    this.el.shade.classList.add('on');
    this.nextHint(false);
  }
  /** 画面字幕（一屏）的显示文字：见 subTail。只在显示层；回看、结局卡、配音文本都不受影响 */
  static subDisplay(text) { return subTail(text); }
  /** 当前字幕框一行能放下的字数（按字幕的字号、字距实测，随画幅与字幕类别缓存） */
  subMaxChars() {
    const host = this.el.subs, w = host.clientWidth;
    const key = host.className + ':' + w;
    if (this.subMaxKey !== key) {
      const probe = el('span', 'seg');
      probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;animation:none';
      probe.textContent = '国'.repeat(20);
      this.el.text.appendChild(probe);
      const adv = probe.getBoundingClientRect().width / 20 || 18;
      probe.remove();
      this.subMax = Math.max(6, Math.floor((w * 0.98) / adv));
      this.subMaxKey = key;
    }
    return this.subMax;
  }
  sub(text) {
    text = UI.subDisplay(text);
    const t = this.el.text;
    for (const old of t.querySelectorAll('.seg:not(.out)')) {
      old.classList.add('out');
      setTimeout(() => old.remove(), 180);
    }
    const seg = el('span', 'seg');
    const lines = breakSub(text, this.subMaxChars());
    if (lines.length > 1) { for (const ln of lines) seg.appendChild(el('span', 'ln', esc(ln))); seg.classList.add('ml'); }
    else seg.textContent = noDots(text);
    t.appendChild(seg);
  }
  clearSubs() {
    for (const old of this.el.text.querySelectorAll('.seg:not(.out)')) { old.classList.add('out'); setTimeout(() => old.remove(), 260); }
    this.el.tag.classList.remove('on');
    this.nextHint(false);
  }
  shade(on) { this.el.shade.classList.toggle('on', on); }
  nextHint(on) { this.el.next.classList.toggle('on', on); }

  // ================================================================ 无声旁白：笺
  // 配音字幕的反色：半透明浅纸、羽化边、上下极细金线、深墨字无描边。位置与字幕区相同，高度随行数。
  /** 笺一行能放下的字数（按笺的字号、字距与内宽实测；用 offsetWidth，不受出场缩放影响） */
  noteMaxChars() {
    const body = this.el.noteBody, w = body.clientWidth;
    if (!w) return this.noteMax || 17;
    if (this.noteMaxKey !== w) {
      const probe = el('span', 'seg');
      probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;animation:none';
      probe.textContent = '国'.repeat(20);
      body.appendChild(probe);
      const adv = probe.offsetWidth / 20 || 17;
      probe.remove();
      this.noteMax = Math.max(6, Math.floor((w * 0.98) / adv));
      this.noteMaxKey = w;
    }
    return this.noteMax;
  }
  /** 笺出场：配音字幕的字收起（说话人标签只是隐去，句中旁白结束后回来） */
  noteOpen() {
    clearTimeout(this.noteTimer);
    for (const old of this.el.text.querySelectorAll('.seg:not(.out)')) { old.classList.add('out'); setTimeout(() => old.remove(), 260); }
    this.nextHint(false);
    this.el.subs.classList.add('noted');
    this.el.shade.classList.add('on');
    this.el.note.classList.add('on');
  }
  /** 换一屏旁白：笺不动，字交叉淡入淡出；逐行淡入（不打字机） */
  note(text, { timed = false } = {}) {
    text = subTail(text);
    const b = this.el.noteBody, n = this.el.note;
    const olds = [...b.querySelectorAll('.seg:not(.out)')];
    for (const old of olds) { old.classList.add('out'); setTimeout(() => old.remove(), 360); }
    const seg = el('span', 'seg');
    breakSub(text, this.noteMaxChars()).forEach((ln, i) => { const s = el('span', 'ln', esc(ln)); s.style.setProperty('--i', i); seg.appendChild(s); });
    if (olds.length) seg.classList.add('x');
    b.appendChild(seg);
    const h = seg.offsetHeight;
    if (!olds.length) { b.classList.add('snap'); b.style.height = h + 'px'; void b.offsetHeight; b.classList.remove('snap'); }
    else b.style.height = h + 'px';
    n.classList.toggle('timed', !!timed);
    this.noteProgress(0);
  }
  /** 自动续播时底边金线随计时收短（很淡） */
  noteProgress(p) {
    if (!this.el.note.classList.contains('timed')) return;
    this.el.noteBar.style.transform = `scaleX(${(1 - 0.82 * Math.min(1, Math.max(0, p))).toFixed(4)})`;
  }
  /** 这一屏的字立刻显全（出场后很快的一次点按） */
  noteReveal() { const s = this.el.noteBody.querySelector('.seg:not(.out)'); if (s) s.classList.add('rev'); }
  noteHint(on) { this.el.noteNext.classList.toggle('on', on); }
  /** 笺退场（now：立刻收掉，不留残影；用于跳转、回标题） */
  noteClose(now = false) {
    const n = this.el.note, b = this.el.noteBody;
    clearTimeout(this.noteTimer);
    this.el.subs.classList.remove('noted');
    this.noteHint(false);
    const wipe = () => { b.textContent = ''; b.style.height = ''; n.classList.remove('timed'); this.el.noteBar.style.transform = ''; };
    if (now) { n.classList.add('snap'); n.classList.remove('on'); wipe(); void n.offsetHeight; n.classList.remove('snap'); return; }
    n.classList.remove('on');
    this.noteTimer = setTimeout(wipe, 360);
  }

  // ================================================================ 时间地点小字（场景开头）
  /** caption(text) 淡入；caption(null) 淡出；caption(null, text) 只在仍显示 text 时淡出 */
  caption(text, only) {
    const c = this.el.caption;
    if (text) {
      this.el.captionT.innerHTML = sepHTML(text);
      this.el.caption.setAttribute('aria-label', noDots(text));
      c.classList.remove('on'); void c.offsetHeight; c.classList.add('on');
      this.captionText = text;
    } else if (only == null || this.captionText === only) {
      c.classList.remove('on');
      this.captionText = null;
    }
  }
  echo(flag) {
    if (flag) { this.el.echoF.textContent = noDots(flag); this.el.echo.classList.add('on'); }
    else this.el.echo.classList.remove('on');
  }

  // ================================================================ 动作提示
  /** 返回控制器：strong() / progress(p) / fail() / success() / hide() */
  prompt({ label, gesture }) {
    const p = this.el.prompt, g = this.el.glyph;
    const kind = gesture && gesture.startsWith('swipe') ? 'swipe' : (gesture === 'hold' ? 'hold' : 'tap');
    p.className = '';
    g.className = 'glyph ' + kind + (kind === 'swipe' ? ' ' + gesture.slice(6) : '');
    if (kind === 'hold') {
      g.innerHTML = `<svg viewBox="0 0 64 64"><circle class="track" cx="32" cy="32" r="18"/><circle class="arc" cx="32" cy="32" r="18" stroke-dasharray="113.1" stroke-dashoffset="113.1"/></svg><i class="dot"></i>`;
    } else if (kind === 'swipe') {
      g.innerHTML = `<i class="rail"></i><i class="dot"></i>`;
    } else g.innerHTML = `<i class="dot"></i>`;
    this.el.verb.textContent = noDots(label) || '继续';
    this.el.hint.textContent = HINT[gesture] || '轻点';
    void p.offsetWidth;
    p.classList.add('on');
    const arc = g.querySelector('.arc');
    return {
      strong: () => p.classList.add('strong'),
      progress: v => { if (arc) arc.style.strokeDashoffset = String(113.1 * (1 - Math.max(0, Math.min(1, v)))); },
      fail: () => { p.classList.remove('fail'); void p.offsetWidth; p.classList.add('fail', 'strong'); },
      success: () => { p.classList.add('done'); this.flash(); setTimeout(() => { p.className = ''; }, 800); },
      hide: () => { p.className = ''; },
    };
  }
  flash() { const f = this.el.flash; f.classList.add('on'); setTimeout(() => f.classList.remove('on'), 90); }

  // ================================================================ 选择
  /** 显示选项卡；返回 { picked: Promise<number>, stamp(i), leave() } */
  choices(opts) {
    const box = this.el.choices;
    box.className = '';
    box.innerHTML = '<div class="ask">此刻，我想……</div>' + opts.map((o, i) => `<button class="card" data-ui data-i="${i}"><span class="t">${esc(o.label)}</span><i class="seal">定</i></button>`).join('');
    void box.offsetWidth;
    requestAnimationFrame(() => box.classList.add('on'));
    let resolve;
    const picked = new Promise(r => { resolve = r; });
    let done = false;
    box.onclick = e => {
      const b = e.target.closest('.card');
      if (!b || done) return;
      done = true;
      resolve(Number(b.dataset.i));
    };
    return {
      picked,
      pick: i => { if (!done) { done = true; resolve(i); } },
      stamp: async i => {
        box.classList.add('picked');
        const cards = [...box.querySelectorAll('.card')];
        cards.forEach((c, k) => c.classList.add(k === i ? 'chosen' : 'other'));
        await sleep(110);
        const s = cards[i] && cards[i].querySelector('.seal');
        if (s) s.classList.add('on');
        this.sfx('ui_seal');
        await sleep(650);
      },
      leave: async () => { box.classList.add('leave'); box.classList.remove('on'); await sleep(820); box.innerHTML = ''; box.className = ''; },
    };
  }

  token(flag) {
    const t = this.el.toast;
    this.el.toastF.textContent = noDots(flag);
    t.classList.remove('on'); void t.offsetWidth;
    t.classList.add('on');
    this.sfx('ui_token');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => t.classList.remove('on'), 4600);
  }

  // ================================================================ 可观察物
  glints(items, onPick) {
    this.clearGlints();
    this.glintItems = items.map((it, i) => {
      const b = el('button', 'glint');
      b.setAttribute('data-ui', '');
      b.innerHTML = `<i class="halo"></i><i class="ring"></i><i class="core"></i><span class="lbl">${esc(it.label)}</span>`;
      b.style.left = '0px'; b.style.top = '0px';
      b.addEventListener('click', e => { e.stopPropagation(); if (b.classList.contains('seen')) return; b.classList.add('seen'); this.sfx('ui_tap'); onPick(i); });
      this.el.glints.appendChild(b);
      setTimeout(() => b.classList.add('on'), 200 + i * 260);
      return { b, at: it.at || [0.5, 0.5] };
    });
  }
  updateGlints(project) {
    if (!this.glintItems) return;
    const W = this.stageEl.clientWidth || 390, H = this.stageEl.clientHeight || 844, m = 30 * (W / 390);
    for (const g of this.glintItems) {
      let [x, y] = project(g.at[0], g.at[1]);
      // 光点出了画面（镜头朝着别处，竖屏只看得到底图的一部分）：贴在画面边上（离边 30px），点了照样播那条观察
      const ex = Math.min(W - m, Math.max(m, x)), ey = Math.min(H - 2 * m, Math.max(2 * m, y));
      const edge = ex !== x || ey !== y;
      if (g.edge !== edge) { g.edge = edge; g.b.classList.toggle('edge', edge); }
      x = ex; y = ey;
      g.b.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      // 标签别出画：按标签实际宽度判断，居中放不下时改为向内对齐
      const w = W;
      if (!g.lw) { const l = g.b.querySelector('.lbl'); g.lw = (l && l.offsetWidth) || 0; }   // 还没显示出来时量到 0，下一帧再量
      const half = g.lw / 2 + 8;
      const side = x - half < 0 ? 'l' : x + half > w ? 'r' : 'c';
      if (g.side !== side) { g.side = side; g.b.dataset.side = side; }
      // 微光本身贴着/出了画面边缘时，标签仍夹在画面内（离边 8px）
      const u = w / 390, lbl = g.b.querySelector('.lbl');
      if (lbl) {
        if (side === 'l') lbl.style.left = Math.max(14 * u, 8 - (x - 26 * u)) + 'px';
        else if (side === 'r') lbl.style.right = Math.max(14 * u, 8 - (w - x - 26 * u)) + 'px';
        else { lbl.style.left = ''; lbl.style.right = ''; }
      }
    }
  }
  /** 还没看过的光点个数 */
  glintsLeft() { return this.glintItems ? this.glintItems.filter(g => !g.b.classList.contains('seen')).length : 0; }
  clearGlints() {
    if (!this.glintItems) return;
    for (const g of this.glintItems) { g.b.classList.remove('on'); const b = g.b; setTimeout(() => b.remove(), 900); }
    this.glintItems = null;
  }

  // ================================================================ 菜单
  showSeal(on) { this.el.seal.classList.toggle('on', on); if (!on) this.toggleMenu(false); }
  toggleMenu(force) {
    const open = force ?? !this.menuOpen;
    if (open === !!this.menuOpen) return;
    this.menuOpen = open;
    if (open) {
      const st = this.ctx.state.meta.settings;
      this.el.menu.innerHTML = `
        <button data-a="auto"><span>自动播放</span><span class="st">${st.auto ? '开' : '关'}</span></button>
        <button data-a="log"><span>回看</span><span class="st">›</span></button>
        <button data-a="vol"><span>音量</span><span class="st">›</span></button>
        <button data-a="tokens"><span>信物匣</span><span class="st">${this.ctx.state.run ? this.ctx.state.run.tokens.length : 0}</span></button>
        <button data-a="chap"><span>场次</span><span class="st">›</span></button>
        <button data-a="title"><span>回到标题</span><span class="st"></span></button>`;
      this.sfx('ui_open');
    } else this.sfx('ui_close');
    this.el.menu.classList.toggle('on', open);
    if (!this.sheetOpen) this.emit('pause', open);
  }
  menuClick(e) {
    const b = e.target.closest('button');
    if (!b) return;
    e.stopPropagation();
    const a = b.dataset.a;
    if (a === 'auto') {
      const v = !this.ctx.state.meta.settings.auto;
      this.ctx.state.setSetting('auto', v);
      b.querySelector('.st').textContent = v ? '开' : '关';
      this.emit('auto', v);
      this.sfx('ui_tap');
      return;
    }
    if (a === 'title') { this.toggleMenu(false); this.emit('title'); return; }
    this.openSheet(a);
  }

  // ================================================================ 面板
  openSheet(kind) {
    const S = this.el.sheet;
    const { story, state, audio } = this.ctx;
    let head = '', body = '';
    if (kind === 'log') {
      head = '回看';
      const list = state.run ? state.run.backlog : [];
      body = list.length ? '<div class="log">' + list.map(x => {
        if (x.k === 'pick') return `<p class="pick">我选择　${esc(x.t)}</p>`;
        if (x.k === 'speech') return `<p><b>${esc(x.n)}</b>${esc(x.t)}</p>`;
        if (x.k === 'self') return `<p><b class="me">我</b>${esc(x.t)}</p>`;
        if (x.k === 'thought') return `<p class="th">${esc(x.t)}</p>`;
        if (x.k === 'note') return `<p class="note">${esc(x.t)}</p>`;
        return `<p>${esc(x.t)}</p>`;
      }).join('') + '</div>' : '<div class="log"><p class="empty">还没有可回看的话</p></div>';
    } else if (kind === 'vol') {
      head = '音量';
      const st = state.meta.settings;
      const row = (k, n) => `<label>${n}<span>${Math.round(st[k] * 100)}</span><input type="range" min="0" max="100" value="${Math.round(st[k] * 100)}" data-k="${k}" style="--p:${Math.round(st[k] * 100)}%"></label>`;
      body = `<div class="vol">${row('music', '音乐')}${row('voice', '人声')}${row('sfx', '音效与环境')}<p class="note">戴上耳机，效果更好。</p></div>`;
    } else if (kind === 'tokens') {
      head = '信物匣';
      const now = new Set(state.run ? state.run.tokens : []);
      const seen = new Set(state.meta.tokensSeen);
      const total = Math.max(story.flags.length, 1);
      // 只数当前数据里有的信物（老存档里改了名的旧信物名不计入，也不显示）
      const seenN = story.flags.filter(f => seen.has(f)).length, nowN = story.flags.filter(f => now.has(f)).length;
      const sub = `本局 ${nowN} 件　历来 ${seenN}/${story.meta.tokenTotal || total}`;
      head += `<small>${sub}</small>`;
      body = '<div class="tokens">' + story.flags.map(f => {
        const n = [...noDots(f)].length;           // 字数：长名字在 CSS 里收字距 / 略缩字号，一列排完、不压「今」印
        if (now.has(f)) return `<div class="tk now"><span style="--n:${n}">${esc(f)}</span></div>`;
        if (seen.has(f)) return `<div class="tk past"><span style="--n:${n}">${esc(f)}</span></div>`;
        return `<div class="tk none"><span>未得</span></div>`;
      }).join('') + '</div><p class="tokens-note">每一次选择都会留下一件信物，往后的戏里自有回应。换一种选法，匣子里会多出别的东西。</p>';
      this.emit('tokenbox');
    } else if (kind === 'chap') {
      head = '场次';
      const reached = new Set(state.meta.scenesReached);
      const curScene = state.run && story.beat(state.run.beat) ? story.beat(state.run.beat).scene : null;
      let lastAct = -1;
      body = '<div class="chap">';
      for (const sc of story.scenes) {
        if (sc.act !== lastAct) { lastAct = sc.act; body += `<h3>${sepHTML(story.actTitle(sc.act))}</h3>`; }
        const ok = reached.has(sc.n);
        body += `<button data-n="${sc.n}" class="${ok ? '' : 'lock'} ${sc.n === curScene ? 'cur' : ''}"><span class="n">第${cnNum(sc.n)}场</span><span class="t">${ok ? esc(sc.title) : '未至'}</span><span class="p">${ok ? sepHTML(sc.place || '') : ''}</span></button>`;
      }
      body += '</div>';
    }
    S.innerHTML = `<header><h2>${head}</h2><button class="close" data-a="close">收起</button></header><div class="body">${body}</div>`;
    S.dataset.kind = kind;
    S.classList.add('on');
    this.sheetOpen = true;
    this.el.menu.classList.remove('on'); this.menuOpen = false;
    this.emit('pause', true);
    this.sfx('ui_page');
    if (kind === 'log') { const b = $('.body', S); requestAnimationFrame(() => { b.scrollTop = b.scrollHeight; }); }
    if (kind === 'vol') {
      for (const inp of S.querySelectorAll('input[type=range]')) {
        inp.addEventListener('input', () => {
          const v = Number(inp.value) / 100;
          inp.style.setProperty('--p', inp.value + '%');
          inp.parentElement.querySelector('span').textContent = inp.value;
          const prev = state.meta.settings[inp.dataset.k];
          audio.setVolume(inp.dataset.k, v);
          state.meta.settings[inp.dataset.k] = v;
          if ((prev === 0) !== (v === 0)) this.emit('vol', { k: inp.dataset.k, v });   // 拖到 0 或从 0 拖回来（埋点）
        });
        inp.addEventListener('change', () => { state.persist(); audio.sfx(inp.dataset.k === 'sfx' ? 'bell' : 'ui_tap'); });
      }
    }
  }
  closeSheet() {
    this.el.sheet.classList.remove('on');
    this.sheetOpen = false;
    this.emit('pause', false);
    this.sfx('ui_close');
  }
  sheetClick(e) {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.a === 'close') { this.closeSheet(); return; }
    if (t.dataset.n) {
      const n = Number(t.dataset.n);
      const sc = this.ctx.story.scene(n);
      this.confirm(`去往第${cnNum(n)}场《${sc.title}》？`, () => { this.closeSheet(); this.emit('chapter', n); });
    }
  }
  confirm(text, cb) {
    $('p', this.el.confirm).textContent = noDots(text);
    this.confirmCb = cb;
    this.el.confirm.classList.add('on');
  }
  closeConfirm() { this.el.confirm.classList.remove('on'); }

  // ================================================================ 换场题卡
  async card({ act, title, place, n }, hold = 1.6, wait = s => sleep(s * 1000)) {
    const c = this.el.card;
    // 场卡竖排：地点「将军府 · 喜房」里的间隔号换成全角空格（用户 2026-12-01 定：场卡上不要竖细线）；幕名在文档里本来就是全角空格
    $('.act', c).innerHTML = sepHTML(act || '');
    $('.title', c).textContent = noDots(title || '');
    $('.place', c).textContent = noDots(place || '');
    $('.num', c).textContent = n ? `第${cnNum(n)}场` : '';
    c.classList.remove('out');
    void c.offsetWidth;
    c.classList.add('on');
    this.sfx('ui_whoosh');
    await wait(0.7 + hold);
    c.classList.add('out');
    c.classList.remove('on');
    await wait(0.6);
  }

  // ================================================================ 结局卡
  endCard({ title, kicker, tokens, seen, total }) {
    const E = this.el.end;
    E.className = '';
    E.innerHTML = `
      <div class="top"><span class="kicker">${sepHTML(kicker || '寿宴前夜│待续')}</span><h1>${esc(title)}</h1><span class="stamp">待续</span></div>
      <div class="text"></div>
      <div class="foot">
        <div class="lbl">本局信物<b>${(tokens || []).length} 件${(tokens || []).length > 6 ? '　左右滑动' : ''}</b></div>
        <div class="mine">${(tokens || []).map(t => `<span>${esc(t)}</span>`).join('') || '<span>无</span>'}</div>
        <div class="stat">此夜见闻 ${seen.length}/${total}　${Array.from({ length: total }, (_, i) => `<i class="${seen.includes(i) ? 'got' : ''}"></i>`).join('')}</div>
        <div class="btns"><button class="btn-seal" data-a="again">重读本篇</button><button class="btn-line" data-a="tokens">查看信物</button></div>
      </div>`;
    void E.offsetWidth;
    E.classList.add('on');
    E.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.a === 'again') this.emit('again');
      if (b.dataset.a === 'tokens') this.openSheet('tokens');
    };
    // 正文较长、一屏放不下时逐级收紧（字号、行距、上方留白），仍放不下才滚动
    const over = () => E.scrollHeight > E.clientHeight + 1;
    const len = s => [...s.textContent].length;
    const fit = () => {
      E.classList.remove('dense', 'dense2');
      for (const s of E.querySelectorAll('.mine span.two')) s.classList.remove('two');
      if (over()) E.classList.add('dense');
      if (over()) E.classList.add('dense2');
      // 小屏上还放不下（本局有 9–11 字的长信物，竖签一排被最长的那张撑高）：从最长的竖签起折成两列，直到放得下；6 字以内不折。
      // 量的时候底栏还带着淡入前的 translateY(10u)、正文段落还在 subIn 动画里，scrollHeight 会多出十来个 u：超出 12u 才算放不下
      const u = (this.stageEl.clientWidth || 390) / 390;
      const slips = [...E.querySelectorAll('.mine span')].sort((a, b) => len(b) - len(a));
      for (const s of slips) {
        if (E.scrollHeight - E.clientHeight <= 12 * u || len(s) <= 6) break;
        s.style.setProperty('--h', Math.ceil(len(s) / 2));
        s.classList.add('two');
      }
    };
    return {
      line: text => { const p = el('p'); p.textContent = noDots(text); $('.text', E).appendChild(p); fit(); },
      foot: () => { E.classList.add('foot-on'); fit(); },
    };
  }
  hideEnd() { this.el.end.classList.remove('on', 'foot-on'); setTimeout(() => { if (!this.el.end.classList.contains('on')) this.el.end.innerHTML = ''; }, 800); }

  // ================================================================ 标题页
  /** onGesture 在点按事件的同步调用栈里执行（解锁音频/视频必须如此） */
  title({ logo, hook, caption, save, credit }, onGesture) {
    const T = this.el.title;
    // 封面引文：竖排，一句一列，自右向左逐列展开；caption（时间地点）是引文右侧最先读到的一列小字
    const cols = Array.isArray(hook) ? hook : ((hook || '').match(/[^。！？]+[。！？]?/g) || []);
    T.className = '';
    T.innerHTML = `<div class="veil"></div>
      ${logo ? `<img class="logo" src="${esc(logo)}" alt="云绮传">` : '<div class="logo text">云绮传</div>'}
      <span class="seal-mark">绮</span>
      <div class="hook">${caption ? `<p class="cap" aria-label="${esc(caption)}">${sepHTML(caption)}</p>` : ''}${cols.map((l, i) => `<p style="transition-delay:${(0.5 + (caption ? 0.4 : 0) + i * 0.55).toFixed(2)}s">${esc(l)}</p>`).join('')}</div>
      <div class="enter"><i class="ink"></i>${save ? `<div class="cont">${esc(save)}</div>` : ''}<div class="go">${save ? '点按继续' : '点按进入'}</div></div>
      ${save ? '<button class="restart" data-a="new">从头开始</button>' : ''}
      ${credit ? `<div class="credit">${esc(credit)}</div>` : ''}`;
    const img = $('img.logo', T);
    if (img) img.onerror = () => { const d = el('div', 'logo text', '云绮传'); img.replaceWith(d); };
    void T.offsetWidth;
    requestAnimationFrame(() => T.classList.add('on'));
    return new Promise(resolve => {
      const go = (kind, e) => {
        if (e) { e.stopPropagation(); e.preventDefault(); }
        T.onclick = null; window.removeEventListener('keydown', key);
        try { onGesture && onGesture(); } catch (err) { console.warn(err); }
        T.classList.add('leave');
        setTimeout(() => { T.classList.remove('on', 'leave'); T.innerHTML = ''; }, 1200);
        resolve(kind);
      };
      T.onclick = e => go(e.target.closest('[data-a="new"]') ? 'new' : 'continue', e);
      const key = e => { if (e.key === 'Enter' || e.key === ' ') go('continue', e); };
      window.addEventListener('keydown', key);
    });
  }

  /**
   * 「入戏中」加载提示：等待超过 LOAD_HINT_MS 才出现（短的等待不闪）；进度回调反复调用时不重新计时。
   * loading(false) 立即收起。p 为 0..1 的进度（不给就不动进度条）。
   * 提示出现的那一刻先收掉还留在屏上的上一句字幕和说话人标签：提示和字幕在同一块位置，不收会叠在一起
   *（一节的最后一句字幕会留到下一节开演；节与节之间、镜头开播前等素材时就会碰上）。
   */
  loading(on, p) {
    const L = this.el.loading;
    if (on) {
      if (!this.loadTimer && !L.classList.contains('on')) this.loadTimer = setTimeout(() => { this.loadTimer = 0; this.clearSubs(); L.classList.add('on'); }, LOAD_HINT_MS);
    } else {
      clearTimeout(this.loadTimer); this.loadTimer = 0;
      L.classList.remove('on');
    }
    if (p != null) this.el.loadBar.style.width = Math.round(p * 100) + '%';
  }
}
