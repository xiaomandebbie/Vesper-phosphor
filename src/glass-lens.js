// 导览底下那层「真变形」的玻璃（canvas 版）。
//
// ── 为什么另起一套 ──
//
// 12-10 深夜小满：「要真的做变形」。
// Chromium 上 `backdrop-filter: url(#滤镜)` 能把底下的像素直接掰弯，那是真的；
// 但 iOS / Safari 的 WebKit 就是不吃这条（bug 245510，几年没修），玻璃再怎么写
// 都只是「磨砂 + 边光」。要在这类浏览器上也真的弯，只剩一条路：
// **自己把玻璃背后的内容画进一张 canvas，再在 canvas 里做位移。**
//
// ── 怎么画 ──
//
// 只画「玻璃底下那一条」，不是整页：遍历 body 里和这条相交的元素，
//   · 先铺 body 的底色；元素有纯色底就填相交矩形；
//   · 文字按折行画：逐字量出矩形，按 top 归到同一行，再整行 fillText；
//   · 图片直接 drawImage 裁一块。
// 一条 420×54 的带子通常只有两三行字，量一遍 2~5ms，跟手。
//
// ── 怎么弯 ──
//
// 把这条带子按 2px 一列（竖切）重画到可见 canvas 上，每列按「透镜位移」挪一点：
// 中间不动、越靠边挪得越多、方向朝里。横竖各来一遍，就是折射。
// 逐列重画看着土，但 canvas 里最稳，不用 WebGL，也不用引第三方库。
//
// ── 什么时候重画 ──
//
// 滚动时每帧一次（下次 rAF），停下再补一帧；尺寸变化、每 600ms 也看一眼
// （内容会变：新消息、动画）。只给带 data-glass-lens 的元素用 —— 现在只有底栅。

export const LENS_CSS = `
  .vp-lg > .vp-lg-lens {
    position: absolute; inset: 0; z-index: 0; pointer-events: none;
    border-radius: inherit; overflow: hidden;
  }
  .vp-lg > .vp-lg-lens canvas { display: block; width: 100%; height: 100%;
    opacity: 0; transition: opacity .14s ease; }
  /* 只在「画好了、静止」的时候打开 vp-lg-canvas：
     这一状态下 canvas 才算数、warp 不再采背景（不然会把它糊掉）。
     滚动中把这个类摘掉，warp 的模糊照常工作 —— 手指划的时候一点都不算 canvas，
     所以不卡。 */
  .vp-lg.vp-lg-canvas > .vp-lg-lens canvas { opacity: 1; }
  .vp-lg.vp-lg-canvas { --vp-lg-tint: .46; }
  .vp-lg.vp-lg-canvas > .vp-lg-warp {
    z-index: 1;
    -webkit-backdrop-filter: none !important;
    backdrop-filter: none !important;
  }
  .vp-lg.vp-lg-canvas > *:not(.vp-lg-warp):not(.vp-lg-lens):not(.vp-tab-pill) { z-index: 2; }
`;

