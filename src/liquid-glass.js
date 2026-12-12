// 液态玻璃（Liquid Glass）——方框类的东西用的那一层真玻璃。
//
// ── 哪来的 ──
//
// 12-10 小满：「你在 github 找 star 最多的项目，用用他的液态玻璃效果吧」。
// 第一版照 rdev/liquid-glass-react（MIT）那套做：canvas 按圆角矩形的距离场算一张
// 位移图 → 塞进 <feImage> → 用 <feDisplacementMap> 去扭 backdrop → 只有边缘会扭。
//
// ── 第二版（12-10 晚）按 whereyanlands 的方案改 ──
//
// 参考《液态玻璃 · 技术方案 v3》：
//   1. 折射不是只扭边缘，中心到边缘连续变化（整块玻璃是一枚透镜）；
//   2. 内部还要有一道低频波动，不然中间死平，像塑料；
//   3. 高光只给左上强、右下弱，不做整圈死白描边；
//   4. 底色（tint）要低、模糊（blur）要低 —— 让后面的东西自己说话。
// 那份方案原文是 WebGL：从一张全屏背景纹理里按元素位置重采样。这里没有
// WebGL 那一层（页面是白底、引 canvas 还要把 DOM 画进去，代价远大于收益），
// 用的是同一套光学逻辑的 CSS 版：feDisplacementMap 拿真实的 backdrop 当纹理，
// 圆角距离场当遮罩，波动和高光都在图里算。效果对得上，字照样能选、能复制。
//
// ── 怎么调 ──
//
// 参数全走 CSS 变量（见下面 :root 的默认值），由 glass-look.js 写在 <html> 上，
// 自定义页（/moments/profile）里那几张滑杆改的就是它们，改完不用重启。
//
// ── 挂在谁身上 ──
//
// SEL 那一行。现在有：底栅、返回键、三条杠、加号、聊天室的窗名、对话气泡、
// 纪念日卡、没设日子时那行「设个纪念日」。以后要挂新的往 SEL 里加就行。
//
// ── 气泡不能自己写死颜色 ──
//
// 气泡的底色是用户在「自定义 → 聊天气泡」里选的。玻璃要透明，所以把那个颜色
// 读出来当 tint 用，透明度由「气泡浓度」决定；深色气泡自动浓一点（字才认得出），
// 浅色自动淡一点。所以换气泡颜色，玻璃跟着换，不用两处各改一遍。
//
// ── 性能 ──
//
// 位移图按「尺寸分桶」缓存：同一页几十个气泡大多落在十几个桶里，只画十几张图。
// 尺寸没变就不重画（滚动不重算）。新增的节点用 MutationObserver 补，攒 90ms 一批。
// 不支持 backdrop-filter 的老浏览器、以及 WebKit（Safari / iOS 全部浏览器），
// 那条 url(#…) 挂上去等于没挂 —— 改走 CSS 里那套「磨砂 + 强边光」，不出折射。

