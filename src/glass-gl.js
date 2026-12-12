// 液态玻璃 · WebGL 版（iOS / Safari 用）
//
// ── 为什么有这个 ──
//
// 12-12 小满：「折射在 PWA 实现不了，看看怎么实现我的液态玻璃之梦」。
// iOS 上所有浏览器都是 WebKit，不跑 backdrop-filter: url(#滤镜)（bug 245510），
// liquid-glass.js 那套 SVG 折射在手机上整条没生效；glass-lens.js 的 canvas 版
// 只会画纯色底、文字和 <img>，不画 CSS 背景图 —— 而壁纸 .vp-wallpaper 恰好是
// CSS 背景图，所以它弯的是一张白纸。
//
// ── 怎么做 ──
//
// 玻璃背后最显眼的东西就是壁纸，而壁纸是 position: fixed、按屏幕 cover 的一张图：
// 玻璃在屏幕上哪儿，就知道该取图的哪一块。所以不去截网页，直接把这张图当
// WebGL 纹理，在每块玻璃自己的位置上重采样、弯它。光学公式照抄 liquid-glass.js
// 的 makeMap()（中心 0.18、越靠边越强、一道低频波纹），另外加两样 SVG 那条路
// 没有的：边上 RGB 三色分开偏一点（色散）、边上一圈多糊一点。
//
// ── 和原来那层怎么叠 ──
//
// canvas 插在 .vp-lg-warp 后面、内容下面。canvas 只在「边带」不透明，中间透明：
//   中间：还是 warp 那层 backdrop-filter（糊 + 底色），滑过去的字照样看得见；
//   边上：被弯过、带色散的壁纸，加一圈左上亮右下弱的边光。
// 限制：从玻璃底下滑过去的字和卡片不会被弯（PWA 拿不到网页自己的画面），
// 弯的只有壁纸。没铺壁纸就整套不启用，回到原来的磨砂。
//
// 包装层的定位写在行内：liquid-glass.js 里那条
// .vp-lg > *:not(.vp-lg-warp):not(.vp-tab-pill) { position: relative; z-index: 1 }
// 优先级比 .vp-lg > .vp-lg-glc 高，只写在 CSS 里会被它盖成 relative、挤进文档流。
//
// ── 开关 ──
//
// ?gl=0 关掉（对比用）；?gl=1 在电脑 Chrome 上也强制走这条（调试用）。
// 启用后 <html data-lg-engine="webgl">，自定义页那一行会显示出来。
// 参数全读 glass-look.js 那套 --vp-lg-* 变量，滑杆照常能调。
//
// 注意：下面这段脚本会原样拼进页面，里面不能出现反引号、美元加花括号和反斜杠。

export const GL_CSS = `
  .vp-lg > .vp-lg-glc canvas { display: block; width: 100%; height: 100%; max-width: none; }
  /* 边上那圈糊由 canvas 管了，Safari 那层「只糊边」的兜底让开，省一次合成 */
  html.vp-lg-gl .vp-lg > .vp-lg-edge { display: none; }
`;

