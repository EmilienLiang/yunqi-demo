// 界面层（DOM）：字幕、动作提示、选择卡、信物提示、微光点、菜单印记与面板、换场题卡、结局卡、标题页、加载。
// 视觉：金色细线 + 朱砂印章；除字幕、动作提示、选项外不常驻控件。
import { $, el, esc, cnNum, sleep } from '../util.js?v=202611292353-1d3d88';
import { paperTexture, inkTexture } from './textures.js?v=202611292353-1d3d88';

const HINT = { tap: '轻点', hold: '按住', swipe_up: '上滑', swipe_down: '下滑', swipe_left: '左滑', swipe_right: '右滑' };

export class UI {
  constructor(stageEl, ctx) {
    this.stageEl = stageEl;
    this.ctx = ctx;               // { story, state, audio, emit }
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
      <div id="prompt"><div class="glyph"></div><div class="verb"></div><div class="hint"></div></div>
      <div id="choices"></div>
      <div id="token-toast"><span class="k">信</span><i class="line"></i><span class="f"></span></div>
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
      if (offscreen) tag.querySelector('.off').textContent = typeof offscreen === 'string' ? `（${offscreen}）` : '（画外）';
      tag.classList.add('on');
    } else if (kind === 'self') {
      tag.innerHTML = `<span class="name">我</span>`;
      tag.classList.add('self', 'on');
    } else {
      tag.classList.remove('on');
    }
    this.el.shade.classList.add('on');
    this.nextHint(false);
  }
  sub(text) {
    const t = this.el.text;
    for (const old of t.querySelectorAll('.seg:not(.out)')) {
      old.classList.add('out');
      setTimeout(() => old.remove(), 180);
    }
    const seg = el('span', 'seg');
    seg.textContent = text;
    t.appendChild(seg);
  }
  clearSubs() {
    for (const old of this.el.text.querySelectorAll('.seg:not(.out)')) { old.classList.add('out'); setTimeout(() => old.remove(), 260); }
    this.el.tag.classList.remove('on');
    this.nextHint(false);
  }
  shade(on) { this.el.shade.classList.toggle('on', on); }
  nextHint(on) { this.el.next.classList.toggle('on', on); }
  echo(flag) {
    if (flag) { this.el.echoF.textContent = flag; this.el.echo.classList.add('on'); }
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
    this.el.verb.textContent = label || '继续';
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
    this.el.toastF.textContent = flag;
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
    for (const g of this.glintItems) {
      const [x, y] = project(g.at[0], g.at[1]);
      g.b.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      // 标签别出画：靠边时改为向内对齐
      const w = this.stageEl.clientWidth || 390;
      const side = x < w * 0.22 ? 'l' : x > w * 0.78 ? 'r' : 'c';
      if (g.side !== side) { g.side = side; g.b.dataset.side = side; }
    }
  }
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
        <button data-a="chap"><span>章节</span><span class="st">›</span></button>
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
      const sub = `本局 ${now.size} 件　·　历来 ${seen.size} / ${story.meta.tokenTotal || total}`;
      head += `<small>${sub}</small>`;
      body = '<div class="tokens">' + story.flags.map(f => {
        if (now.has(f)) return `<div class="tk now"><span>${esc(f)}</span></div>`;
        if (seen.has(f)) return `<div class="tk past"><span>${esc(f)}</span></div>`;
        return `<div class="tk none"><span>未得</span></div>`;
      }).join('') + '</div><p class="tokens-note">每一次选择都会留下一件信物，它会在后面的戏里回来。换一种选法，匣子里会多出别的东西。</p>';
      this.emit('tokenbox');
    } else if (kind === 'chap') {
      head = '章节';
      const reached = new Set(state.meta.scenesReached);
      const curScene = state.run && story.beat(state.run.beat) ? story.beat(state.run.beat).scene : null;
      let lastAct = -1;
      body = '<div class="chap">';
      for (const sc of story.scenes) {
        if (sc.act !== lastAct) { lastAct = sc.act; body += `<h3>${esc(story.actTitle(sc.act))}</h3>`; }
        const ok = reached.has(sc.n);
        body += `<button data-n="${sc.n}" class="${ok ? '' : 'lock'} ${sc.n === curScene ? 'cur' : ''}"><span class="n">第${cnNum(sc.n)}场</span><span class="t">${ok ? esc(sc.title) : '未至'}</span><span class="p">${ok ? esc(sc.place || '') : ''}</span></button>`;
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
          audio.setVolume(inp.dataset.k, v);
          state.meta.settings[inp.dataset.k] = v;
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
      this.confirm(`从《${sc.title}》重新进入？\n会恢复你第一次走到这里时做过的选择。`, () => { this.closeSheet(); this.emit('chapter', n); });
    }
  }
  confirm(text, cb) {
    $('p', this.el.confirm).textContent = text;
    this.confirmCb = cb;
    this.el.confirm.classList.add('on');
  }
  closeConfirm() { this.el.confirm.classList.remove('on'); }

  // ================================================================ 换场题卡
  async card({ act, title, place, n }, hold = 1.6, wait = s => sleep(s * 1000)) {
    const c = this.el.card;
    $('.act', c).textContent = act || '';
    $('.title', c).textContent = title || '';
    $('.place', c).textContent = place || '';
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
      <div class="top"><span class="kicker">${esc(kicker || '寿宴前夜')}</span><h1>${esc(title)}</h1><span class="stamp">终</span></div>
      <div class="text"></div>
      <div class="foot">
        <div class="lbl">本局信物<b>${(tokens || []).length} 件${(tokens || []).length > 6 ? ' · 左右滑动' : ''}</b></div>
        <div class="mine">${(tokens || []).map(t => `<span>${esc(t)}</span>`).join('') || '<span>无</span>'}</div>
        <div class="stat">已见结局 ${seen.length} / ${total}　${Array.from({ length: total }, (_, i) => `<i class="${seen.includes(i) ? 'got' : ''}"></i>`).join('')}</div>
        <div class="btns"><button class="btn-seal" data-a="again">再入一局</button><button class="btn-line" data-a="tokens">信物匣</button></div>
      </div>`;
    void E.offsetWidth;
    E.classList.add('on');
    E.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.a === 'again') this.emit('again');
      if (b.dataset.a === 'tokens') this.openSheet('tokens');
    };
    return {
      line: text => { const p = el('p'); p.textContent = text; $('.text', E).appendChild(p); },
      foot: () => E.classList.add('foot-on'),
    };
  }
  hideEnd() { this.el.end.classList.remove('on', 'foot-on'); setTimeout(() => { if (!this.el.end.classList.contains('on')) this.el.end.innerHTML = ''; }, 800); }

  // ================================================================ 标题页
  /** onGesture 在点按事件的同步调用栈里执行（解锁音频/视频必须如此） */
  title({ logo, hook, save, credit }, onGesture) {
    const T = this.el.title;
    const lines = (hook || '').match(/[^。]+。?/g) || [];
    T.className = '';
    T.innerHTML = `<div class="veil"></div>
      ${logo ? `<img class="logo" src="${esc(logo)}" alt="云绮传">` : '<div class="logo text">云绮传</div>'}
      <span class="seal-mark">绮</span>
      <div class="hook">${lines.map(l => `<p>${esc(l)}</p>`).join('')}</div>
      <div class="enter">${save ? `<div class="cont">${esc(save)}</div>` : ''}<div class="go">点按进入</div></div>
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

  loading(on, p) {
    clearTimeout(this.loadTimer);
    if (on) this.loadTimer = setTimeout(() => this.el.loading.classList.add('on'), 350);
    else this.el.loading.classList.remove('on');
    if (p != null) this.el.loadBar.style.width = Math.round(p * 100) + '%';
  }
}