export const GLASS_CSS = `
  /* ── 参数：glass-look.js 会用行内 style 盖掉这些默认值 ──
     on 0/1；refract/blur/edge 是像素；tint/bub/shine/wobble 是 0~1 */
  :root {
    --vp-lg-on: 1;
    --vp-lg-refract: 44;
    --vp-lg-edge: 18;
    --vp-lg-blur: 4;
    --vp-lg-tint: .30;
    --vp-lg-tint-rgb: 248, 247, 245;
    --vp-lg-shine: .70;
    --vp-lg-wobble: .22;
    --vp-lg-bub: .50;
    --vp-lg-bgdim: .45;
  }

  /* ── 壁纸 ──
     12-10 小满：「是这张图当手机壁纸那种，怎么每个界面这个图片还不一样大」。
     根子是 iOS 不认 background-attachment: fixed：图会跟着页面滚、而且按整页高度
     重新裁一次 cover —— 每一页看着都不一样大。所以改成一张 position: fixed 的
     图片层：大小只跟屏幕有关，滚的时候不动，玻璃在上面滑。
     body 自己的渐变在铺了壁纸时要让开，不然会盖住这一层。 */
  .vp-wallpaper {
    position: fixed; inset: 0; z-index: -1; pointer-events: none;
    background-image: var(--vp-lg-bg, none);
    background-size: cover;
    background-position: center center;
    background-repeat: no-repeat;
  }
  /* 壁纸上盖一层淡色 —— 12-10 小满：「有的字体在背景图看不清」。
     字压在照片上，深色字压深色背景就没了；这一层把整张图压淡，
     文字对比度就回来了，图还在（不是换成白底）。
     浓淡在自定义页第 8 根滑杆「壁纸淡化」里调，0 = 不压。 */
  .vp-wallpaper::after {
    content: ''; position: absolute; inset: 0;
    background: rgba(252, 252, 252, var(--vp-lg-bgdim, .45));
  }
  html.vp-has-bg body { background-image: none !important; background-color: transparent !important; }

  /* 玻璃那一层：绝对定位铺满，只负责「滤镜 + 一点色调 + 高光 + 边光」 */
  /* 注意这里**不写 position**：底栅和返回键本来就是 position: fixed，
     如果这条规则把 relative 盖上去，它们会掉进文档流、跟着页面滚走
     （12-10 小满：「向上滑动页面导览会乱跑」）。只有本来就是 static 的元素
     才由脚本 inline 补一个 relative —— 见 build() 里那两行。 */
  /* 玻璃自己就是底色：元素身上原来那条底必须让出来。
     底栅夜里会换成 rgba(52,52,52,.92)（tabs.js 里那两条），不让出来，
     warp 采到的 backdrop 就是「它自己那块深底」，整条糊成深灰塑料 —— 冬天
     六点多打开就是这副样子。!important 是为了压住那几条带 [data-face] 的规则。 */
  .vp-lg { background-color: transparent !important; }
  /* 边框也是同理：底栅夜里那条 #434343 的描边会沿着玻璃围一圈深线，
     看着像一块贴在深色框里的白板。玻璃的边由 warp 自己那圈亮边管。 */
  .vp-lg { border-color: transparent !important; }
  /* 元素自己身上原来那条 backdrop-filter 必须让出来。
     底栅、返回键本来都自带 blur(12px)：两条叠着跑，底下先被糊掉一遍，
     折射作用在一张已经糊了的图上 —— 看着就只剩一块白塑料，没有折射。
     过滤全交给下面那层 warp。 */
  .vp-lg { -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }
  .vp-lg > .vp-lg-warp {
    position: absolute; inset: 0; z-index: 0; pointer-events: none;
    border-radius: inherit; overflow: hidden;
    background-color: rgba(var(--vp-lg-tint-rgb), var(--vp-lg-tint));
    /* 左上强、右下弱的两团高光 + 贴着上边那道亮线 —— 不做整圈死白描边（方案 v3 的原话） */
    background-image:
      linear-gradient(180deg, rgba(255,255,255,calc(var(--vp-lg-shine) * .8)) 0%,
        rgba(255,255,255,calc(var(--vp-lg-shine) * .2)) 5%, rgba(255,255,255,0) 24%),
      radial-gradient(80% 130% at -8% -34%, rgba(255,255,255,calc(var(--vp-lg-shine) * .95)) 0%,
        rgba(255,255,255,calc(var(--vp-lg-shine) * .3)) 34%, rgba(255,255,255,0) 62%),
      radial-gradient(70% 120% at 108% 124%, rgba(255,255,255,calc(var(--vp-lg-shine) * .5)) 0%,
        rgba(255,255,255,0) 52%),
      /* 厚度：上边亮一点、下边沉一点，整块才有体积，不然是张纸 */
      linear-gradient(180deg, rgba(255,255,255,calc(var(--vp-lg-shine) * .16)) 0%,
        rgba(255,255,255,0) 42%, rgba(110, 132, 170, calc(var(--vp-lg-shine) * .1)) 100%);
    box-shadow:
      inset 0 0 0 1px rgba(255,255,255, calc(var(--vp-lg-shine) * 1.05)),
      inset 0 1px 0 rgba(255, 255, 255, .98),
      inset 0 -1px 0 rgba(96, 118, 158, calc(var(--vp-lg-shine) * .38)),
      inset 0 -12px 18px -12px rgba(38, 54, 84, calc(var(--vp-lg-shine) * .6)),
      inset 3px 0 5px -4px rgba(120, 140, 175, calc(var(--vp-lg-shine) * .32)),
      inset -3px 0 5px -4px rgba(120, 140, 175, calc(var(--vp-lg-shine) * .32));
    -webkit-backdrop-filter: blur(var(--vp-lg-blur)) saturate(1.15) brightness(1.02);
    backdrop-filter: blur(var(--vp-lg-blur)) saturate(1.15) brightness(1.02);
  }
  /* 玻璃自己的一圈外投影：浮起来的东西要有一道影子才浮得起来。
     画在伪元素上，免得盖住元素原来那条 box-shadow（底栅、返回键各自还有一条） */
  .vp-lg::after {
    content: ''; position: absolute; inset: 0; z-index: 0; pointer-events: none;
    border-radius: inherit;
    box-shadow: 0 10px 26px -14px rgba(28, 40, 66, calc(var(--vp-lg-shine) * .72)),
                0 2px 6px -3px rgba(28, 40, 66, calc(var(--vp-lg-shine) * .45));
  }
  /* ── 页面里的方框（.vp-lg-box）──
     12-10 小满：「导览的液态玻璃好看，其他都像假液态玻璃，参数都和导览一致」。
     所以这里不再单独调色：底色、模糊、折射全部跟着滑杆走，和底栅一个样。
     只留一条：被拍平过的方框自身没有圆角，这里补一个（warp 是 border-radius: inherit）。 */
  .vp-lg.vp-lg-box { border-radius: 14px; }

  /* 文字和图标要压在玻璃上面。.vp-tab-pill 除外：它必须保持 absolute
     （导览里那颗滑动的选中块，见 tabs.js） */
  .vp-lg > *:not(.vp-lg-warp):not(.vp-tab-pill) { position: relative; z-index: 1; }

  /* ── 气泡 ──
     底色换成 tint（JS 会把原来的气泡色读出来写进 --vp-lg-tint-rgb），
     所以「自定义 → 聊天气泡」里改颜色，玻璃跟着变。 */
  .vp-lg.vp-lg-bub { background: transparent; border-color: transparent; }
  .grp.ta .bub.vp-lg, .grp.me .bub.vp-lg { background: transparent; }

  /* ── 纪念日卡 ──
     卡里压着一张照片。玻璃盖在照片上，但**不能让浏览器去「采」这张照片**：
     一采（backdrop-filter / 位移）Chromium 会把背景图重新光栅化，右边缘出现
     一道接缝，接缝右边的图是错位的（试过 blur 0.8px 和纯位移，都有）。
     她挑图就是想看见图（11-04 那条教训），所以这张卡只留边光、顶上高光、
     外投影和一点色调，完全不采背景。模糊在 JS 里也是 0。 */
  .anniv.vp-lg > .vp-lg-warp {
    --vp-lg-tint: calc(var(--vp-lg-tint) * .35);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }

  /* ── WebKit（Safari / iOS）那一版 ──
     WebKit 不跑 backdrop-filter: url()（bug 245510，未修），没有折射。
     换成：深磨砂 + 左上到右下的一道高光 + 左右两端边光。
     看起来还是一块厚玻璃，只是不会把底下的字扭弯。 */
  html.vp-lg-webkit .vp-lg > .vp-lg-warp {
    background-color: rgba(var(--vp-lg-tint-rgb), calc(var(--vp-lg-tint) * 1.25));
    background-image:
      linear-gradient(180deg, rgba(255,255,255,calc(var(--vp-lg-shine) * 1.1)) 0%, rgba(255,255,255,calc(var(--vp-lg-shine) * .18)) 22%, rgba(255,255,255,0) 44%),
      radial-gradient(140% 160% at 0% 0%, rgba(255,255,255,calc(var(--vp-lg-shine) * .9)), rgba(255,255,255,0) 28%),
      radial-gradient(160% 180% at 100% 100%, rgba(255,255,255,calc(var(--vp-lg-shine) * .55)), rgba(255,255,255,0) 30%);
    box-shadow:
      inset 0 0 0 1px rgba(255,255,255,calc(var(--vp-lg-shine) * 1.1)),
      inset 0 1px 0 rgba(255,255,255,.95),
      inset 0 -1px 0 rgba(96,118,158,calc(var(--vp-lg-shine) * .4)),
      inset 0 -14px 20px -16px rgba(38,54,84,calc(var(--vp-lg-shine) * .8));
    /* JS 会给这一层写 inline 的 -webkit-backdrop-filter（值算好再写，不经过 calc）。
       这里留一条兜底：Safari 对 blur(calc(...)) 不认，所以别在这条路上用 calc。 */
    -webkit-backdrop-filter: blur(6px) saturate(1.2) brightness(1.03);
    backdrop-filter: blur(6px) saturate(1.2) brightness(1.03);
  }
  /* iOS / Safari 不能折射（WebKit 不跑 backdrop-filter: url()，bug 245510）。
     退一步：单独铺一层「只有边上是糊的」的玻璃，盖在底色下面、内容上面之外，
     中间用蒙版挖空 —— 看上去就是一块厚玻璃的边。
     注意它必须是 warp 的兄弟节点、挂在元素底下：warp 自己有 backdrop-filter，
     是它子元素的 backdrop root，挂在 warp 里面就什么都采不到。 */
  .vp-lg > .vp-lg-edge {
    -webkit-mask-image: radial-gradient(115% 150% at 50% 50%, rgba(0, 0, 0, 0) 48%, #000 76%);
    mask-image: radial-gradient(115% 150% at 50% 50%, rgba(0, 0, 0, 0) 48%, #000 76%);
    -webkit-backdrop-filter: blur(var(--vp-lg-edge-blur, 18px)) saturate(1.15);
    backdrop-filter: blur(var(--vp-lg-edge-blur, 18px)) saturate(1.15);
  }
  /* 夜里那层：色调换成冷灰，亮边压到能看见的程度 */
  html[data-dark] .vp-lg > .vp-lg-warp {
    --vp-lg-tint-rgb: 58, 62, 72;
    background-image:
      radial-gradient(120% 150% at 2% -12%, rgba(255,255,255,calc(var(--vp-lg-shine) * .3)) 0%, rgba(255,255,255,0) 44%),
      radial-gradient(120% 150% at 104% 114%, rgba(255,255,255,calc(var(--vp-lg-shine) * .16)) 0%, rgba(255,255,255,0) 48%),
      linear-gradient(180deg, rgba(255,255,255,calc(var(--vp-lg-shine) * .18)) 0%, rgba(255,255,255,0) 26%);
  }

  /* 老浏览器（不认 backdrop-filter）：warp 留着 —— 底色、亮边、两团光、内外阴影
     全是纯 CSS，本来就不靠滤镜。只是没有模糊和折射。12-10 之前这里是 display:none，
     结果那些浏览器上等于什么都没加，看着和原来一模一样。 */
  @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
    .vp-lg > .vp-lg-warp { background-color: rgba(var(--vp-lg-tint-rgb), calc(var(--vp-lg-tint) * 1.2)); }
    .grp.ta .bub.vp-lg, .grp.me .bub.vp-lg {
      background: rgba(var(--vp-lg-tint-rgb), calc(var(--vp-lg-tint) * 1.4)); }
  }

  @media (prefers-reduced-motion: reduce) {
    .vp-lg > .vp-lg-warp { transition: none; }
  }
`;