export const GL_SCRIPT = `(function () {
  var root = document.documentElement;
  var q = location.search || '';
  if (q.indexOf('gl=0') >= 0) return;
  var force = q.indexOf('gl=1') >= 0;

  var webkit = /Apple/.test(navigator.vendor || '');
  var probe = document.createElement('div');
  probe.style.backdropFilter = 'url(#vp-gl-probe)';
  var hasUrl = String(probe.style.backdropFilter || '').indexOf('url(') >= 0;
  // Chromium 有真折射（SVG 那条路，连字都能弯），不用这套
  if (hasUrl && !webkit && !force) return;

  function wallUrl() {
    var v = getComputedStyle(root).getPropertyValue('--vp-lg-bg') || '';
    var i = v.indexOf('url(');
    if (i < 0) return '';
    var s = v.slice(i + 4);
    var j = s.lastIndexOf(')');
    if (j < 0) return '';
    s = s.slice(0, j).trim();
    var c = s.charAt(0);
    if (c === '"' || c === "'") s = s.slice(1, -1);
    return s;
  }

  var glc = document.createElement('canvas');
  glc.width = 64; glc.height = 64;
  var gl = null;
  try {
    gl = glc.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false,
      preserveDrawingBuffer: true, depth: false, stencil: false });
  } catch (e) {}
  if (!gl) return;

  // 有壁纸才接管底栅那块玻璃（glass-lens.js 的 canvas 版会和这层打架）。
  // 那段脚本 150ms 后才扫，这里先给元素挂一个空的 vpLens，它看见就跳过。
  function muteLens() {
    if (!wallUrl()) return;
    var ls = document.querySelectorAll('[data-glass-lens]');
    for (var i = 0; i < ls.length; i++) {
      if (!ls[i].vpLens) ls[i].vpLens = { off: true };
      ls[i].classList.remove('vp-lg-canvas');
    }
  }
  muteLens();

  var VS = 'attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }';
  var FS = [
    'precision highp float;',
    'uniform sampler2D uTex;',
    'uniform vec2 uSize; uniform vec2 uOrigin; uniform vec2 uImgOff; uniform vec2 uImgSize;',
    'uniform float uDpr; uniform float uRadius; uniform float uEdge; uniform float uRefract;',
    'uniform float uWobble; uniform float uDim; uniform float uShine;',
    'uniform vec4 uTint;',
    'float sdf(vec2 p, vec2 hs, float r) {',
    '  vec2 q = abs(p) - (hs - vec2(r));',
    '  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;',
    '}',
    'vec3 tap(vec2 scr) {',
    '  vec2 uv = (scr - uImgOff) / uImgSize;',
    '  uv = clamp(uv, vec2(0.001), vec2(0.999));',
    '  return texture2D(uTex, uv).rgb;',
    '}',
    'vec3 soft(vec2 scr, float rb) {',
    '  vec3 c = tap(scr) * 0.4;',
    '  c += tap(scr + vec2(rb, 0.0)) * 0.15;',
    '  c += tap(scr - vec2(rb, 0.0)) * 0.15;',
    '  c += tap(scr + vec2(0.0, rb)) * 0.15;',
    '  c += tap(scr - vec2(0.0, rb)) * 0.15;',
    '  return c;',
    '}',
    'void main() {',
    '  vec2 local = vec2(gl_FragCoord.x, uSize.y * uDpr - gl_FragCoord.y) / uDpr;',
    '  vec2 hs = uSize * 0.5;',
    '  vec2 p = local - hs;',
    '  float d = sdf(p, hs, uRadius);',
    '  float e = max(5.0, min(uEdge, min(hs.x, hs.y)));',
    '  float t = clamp(1.0 + d / e, 0.0, 1.0);',
    '  float band = t * t * (3.0 - 2.0 * t);',
    '  float inner = 0.18 + 0.82 * band;',
    '  vec2 u = p / hs;',
    '  vec2 g = u * inner;',
    '  float wv = clamp(uWobble, 0.0, 1.0) * 0.30;',
    '  g += vec2(sin(u.y * 3.1 + 0.7), cos(u.x * 2.7 - 0.4)) * wv * (0.4 + 0.6 * band);',
    '  g = clamp(g, -1.0, 1.0);',
    '  vec2 off = -g * uRefract * 0.5;',
    '  vec2 scr = uOrigin + local;',
    '  float rb = 0.8 + 2.2 * band;',
    '  float k = 0.14 * band;',
    '  vec3 col;',
    '  col.r = soft(scr + off * (1.0 + k), rb).r;',
    '  col.g = soft(scr + off, rb).g;',
    '  col.b = soft(scr + off * (1.0 - k), rb).b;',
    '  col = mix(col, vec3(0.988), uDim);',
    '  col = mix(col, uTint.rgb, uTint.a);',
    '  vec2 n = normalize(u + vec2(0.0001));',
    '  float lit = clamp(dot(n, vec2(-0.755, -0.656)), 0.0, 1.0);',
    '  float lit2 = clamp(dot(n, vec2(0.755, 0.656)), 0.0, 1.0);',
    '  float rim = clamp(1.0 - abs(d + 0.8) / 1.6, 0.0, 1.0);',
    '  float glow = clamp(1.0 + d / 7.0, 0.0, 1.0);',
    '  col += vec3(1.0) * uShine * (rim * (0.35 + 0.65 * lit + 0.3 * lit2) + glow * glow * 0.22 * lit);',
    '  col = min(col, vec3(1.0));',
    '  float inside = clamp(0.5 - d, 0.0, 1.0);',
    '  float a = pow(band, 0.75) * inside;',
    '  gl_FragColor = vec4(col * a, a);',
    '}'
  ].join(' ');

  function shader(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      root.setAttribute('data-lg-gl-err', String(gl.getShaderInfoLog(s) || 'compile'));
      return null;
    }
    return s;
  }
  var vs = shader(gl.VERTEX_SHADER, VS), fs = shader(gl.FRAGMENT_SHADER, FS);
  if (!vs || !fs) return;
  var prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    root.setAttribute('data-lg-gl-err', String(gl.getProgramInfoLog(prog) || 'link'));
    return;
  }
  gl.useProgram(prog);
  var buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  var aLoc = gl.getAttribLocation(prog, 'a');
  gl.enableVertexAttribArray(aLoc);
  gl.vertexAttribPointer(aLoc, 2, gl.FLOAT, false, 0, 0);
  var U = {};
  ['uTex', 'uSize', 'uOrigin', 'uImgOff', 'uImgSize', 'uDpr', 'uRadius', 'uEdge', 'uRefract',
    'uWobble', 'uDim', 'uShine', 'uTint'].forEach(function (n) { U[n] = gl.getUniformLocation(prog, n); });

  var tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // 壁纸不是 2 的幂：WebGL1 只能 CLAMP + 不用 mipmap
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.uniform1i(U.uTex, 0);

  var DPR = Math.min(2, window.devicePixelRatio || 1);
  var img = null, texUrl = '', ready = false, lost = false;
  var made = [];
  var P = { refract: 44, edge: 18, wobble: 0.22, shine: 0.7, dim: 0.45 };

  function num(cs, name, dflt) {
    var v = parseFloat(String(cs.getPropertyValue(name) || '').trim());
    return isFinite(v) ? v : dflt;
  }

  function refreshParams() {
    var cs = getComputedStyle(root);
    P.refract = Math.max(0, Math.min(60, num(cs, '--vp-lg-refract', 44)));
    P.edge = num(cs, '--vp-lg-edge', 18);
    P.wobble = num(cs, '--vp-lg-wobble', 0.22);
    P.shine = num(cs, '--vp-lg-shine', 0.7);
    P.dim = num(cs, '--vp-lg-bgdim', 0.45);
    for (var i = 0; i < made.length; i++) readOwn(made[i]);
  }

  // 每块玻璃自己的：圆角、底色（夜里 warp 的底色会换成冷灰，所以从 warp 上读）
  function readOwn(rec) {
    var cs = getComputedStyle(rec.el);
    rec.radius = parseFloat(cs.borderTopLeftRadius) || 0;
    var ws = getComputedStyle(rec.warp);
    var rgb = String(ws.getPropertyValue('--vp-lg-tint-rgb') || '248, 247, 245').split(',');
    rec.tint = [
      (parseFloat(rgb[0]) || 248) / 255,
      (parseFloat(rgb[1]) || 247) / 255,
      (parseFloat(rgb[2]) || 245) / 255,
      Math.max(0, Math.min(1, num(ws, '--vp-lg-tint', 0.3)))
    ];
    rec.key = '';
  }

  function show(on) {
    root.classList.toggle('vp-lg-gl', on);
    if (on) root.setAttribute('data-lg-engine', 'webgl');
    else if (root.getAttribute('data-lg-engine') === 'webgl') root.setAttribute('data-lg-engine', webkit ? 'webkit' : 'plain');
    for (var i = 0; i < made.length; i++) made[i].wrap.style.display = on ? '' : 'none';
  }

  function loadTex() {
    var url = wallUrl();
    if (url === texUrl) return;
    texUrl = url;
    ready = false;
    show(false);
    if (!url) return;
    muteLens();
    var im = new Image();
    im.onload = function () {
      if (texUrl !== url || lost) return;
      try {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
      } catch (e) {
        root.setAttribute('data-lg-gl-err', 'texture: ' + String((e && e.message) || e));
        return;
      }
      img = im;
      ready = true;
      refreshParams();
      show(true);
      kick();
    };
    im.src = url;
  }

  function attach(el) {
    if (el.__vpGL) return;
    // 气泡太多、纪念日卡底下压着照片（liquid-glass.js 里那两条理由），先不接
    if (el.classList.contains('bub') || el.classList.contains('anniv')) return;
    var warp = null;
    for (var c = el.firstElementChild; c; c = c.nextElementSibling) {
      if (c.classList.contains('vp-lg-warp')) { warp = c; break; }
    }
    if (!warp) return;
    if (made.length >= 40) return;
    var wrap = document.createElement('span');
    wrap.className = 'vp-lg-glc';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.style.cssText = 'position:absolute;inset:0;z-index:0;pointer-events:none;'
      + 'border-radius:inherit;overflow:hidden;';
    if (!ready) wrap.style.display = 'none';
    var cv = document.createElement('canvas');
    cv.width = 1; cv.height = 1;
    wrap.appendChild(cv);
    el.insertBefore(wrap, warp.nextSibling);
    var rec = { el: el, warp: warp, wrap: wrap, cv: cv, ctx: cv.getContext('2d'), key: '' };
    readOwn(rec);
    el.__vpGL = rec;
    made.push(rec);
  }

  function scan() {
    var els = document.querySelectorAll('.vp-lg');
    for (var i = 0; i < els.length; i++) attach(els[i]);
    loadTex();
    kick();
  }

  var wall = null;
  function render(rec, r, wr, fit) {
    var w = r.width, h = r.height;
    var cw = Math.max(1, Math.round(w * DPR)), ch = Math.max(1, Math.round(h * DPR));
    if (rec.cv.width !== cw || rec.cv.height !== ch) { rec.cv.width = cw; rec.cv.height = ch; }
    if (glc.width < cw || glc.height < ch) {
      glc.width = Math.max(glc.width, cw);
      glc.height = Math.max(glc.height, ch);
    }
    gl.viewport(0, 0, cw, ch);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    var radius = Math.min(rec.radius, Math.min(w, h) / 2);
    gl.uniform2f(U.uSize, w, h);
    gl.uniform2f(U.uOrigin, r.left - wr.left, r.top - wr.top);
    gl.uniform2f(U.uImgOff, fit.x, fit.y);
    gl.uniform2f(U.uImgSize, fit.w, fit.h);
    gl.uniform1f(U.uDpr, cw / w);
    gl.uniform1f(U.uRadius, radius);
    // 边带夹一下：小元素不能整块都是「边」（和 liquid-glass.js 同一条）
    gl.uniform1f(U.uEdge, Math.min(P.edge, Math.min(w, h) * 0.3));
    gl.uniform1f(U.uRefract, P.refract);
    gl.uniform1f(U.uWobble, P.wobble);
    gl.uniform1f(U.uDim, P.dim);
    gl.uniform1f(U.uShine, P.shine);
    gl.uniform4f(U.uTint, rec.tint[0], rec.tint[1], rec.tint[2], rec.tint[3]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    rec.ctx.clearRect(0, 0, cw, ch);
    // 画在缓冲区左下角；canvas 图像坐标是从上往下数的
    rec.ctx.drawImage(glc, 0, glc.height - ch, cw, ch, 0, 0, cw, ch);
  }

  var raf = 0, idle = 0;
  function frame() {
    raf = 0;
    if (!ready || lost || document.hidden || !img) return;
    if (!wall || !wall.isConnected) wall = document.querySelector('.vp-wallpaper');
    if (!wall) return;
    var wr = wall.getBoundingClientRect();
    if (!wr.width || !wr.height) return;
    var iw = img.naturalWidth, ih = img.naturalHeight;
    var s = Math.max(wr.width / iw, wr.height / ih);
    var fit = { w: iw * s, h: ih * s, x: 0, y: 0 };
    fit.x = (wr.width - fit.w) / 2;
    fit.y = (wr.height - fit.h) / 2;
    var vh = window.innerHeight || wr.height;
    var drew = false;
    for (var i = 0; i < made.length; i++) {
      var rec = made[i];
      if (!rec.el.isConnected) continue;
      var r = rec.el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < -40 || r.top > vh + 40) continue;
      var key = [Math.round(r.left * 2), Math.round(r.top * 2), Math.round(r.width), Math.round(r.height),
        Math.round(wr.width), Math.round(wr.height), Math.round(wr.top)].join(',');
      if (key === rec.key) continue;
      rec.key = key;
      render(rec, r, wr, fit);
      drew = true;
    }
    // 静止两秒就停；手指一动、尺寸一变、DOM 一变再叫醒
    idle = drew ? 0 : idle + 1;
    if (idle < 120) raf = requestAnimationFrame(frame);
  }
  function kick() {
    idle = 0;
    if (!raf && ready) raf = requestAnimationFrame(frame);
  }
  function invalidate() {
    for (var i = 0; i < made.length; i++) made[i].key = '';
    kick();
  }

  window.addEventListener('scroll', kick, { passive: true });
  window.addEventListener('touchmove', kick, { passive: true });
  window.addEventListener('resize', invalidate);
  window.addEventListener('orientationchange', invalidate);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) invalidate(); });
  glc.addEventListener('webglcontextlost', function (e) { e.preventDefault(); lost = true; show(false); });

  // 夜里换脸、换壁纸、glass.json 拉回来新参数：每 1.5 秒对一次账
  setInterval(function () {
    if (document.hidden) return;
    loadTex();
    if (ready) { refreshParams(); invalidate(); }
  }, 1500);

  // 自定义页滑杆一动就调 vpGlass.repaint —— 顺手让这层也重画
  if (window.vpGlass && typeof window.vpGlass.repaint === 'function') {
    var orig = window.vpGlass.repaint;
    window.vpGlass.repaint = function () {
      orig.apply(this, arguments);
      refreshParams();
      invalidate();
    };
  }

  try {
    var mo = new MutationObserver(function () {
      clearTimeout(mo.t);
      mo.t = setTimeout(scan, 120);
    });
    mo.observe(document.body, { childList: true, subtree: true });
  } catch (e) {}

  scan();
  setTimeout(function () { muteLens(); scan(); }, 100);
  setTimeout(scan, 500);
})();`;