export const LENS_SCRIPT = `(function () {
  var SEL = '[data-glass-lens]';
  if (!window.requestAnimationFrame) return;

  // 只在没有真折射的浏览器上跑（Chromium 那条 SVG 路更便宜也更准）
  var webkit = /Apple/.test(navigator.vendor || '');
  var probe = document.createElement('div');
  probe.style.backdropFilter = 'url(#vp-lens-probe)';
  var supportsUrl = /url\\(/.test(probe.style.backdropFilter || probe.style.webkitBackdropFilter || '');
  if (supportsUrl && !webkit) return;

  var DPR = Math.min(2, window.devicePixelRatio || 1);
  // 调试用：?ls=0 关掉位移，?ls=8 指定强度（排查「糊成一团」时用）
  var LS = location.search.indexOf('ls=') >= 0 ? Number(location.search.split('ls=')[1]) : null;

  function inside(el, stop) {
    for (var p = el; p; p = p.parentNode) if (p === stop) return true;
    return false;
  }

  function bgOf(cs) {
    var v = cs.backgroundColor || '';
    if (!v || v === 'transparent' || v === 'rgba(0, 0, 0, 0)') return '';
    return v;
  }

  // 一行字画上去。left/top 是这一行第一个字的矩形位置。
  function drawLine(ctx, text, left, top, cs) {
    if (!text) return;
    var size = parseFloat(cs.fontSize) || 14;
    ctx.font = (cs.fontStyle || 'normal') + ' ' + (cs.fontWeight || '400') + ' ' +
      size + 'px ' + (cs.fontFamily || 'sans-serif');
    ctx.fillStyle = cs.color || '#000';
    ctx.textBaseline = 'alphabetic';
    var lh = parseFloat(cs.lineHeight);
    if (!isFinite(lh) || lh <= 0) lh = size * 1.4;
    // 基线往行盒里挪：行高减字号那点空白取一半，再加字号的 0.82
    ctx.fillText(text, left, top + (lh - size) / 2 + size * 0.82);
  }

  // 一个文字节点：逐字量矩形 → 按 top 归行 → 每行整行画
  function drawTextNode(ctx, node, cs, rect, dx, dy) {
    var raw = node.nodeValue;
    if (!raw || !raw.trim()) return;
    var per = document.createRange();
    var lines = [];
    for (var c = 0; c < raw.length; c++) {
      per.setStart(node, c);
      per.setEnd(node, c + 1);
      var cr = per.getBoundingClientRect();
      if (!cr.width && !cr.height) continue;
      var line = null;
      for (var i = 0; i < lines.length; i++) {
        if (Math.abs(lines[i].top - cr.top) < 2) { line = lines[i]; break; }
      }
      if (!line) { line = { top: cr.top, left: cr.left, text: '' }; lines.push(line); }
      if (cr.left < line.left) line.left = cr.left;
      line.text += raw.charAt(c);
    }
    for (var j = 0; j < lines.length; j++) {
      var L = lines[j];
      if (L.top + 24 < rect.top || L.top > rect.bottom) continue;
      drawLine(ctx, L.text, L.left - rect.left + dx, L.top - rect.top + dy, cs);
    }
  }

  // 只画「玻璃底下这一条」。别遍历整页 —— 12-10 深夜第一版就是全页扫一遍，
  // 滚动时每帧几千次 getBoundingClientRect，手机上直接卡死。
  // 现在改成在带子上扎点，用 elementsFromPoint 拿命中栈（它自带祖先链），
  // 只画这些元素：33 次命中测试，一帧 1~3ms。
  function collect(rect, glass) {
    var out = [];
    var seen = [];
    var xs = [];
    var i, j;
    for (i = 0; i <= 10; i++) xs.push(rect.left + (rect.width * i) / 10);
    var ys = [rect.top + 6, rect.top + rect.height / 2, rect.bottom - 6];
    for (j = 0; j < ys.length; j++) {
      for (i = 0; i < xs.length; i++) {
        var stack = document.elementsFromPoint ?
          document.elementsFromPoint(xs[i], ys[j]) :
          [document.elementFromPoint(xs[i], ys[j])];
        for (var k = 0; k < stack.length; k++) {
          var el = stack[k];
          if (!el || el.nodeType !== 1) continue;
          if (el === glass || inside(el, glass)) continue;
          if (seen.indexOf(el) >= 0) continue;
          seen.push(el);
          out.push(el);
        }
      }
    }
    return out;
  }

  function paint(ctx, rect, glass) {
    var bodyBg = getComputedStyle(document.body).backgroundColor;
    ctx.fillStyle = bodyBg && bodyBg !== 'rgba(0, 0, 0, 0)' ? bodyBg : '#fff';
    ctx.fillRect(0, 0, rect.width, rect.height);

    var els = collect(rect, glass);
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var tag = el.nodeName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') continue;
      var er = el.getBoundingClientRect();
      if (!er.width || !er.height) continue;
      if (er.right < rect.left || er.left > rect.right || er.bottom < rect.top || er.top > rect.bottom) continue;
      var cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) === 0) continue;

      var bg = bgOf(cs);
      if (bg) {
        var x = Math.max(er.left, rect.left) - rect.left;
        var y = Math.max(er.top, rect.top) - rect.top;
        var w = Math.min(er.right, rect.right) - Math.max(er.left, rect.left);
        var h = Math.min(er.bottom, rect.bottom) - Math.max(er.top, rect.top);
        if (w > 0 && h > 0) { ctx.fillStyle = bg; ctx.fillRect(x, y, w, h); }
      }
      if (tag === 'IMG' && el.complete && el.naturalWidth) {
        try {
          ctx.drawImage(el, er.left - rect.left, er.top - rect.top, er.width, er.height);
        } catch (e) {}
      }
      for (var n = el.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3) drawTextNode(ctx, n, cs, rect, 0, 0);
      }
    }
  }

  // 透镜位移：中间不动，越靠边越强，方向朝里。
  //
  // 用逐像素搬（getImageData/putImageData），不用 drawImage 拼切片：
  // 1px 切片按小数坐标采样会被插值糊掉，两遍下来字就成一团灰。
  // 一条 420×54 的带子在 2x 屏上是 900×108 ≈ 十万像素，两遍 3~5ms，够。
  // 画布被跨域图弄脏（getImageData 会抛）时退回切片法 —— 会糊一点，但不会崩。
  function warp(src, dst, strength, vertical) {
    var w = src.width, h = src.height;
    var sctx = src.getContext('2d');
    var dctx = dst.getContext('2d');
    var data, out;
    try {
      data = sctx.getImageData(0, 0, w, h).data;
      out = dctx.createImageData(w, h);
    } catch (e) {
      sliceWarp(src, dst, strength, vertical);
      return;
    }
    var o = out.data;
    var half = (vertical ? h : w) / 2;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var dx = 0, dy = 0;
        if (vertical) {
          var dv = (y + 0.5 - half) / half;
          var kv = Math.min(1, Math.abs(dv) * 1.2);
          dy = -dv * strength * kv * kv;
        } else {
          var dh = (x + 0.5 - half) / half;
          var kh = Math.min(1, Math.abs(dh) * 1.2);
          dx = -dh * strength * kh * kh;
        }
        var sx = Math.round(x + dx), sy = Math.round(y + dy);
        if (sx < 0) sx = 0; else if (sx >= w) sx = w - 1;
        if (sy < 0) sy = 0; else if (sy >= h) sy = h - 1;
        var si = (sy * w + sx) * 4, di = (y * w + x) * 4;
        o[di] = data[si]; o[di + 1] = data[si + 1]; o[di + 2] = data[si + 2]; o[di + 3] = data[si + 3];
      }
    }
    dctx.putImageData(out, 0, 0);
  }

  function sliceWarp(src, dst, strength, vertical) {
    var w = dst.width, h = dst.height;
    var ctx = dst.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    var STEP = 2;
    var span = vertical ? h : w;
    var half = span / 2;
    for (var pos = 0; pos < span; pos += STEP) {
      var d = (pos + STEP / 2 - half) / half;
      var k = Math.min(1, Math.abs(d) * 1.2);
      var s = pos - d * strength * k * k;
      if (vertical) ctx.drawImage(src, 0, s, w, STEP, 0, pos, w, STEP);
      else ctx.drawImage(src, s, 0, STEP, h, pos, 0, STEP, h);
    }
  }

  function attach(el) {
    if (el.vpLens) return;
    var lens = document.createElement('span');
    lens.className = 'vp-lg-lens';
    lens.setAttribute('aria-hidden', 'true');
    var visible = document.createElement('canvas');
    lens.appendChild(visible);
    el.insertBefore(lens, el.firstChild);
    el.classList.add('vp-lg-canvas');

    var st = { lens: lens, canvas: visible, off: document.createElement('canvas'),
      tmp: document.createElement('canvas'), frame: 0, last: '' };
    el.vpLens = st;
    // 调试用：把内部状态挂出来（线上没人看，异常时也能在控制台戳）
    try { (window.__vpLenses = window.__vpLenses || []).push(st); } catch (e) {}

    function draw() {
      st.frame = 0;
      var rect = el.getBoundingClientRect();
      var w = Math.round(rect.width), h = Math.round(rect.height);
      if (!w || !h || rect.bottom < 0) return;
      var key = w + 'x' + h + '@' + Math.round(rect.top);
      if (key === st.last) return;
      st.last = key;

      var cw = Math.round(w * DPR), ch = Math.round(h * DPR);
      if (visible.width !== cw || visible.height !== ch) {
        visible.width = cw; visible.height = ch;
        st.off.width = cw; st.off.height = ch;
        st.tmp.width = cw; st.tmp.height = ch;
      }

      var octx = st.off.getContext('2d');
      octx.setTransform(DPR, 0, 0, DPR, 0, 0);
      octx.clearRect(0, 0, w, h);
      try { paint(octx, rect, el); }
      catch (e) {
        st.err = String((e && e.message) || e);
        octx.fillStyle = '#fff';
        octx.fillRect(0, 0, w, h);
      }

      // 横切（左右两边缘往里收）→ 竖切（上下两边缘），叠起来就是透镜。
      // 数值是 CSS px：横 6、竖 3 —— 再大就把字扯开了（试过 9/5，明显过头）。
      warp(st.off, st.tmp, LS !== null ? LS * DPR : 6 * DPR, false);
      warp(st.tmp, visible, LS !== null ? LS * 0.5 * DPR : 3 * DPR, true);
      // 画完了才切到 canvas 那一态（warp 让开、canvas 显出来）
      el.classList.add('vp-lg-canvas');
    }

    function schedule() {
      if (st.frame) return;
      st.frame = requestAnimationFrame(draw);
    }
    st.schedule = schedule;

    // ── 滚动的时候不算 canvas ──
    // 第一版是每帧重画一条带子：手机上直接卡死，连导览自己的字都看不清。
    // 现在手指一动就把 canvas 收起来，退回「网页自己那层毛玻璃」（warp 的
    // backdrop-filter，浏览器合成器干的活，不要钱）；停下来 90ms 之后再算一次，
    // 算完切回 canvas —— 静止的时候看得到真变形，划的时候一点不卡。
    var idle = 0;
    function onScroll() {
      el.classList.remove('vp-lg-canvas');
      clearTimeout(idle);
      idle = setTimeout(function () { st.last = ''; schedule(); }, 90);
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', function () {
      el.classList.remove('vp-lg-canvas');
      st.last = '';
      schedule();
    });
    // 内容会变（新消息、动画），静止时每 800ms 兜一次
    setInterval(function () { if (!st.frame) { st.last = ''; schedule(); } }, 800);

    schedule();
  }

  function scan() {
    var els = document.querySelectorAll(SEL);
    for (var i = 0; i < els.length; i++) attach(els[i]);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(scan, 150); });
  else setTimeout(scan, 150);
})();`;