export const GLASS_SCRIPT = `(function () {
  // 12-10 小满：「晨暮星所有方框都用这个液态玻璃」。
  // 所以除了浮在内容上的控件，各个页面里的方框（发现页的 App 格、动态卡、
  // 记忆卡、笔记本卡、聊天列表……）也一起上。
  // 但**只上真的方框**：12-09 之后很多页面走的是「无框 + 细线」那套（.vp-flat），
  // 那些元素的底色是透明的，套玻璃只会凭空长出一圈框来 —— 用 looksLikeBox()
  // 判一下，没底没边的就跳过。
  var SEL = '.vp-tabs, .vp-back, .vp-menu-btn, a.plus, .room-name, .bub, .anniv, .anniv-set,'
    + ' .act, .act-item,'
    + ' .app-tile, .card, .row, .win, .lib, .entry, .item, .spot, .notice, .box, .panel, .compose, .moment';
  var NS = 'http://www.w3.org/2000/svg';
  var made = [];
  var maps = {};        // 尺寸桶 → 位移图 dataURL
  var uid = 0;
  var root = document.documentElement;
  var MAX_GLASS = 90;

  function num(name, dflt) {
    var v = getComputedStyle(root).getPropertyValue(name);
    v = parseFloat(String(v).trim());
    return isFinite(v) ? v : dflt;
  }
  // 元素自己身上也能盖这些变量（比如纪念日卡把模糊压到很小），
  // 所以读的时候得读元素算出来的值，不能只读 :root。
  function own(el, name, dflt) {
    var v = getComputedStyle(el).getPropertyValue(name);
    v = parseFloat(String(v).trim());
    return isFinite(v) ? v : dflt;
  }
  if (num('--vp-lg-on', 1) === 0) {
    // 关掉的时候也留个空壳：自定义页那几根滑杆会调它，别让那边报错
    window.vpGlass = { repaint: function () {}, scan: function () {} };
    return;
  }

  // WebKit 不跑 backdrop-filter: url(#…)（bug 245510）：只挂 CSS 那套，不建滤镜
  var webkit = /Apple/.test(navigator.vendor || '');
  if (webkit) root.classList.add('vp-lg-webkit');
  var supportsFilter = false;
  try {
    var probe = document.createElement('div');
    probe.style.backdropFilter = 'url(#vp-lg-probe)';
    var css = probe.style.backdropFilter || probe.style.webkitBackdropFilter || '';
    supportsFilter = /url\\(/.test(css);
  } catch (e) {}
  if (!supportsFilter) root.classList.add('vp-lg-plain');
  // 这台设备到底走到了哪条路，写在 <html data-lg-engine> 上。
  // 自定义页那张卡会把它显示出来 —— 效果不对时，先看这一行就知道是浏览器的问题
  // 还是参数的问题（12-10：小满的截图里文字从玻璃底下过干净得一点没糊，实际是
  // Safari 那条路的 blur(calc()) 被丢掉，整层过滤都没了）。
  root.setAttribute('data-lg-engine', webkit ? 'webkit' : supportsFilter ? 'refract' : 'plain');

  function smooth(t) { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); }

  // ── 位移图 + 边缘蒙版 ──
  // 一张图回答两个问题：往哪儿挪（R/B 通道），以及「这块地方算不算边」（alpha）。
  //
  // 位移图：中心 128 = 不动，通道值跟坐标同向，scale 取负时就是往里收。
  //   透镜：中心几乎不动（inner 起手 0.18），越靠边越强 —— 这是「液化」的来源；
  //   边带：圆角矩形距离场，一条窄带（edge 像素）；
  //   波动：一道低频波纹，中心轻、边缘明显。
  // 蒙版：边上白、中间透明。滤镜里拿它把「糊过的版本」只盖在边上 ——
  //   中心清楚、边上一圈发虚，就是玻璃边缘那种厚度感（Apple 那套的关键之一）。
  function makeMap(w, h, radius, edge, wobble) {
    var cDisp = document.createElement('canvas'), cMask = document.createElement('canvas');
    cDisp.width = cMask.width = w;
    cDisp.height = cMask.height = h;
    var ctxD = cDisp.getContext('2d'), ctxM = cMask.getContext('2d');
    var imgD = ctxD.createImageData(w, h), imgM = ctxM.createImageData(w, h);
    var d = imgD.data, m = imgM.data;
    var hw = w / 2, hh = h / 2;
    var r = Math.max(0, Math.min(radius, hw, hh));
    var e = Math.max(5, Math.min(edge, Math.min(hw, hh)));
    var wv = Math.max(0, Math.min(1, wobble)) * 0.30;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var px = x + 0.5 - hw, py = y + 0.5 - hh;
        var qx = Math.abs(px) - (hw - r), qy = Math.abs(py) - (hh - r);
        var dist = Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
        // 0 = 里面，1 = 在边上（圆角矩形外面也是 1）
        var band = smooth(1 + dist / e);
        // 液化：中心几乎平，靠边急弯。0.18 是「中间还能看清」和「边上真的在折」之间的分界
        var inner = 0.18 + 0.82 * band;
        var gx = (px / hw) * inner;
        var gy = (py / hh) * inner;
        if (wv) {
          var u = px / hw, v = py / hh;
          gx += Math.sin(v * 3.1 + 0.7) * wv * (0.4 + 0.6 * band);
          gy += Math.cos(u * 2.7 - 0.4) * wv * (0.4 + 0.6 * band);
        }
        var i = (y * w + x) * 4;
        d[i] = Math.round(128 + Math.max(-1, Math.min(1, gx)) * 127);
        d[i + 1] = 128;
        d[i + 2] = Math.round(128 + Math.max(-1, Math.min(1, gy)) * 127);
        d[i + 3] = 255;
        // 蒙版：边上一圈不透明，中间全透
        m[i] = 255; m[i + 1] = 255; m[i + 2] = 255;
        m[i + 3] = Math.round(255 * Math.pow(band, 0.75));
      }
    }
    ctxD.putImageData(imgD, 0, 0);
    ctxM.putImageData(imgM, 0, 0);
    return { disp: cDisp.toDataURL(), mask: cMask.toDataURL() };
  }

  // 位移图按尺寸分桶：宽高各按 8px 一档，圆角按 6px 一档。
  // 几十个气泡大多落在十几个桶里，只画十几张图；滚动时尺寸没变就不重画。
  function mapFor(w, h, radius, edge, wobble) {
    var key = (Math.round(w / 8) * 8) + 'x' + (Math.round(h / 8) * 8) + 'r' + Math.round(radius / 6)
      + 'e' + Math.round(edge / 4) + 'w' + Math.round(wobble * 10);
    if (maps[key]) return maps[key];
    // 长边封顶 220：再大也只是把同一张图拉伸，画布越大越慢
    var k = Math.min(1, 220 / Math.max(w, h));
    var out = makeMap(Math.max(8, Math.round(w * k)), Math.max(8, Math.round(h * k)),
      radius * k, edge * k, wobble);
    maps[key] = out;
    return out;
  }

  // 一块玻璃要不要「采背景」。纪念日卡不采（见 CSS 里那段：背景图一采就有接缝），
  // 所以它连滤镜都不建，只吃 CSS 那层高光/边光/外投影 + 一点色调。
  function captures(el) {
    return !el.classList.contains('anniv');
  }

  // 12-09 之后各页的卡片基本都被拍平了（透明、无边框），光靠「有没有底」判断
  // 这些方框就一个都选不中。所以这几类是「结构性的方框」：不管它现在画不画底，
  // 都当成方框来做玻璃 —— 玻璃本身就是那层底。
  var BOXY = /(^|\\s)(row|card|lib|entry|item|spot|notice|box|panel|win|compose|moment|app-tile|act|act-item)(\\s|$)/;

  // 「像不像一个方框」：有圆角、够大、而且真的有一层底或一条边。
  // 12-09 之后很多列表走的是无框细线，那些元素套玻璃只会凭空多出一圈框。
  function looksLikeBox(el, cs, box) {
    if (box.width < 56 || box.height < 30) return false;
    var radius = parseFloat(cs.borderTopLeftRadius) || 0;
    if (radius < 8) return false;
    var bg = cs.backgroundColor || '';
    var hasBg = bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)';
    var alpha = 0;
    var m = /rgba?\\(([^)]+)\\)/.exec(bg || '');
    if (m) {
      var parts = m[1].split(',');
      alpha = parts.length > 3 ? parseFloat(parts[3]) : 1;
    }
    var hasImg = cs.backgroundImage && cs.backgroundImage !== 'none';
    var bw = parseFloat(cs.borderTopWidth) || 0;
    var bc = cs.borderTopColor || '';
    var hasBorder = bw > 0 && bc && bc !== 'transparent' && !/rgba\\(0, 0, 0, 0\\)/.test(bc);
    return (hasBg && alpha > 0.12) || hasImg || hasBorder;
  }

  function paint(rec) {
    var box = rec.el.getBoundingClientRect();
    var w = Math.round(box.width), h = Math.round(box.height);
    if (!w || !h) return false;
    if (rec.w === w && rec.h === h) return true;

    var cs = getComputedStyle(rec.el);
    var radius = parseFloat(cs.borderTopLeftRadius) || 0;
    if (radius > Math.min(w, h) / 2) radius = Math.min(w, h) / 2;
    var refract = own(rec.el, '--vp-lg-refract', 26);
    // 位移量就是「折射」那个像素值（图里的通道是 ±0.5，所以真实位移是它的一半）。
    // 不要按元素尺寸放大：大卡片上放大到八九十像素会把图整片涂花，
    // 小药丸上缩到几个像素又看不见 —— 固定像素反而各处观感一致。
    var scale = Math.max(6, Math.min(60, refract));
    var blur = own(rec.el, '--vp-lg-blur', 6);
    // 几类元素要单独收一收模糊：
    //   纪念日卡：底下压的是照片，糊了等于把图涂掉（Chromium 还会糊出竖纹）；
    //   气泡：小面积，糊太狠像一块磨砂塑料；
    //   自定义页那块样品：故意留清楚，不然看不见字被折弯。
    if (rec.el.classList.contains('anniv')) blur = 0;
    else if (rec.el.classList.contains('bub')) blur *= 0.7;
    else if (rec.el.classList.contains('gl-demo-glass')) blur *= 0.25;
    // 边缘那一圈要糊得更明显。这个值走 CSS 变量，给下面 vp-lg-webkit 那层蒙版用
    // （Safari 不能折射，只能靠「边上糊一圈」把玻璃感做出来）。
    rec.el.style.setProperty('--vp-lg-edge-blur', Math.max(8, blur * 2.4).toFixed(1) + 'px');

    if (supportsFilter && !webkit && captures(rec.el)) {
      if (!rec.filter) return false;
      // 取样点全在元素内部（位移一律朝里），所以滤镜区就照元素本身开，
      // 不要往外扩 —— 扩出去那圈是空的，位移会采到黑色，边上一整圈发脏。
      var mp = mapFor(w, h, radius,
        // 边带夹一下：小元素（气泡、药丸）不能被边带整个盖住，不然整块都是「边」，
        // 中间那点清楚的地方就没了 —— 看着就只是一团糊。
        Math.min(own(rec.el, '--vp-lg-edge', 18), Math.min(w, h) * 0.3),
        own(rec.el, '--vp-lg-wobble', 0.2));
      rec.img.setAttribute('href', mp.disp);
      rec.img.setAttribute('width', String(w));
      rec.img.setAttribute('height', String(h));
      rec.maskImg.setAttribute('href', mp.mask);
      rec.maskImg.setAttribute('width', String(w));
      rec.maskImg.setAttribute('height', String(h));
      rec.disp.setAttribute('scale', String(-scale));
      rec.filter.setAttribute('x', '0');
      rec.filter.setAttribute('y', '0');
      rec.filter.setAttribute('width', String(w));
      rec.filter.setAttribute('height', String(h));
      // 边缘那圈额外糊多少：比中间那层重一点；小元素再压一压，别把整块都糊掉
      var eb = Math.min(Math.max(2, blur * 1.2), Math.min(w, h) * 0.12);
      rec.edgeBlur.setAttribute('stdDeviation', eb.toFixed(2));
      var f = 'blur(' + blur.toFixed(1) + 'px) saturate(1.15) brightness(1.02) url(#' + rec.id + ')';
      rec.warp.style.webkitBackdropFilter = f;
      rec.warp.style.backdropFilter = f;
    } else if (webkit) {
      // iOS / Safari：没有折射，这一层至少要把「糊」做出来。
      // 以前这里一行都不写，指望 CSS 里那条 webkit 规则 —— 而那条用了
      // blur(calc(var(--vp-lg-blur) * 1.25))，Safari 对 blur(calc(...)) 不认，
      // 整条声明被丢掉：结果就是玻璃只剩一层白，什么过滤都没有（12-10 小满
      // 截图里文字从玻璃底下过去干干净净，就是这个）。
      // 现在这里直接写死数值，不经过 calc。
      var wf = 'blur(' + (blur * 1.15).toFixed(1) + 'px) saturate(1.2) brightness(1.03)';
      rec.warp.style.webkitBackdropFilter = wf;
      rec.warp.style.backdropFilter = wf;
    }
    rec.w = w; rec.h = h;
    return true;
  }

  function node(name, attrs) {
    var n = document.createElementNS(NS, name);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, attrs[k]);
    return n;
  }

  function addFilter() {
    var id = 'vp-lg-' + (++uid);
    var svg = node('svg', { width: '0', height: '0', 'aria-hidden': 'true', focusable: 'false' });
    svg.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none';
    var defs = node('defs');
    var filter = node('filter', {
      id: id, filterUnits: 'userSpaceOnUse',
      x: '0', y: '0', 'color-interpolation-filters': 'sRGB'
    });
    // 一张图说往哪儿挪，一张图说哪一圈算「边」
    var img = node('feImage', { x: '0', y: '0', preserveAspectRatio: 'none', result: 'MAP' });
    var maskImg = node('feImage', { x: '0', y: '0', preserveAspectRatio: 'none', result: 'MASK' });
    var disp = node('feDisplacementMap', {
      in: 'SourceGraphic', in2: 'MAP',
      xChannelSelector: 'R', yChannelSelector: 'B', result: 'BENT'
    });
    // 边缘那一圈再糊一遍，再按蒙版只盖在边上：
    // 中间清楚、边上发虚，玻璃才有厚度（不是一圈死板的描边）。
    var edgeBlur = node('feGaussianBlur', { in: 'BENT', stdDeviation: '3', result: 'SOFT' });
    var edgeOnly = node('feComposite', { in: 'SOFT', in2: 'MASK', operator: 'in', result: 'EDGE' });
    var over = node('feComposite', { in: 'BENT', in2: 'EDGE', operator: 'over' });
    filter.appendChild(img);
    filter.appendChild(maskImg);
    filter.appendChild(disp);
    filter.appendChild(edgeBlur);
    filter.appendChild(edgeOnly);
    filter.appendChild(over);
    defs.appendChild(filter);
    svg.appendChild(defs);
    root.appendChild(svg);
    return {
      id: id, svg: svg, filter: filter, img: img, maskImg: maskImg,
      disp: disp, edgeBlur: edgeBlur, edgeOnly: edgeOnly,
    };
  }

  // 折射只给「快出现在屏幕上的」那些元素建滤镜。
  // 聊天一次画 80 条，每块玻璃都是一个 SVG 滤镜，全建出来在手机上就是卡；
  // 方案 v3 里那句「只刷新必要元素」说的就是这个。没轮到的元素照样有底色、
  // 边光、外投影（纯 CSS），只是不折射 —— 滚到跟前再补上，补上就不撤。
  var io = null;
  function ensureFilter(rec) {
    if (rec.filter || !rec.el.isConnected) return;
    var f = addFilter();
    rec.id = f.id; rec.svg = f.svg; rec.filter = f.filter;
    rec.img = f.img; rec.maskImg = f.maskImg; rec.disp = f.disp;
    rec.edgeBlur = f.edgeBlur; rec.edgeOnly = f.edgeOnly;
    rec.w = 0; rec.h = 0;
    paint(rec);
  }
  function watch(rec) {
    if (!('IntersectionObserver' in window)) { ensureFilter(rec); return; }
    if (!io) {
      io = new IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          if (!entries[i].isIntersecting) continue;
          var r = entries[i].target.__vpGlass;
          if (r) ensureFilter(r);
          io.unobserve(entries[i].target);
        }
      }, { rootMargin: '480px 0px' });
    }
    rec.el.__vpGlass = rec;
    io.observe(rec.el);
  }

  // 气泡：把原来那个底色读出来当 tint。深色给浓一点（白字才认得出），
  // 浅色给淡一点（不然一块白板上又出现一个白方块）。
  function tintBubble(el) {
    var bg = '';
    try { bg = getComputedStyle(el).backgroundColor; } catch (e) { return; }
    var m = /rgba?\\(([^)]+)\\)/.exec(bg || '');
    if (!m) return;
    var p = m[1].split(',').map(function (x) { return parseFloat(x); });
    var r = p[0] | 0, g = p[1] | 0, b = p[2] | 0;
    var a = p.length > 3 ? p[3] : 1;
    var base = num('--vp-lg-bub', 0.5);
    if (!(a > 0.05)) return;
    var lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    var k = lum < 0.5 ? 1.45 : 0.62;
    var alpha = Math.max(0, Math.min(0.9, base * k * Math.min(1, a * 2)));
    el.style.setProperty('--vp-lg-tint-rgb', r + ',' + g + ',' + b);
    el.style.setProperty('--vp-lg-tint', String(alpha));
  }

  var ALWAYS = /(^|\\s)(vp-tabs|vp-back|vp-menu-btn|room-name)(\\s|$)|\\bplus\\b/;
  // 12-10 小满：「仅保留主页和导览卡的液态玻璃，其余还是横线分割」。
  // 所以除了浮在内容上的那几个控件，别的玻璃只在 /home 上做；
  // 其它页面回到「无框 + 细线」（tabs.js 会重新加 body.vp-flat）。
  // 发现页也要保留（12-11 小满：discover 页的都要保留液态玻璃）。
  var LIT = location.pathname === '/home' || location.pathname === '/home/'
    || location.pathname.indexOf('/discover') === 0
    || location.pathname === '/moments' || location.pathname === '/moments/';

  function build(el) {
    if (!el || el.classList.contains('vp-lg')) return null;
    if (el.classList.contains('bub-img')) return null;
    // 图片气泡：里面就是一张图，玻璃盖上去只会把图糊了
    if (el.querySelector && el.querySelector('.bub-img')) return null;
    // 已经有一块玻璃包着它了，别再套一层（一层玻璃采另一层玻璃，越套越脏）
    for (var anc = el.parentElement; anc; anc = anc.parentElement) {
      if (anc.classList.contains('vp-lg')) return null;
    }
    if (made.length >= MAX_GLASS) return null;
    var box = el.getBoundingClientRect();
    if (box.width < 14 || box.height < 14) return null;
    var cls = ' ' + (el.getAttribute('class') || '') + ' ';
    var force = ALWAYS.test(cls);
    if (!force && !LIT) return null;
    var boxy = !force && BOXY.test(cls);
    if (!force && !boxy) {
      var cs0 = getComputedStyle(el);
      if (!looksLikeBox(el, cs0, box)) return null;
    }
    if (boxy && (box.width < 120 || box.height < 22)) return null;

    // 气泡先读色，再挂 class —— class 挂了底色就透明了，读出来的是空的
    if (el.classList.contains('bub')) tintBubble(el);

    // ⚠ 只给「本来就 static」的元素补 position: relative（warp 要有个定位祖先）。
    // fixed / absolute 的一个字都不能碰：底栅、返回键就是 fixed，一改就成了
    // 「跟着页面滚走的普通块」—— 12-10 小满说的「向上滑动导览会乱跑」。
    var beforePos = getComputedStyle(el).position;
    el.classList.add('vp-lg');
    if (force) el.classList.add('vp-lg-float');
    else el.classList.add('vp-lg-box');
    if (!beforePos || beforePos === 'static') el.style.position = 'relative';

    // 裸文本（「+」这种、气泡里的字）会被玻璃那层盖住 —— 先包进一个 span，
    // 下面那条 .vp-lg > * 的 z-index 才管得到它。
    var bare = [];
    for (var bi = 0; bi < el.childNodes.length; bi++) {
      var bn = el.childNodes[bi];
      if (bn.nodeType === 3 && bn.textContent.replace(/\\s/g, '')) bare.push(bn);
    }
    if (bare.length) {
      var holder = document.createElement('span');
      el.insertBefore(holder, bare[0]);
      for (var bj = 0; bj < bare.length; bj++) holder.appendChild(bare[bj]);
    }

    var warp = document.createElement('span');
    warp.className = 'vp-lg-warp';
    warp.setAttribute('aria-hidden', 'true');
    el.insertBefore(warp, el.firstChild);

    // Safari 那条路：再垫一层「只有边上有糊」的玻璃。放在 warp 前面（z-index 0），
    // 底色和高光会盖在它上面，但那一圈的模糊还透得出来。
    if (webkit) {
      var edge = document.createElement('span');
      edge.className = 'vp-lg-edge';
      edge.setAttribute('aria-hidden', 'true');
      edge.style.cssText = 'position:absolute;inset:0;z-index:0;pointer-events:none;border-radius:inherit;';
      el.insertBefore(edge, warp);
    }

    var rec = { el: el, warp: warp, w: 0, h: 0, filter: null };
    made.push(rec);
    // 有折射能力：等它快滚到屏幕上了再建滤镜；没有（WebKit/老浏览器）：CSS 那套直接生效
    if (supportsFilter && !webkit && captures(el)) watch(rec);
    else paint(rec);
    return rec;
  }

  function scan() {
    var els, i;
    try { els = document.querySelectorAll(SEL); } catch (e) { return; }
    for (i = 0; i < els.length; i++) build(els[i]);
  }

  // 尺寸变了要重算位移图（转屏、底栅换宽度、气泡换行）。
  // 这里只改 rec 的 w/h 标记，真正的图在下一次 paint 时按新尺寸取（有缓存）。
  var timer = 0;
  function refit() {
    clearTimeout(timer);
    timer = setTimeout(function () {
      for (var i = 0; i < made.length; i++) {
        var r = made[i];
        if (!r.el.isConnected) continue;
        var box = r.el.getBoundingClientRect();
        if (Math.round(box.width) !== r.w || Math.round(box.height) !== r.h) {
          r.w = 0; r.h = 0;
          paint(r);
        }
      }
    }, 120);
  }

  // 聊天是一条一条冒出来的，气泡是后插的 —— 盯着 DOM 补，攒 90ms 一批再扫，
  // 不然一串流式回复会把主线程拆成几十次全页查询。
  var obsTimer = 0;
  function scheduleScan() {
    clearTimeout(obsTimer);
    obsTimer = setTimeout(scan, 90);
  }

  function start() {
    scan();
    window.addEventListener('resize', refit);
    window.addEventListener('orientationchange', refit);
    // 底栅是各页脚本后插进来的，再补扫两次
    setTimeout(scan, 60);
    setTimeout(scan, 400);
    try {
      var mo = new MutationObserver(function (list) {
        for (var i = 0; i < list.length; i++) {
          if (list[i].addedNodes && list[i].addedNodes.length) { scheduleScan(); return; }
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    } catch (e) {}
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refit();
    });

    // 换设备时本机 localStorage 里没有她拖过的那套参数，往服务器要一份。
    // 有变化才重画（重画 = 把每个元素的 w/h 标记清掉，下一帧按新参数取图）。
    try {
      fetch('/moments/glass.json', { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (v) {
          if (!v) return;
          var st = root.style, changed = false, k;
          for (k in v) {
            if (typeof v[k] !== 'string' || k.indexOf('--vp-lg-') !== 0) continue;
            if (st.getPropertyValue(k) !== v[k]) { st.setProperty(k, v[k]); changed = true; }
          }
          if (!changed) return;
          try { localStorage.setItem('vp-lg', JSON.stringify(v)); } catch (e) {}
          if (v['--vp-lg-bg'] && v['--vp-lg-bg'] !== 'none') root.classList.add('vp-has-bg');
          else root.classList.remove('vp-has-bg');
          for (var i = 0; i < made.length; i++) { made[i].w = 0; made[i].h = 0; paint(made[i]); }
        })
        .catch(function () {});
    } catch (e) {}
  }

  // 给自定义页那几根滑杆用：参数一改，每块玻璃按新参数重画一遍
  // （把尺寸标记清掉，下一次 paint 就会重新取位移图和位移量）
  window.vpGlass = {
    repaint: function () {
      for (var i = 0; i < made.length; i++) { made[i].w = 0; made[i].h = 0; paint(made[i]); }
    },
    scan: scan
  };

  // 这段脚本在 </body> 前面，DOM 已经齐了 —— 立刻扫，别等 DOMContentLoaded。
  // 等它的话玻璃是在第一帧之后才贴上去的，进页面会看到「先白一下、方框再冒出来」，
  // 小满说的「自定义界面进去还是有动画」就是这一下。
  start();
})();`;
