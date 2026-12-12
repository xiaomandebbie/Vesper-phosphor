// 底栅导航，以及顺带把顶上那一套收掉。
//
// 小满 2026-10-30：「不要大标题和右上角导览了，只需要左上角返回键」
//
// 有了底栅，右上角那个三条杠就是多余的；大标题占半屏，而底栅已经标明你在哪。
// 主页是例外：那个「晨暮星 / Vesper✨Phosphor」是整个东西的名字，下面还挂着
// 心绪和唤醒时间，去掉就空了。
//
// ── 为什么用脚本注入而不改十几个文件 ──
//
// 现有页面每个都有自己的 layout()，改一十几处每处都是一次出错机会。
// 所以底栅、隐标题、返回键都走 CHROME_CSS / CHROME_SCRIPT，一处改全部生效。
// 转发过来的页（/memory/、/music/、/books）不跑这段，所以那几处保持原样——
// 它们是别人的前端，强塞东西进去反而挡他们自己的按钮。
//
// 图标用内联 SVG 不用 emoji：emoji 在不同系统上形状和容边跑得很乱，
// 而且没法跟着主题色走。

const TABS = [
  {
    href: '/chat',
    label: 'Chat',
    icon:
      '<path d="M12 4c-4.4 0-8 2.8-8 6.3 0 2 1.2 3.8 3 5-.1 1-.5 2-1.2 2.9 1.5-.3 2.8-1 3.7-1.8.8.2 1.6.3 2.5.3 4.4 0 8-2.8 8-6.4S16.4 4 12 4z"/>',
  },
  {
    href: '/memories',
    label: 'Memory',
    icon: '<path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z"/>',
  },
  {
    href: '/home',
    label: 'Home',
    icon: '<path d="M12 3.8l8 6.4V20h-5.6v-5.2H9.6V20H4v-9.8z"/>',
  },
  {
    href: '/discover',
    label: 'Discover',
    icon:
      '<path d="M12 3.6a8.4 8.4 0 100 16.8 8.4 8.4 0 000-16.8zm3.4 5l-2 4.6-4.6 2 2-4.6z"/>',
  },
  {
    href: '/me',
    label: 'Me',
    icon:
      '<path d="M12 4.2a3.6 3.6 0 100 7.2 3.6 3.6 0 000-7.2zM5.2 19.8c0-3.4 3-5.4 6.8-5.4s6.8 2 6.8 5.4z"/>',
  },
];

// 哪些路径算在某个栅目下面——进了动态页，底栅上该亮「发现」，
// 返回键也知道没有历史时该退到哪里。
const UNDER = {
  '/discover': ['/moments', '/diary', '/dreams', '/music', '/bar', '/drives', '/books', '/wallet', '/lamp'],
  '/me': ['/logs', '/moments/profile', '/moments/favorites'],
  '/memories': ['/memory'],
};

export function tabOf(pathname) {
  const p = String(pathname || '');
  for (const t of TABS) if (p === t.href) return t.href;
  for (const [tab, list] of Object.entries(UNDER)) {
    if (list.some((prefix) => p === prefix || p.startsWith(`${prefix}/`))) return tab;
  }
  return '';
}

export function renderTabs(current) {
  const here = tabOf(current) || current;
  const items = TABS.map((t) => {
    const on = t.href === here;
    return (
      `<a class="vp-tab${on ? ' on' : ''}" href="${t.href}" data-no-stars${on ? ' aria-current="page"' : ''}>` +
      `<svg viewBox="0 0 24 24" aria-hidden="true">${t.icon}</svg>` +
      `<span>${t.label}</span></a>`
    );
  }).join('');
  return `<nav class="vp-tabs" data-tabs aria-label="\u5bfc\u822a">${items}</nav>`;
}

// 底栅、返回键，以及把三条杠和大标题收掉的那几行。
// 类名带 vp- 前缀、字体和间距写死，不吃所在页面的样式。
export const TABS_CSS = `
  .vp-tabs, .vp-tabs *, .vp-back { box-sizing: border-box;
    font-family: var(--vp-font-serif); letter-spacing: normal; }
  /* 位置：底栅离屏幕底 16px，再让开 home 条（iPhone 上是 34px）。
     12-10 小满：「每个页面都参考主页导览的高度，不管底面是什么，导览统一定死位置」。
     以前各页的 viewport meta 一半有 viewport-fit=cover、一半没有 —— 有 cover 的
     inset 是 34px、没有的是 0，同一个底栅在不同页面能差三十多像素。
     现在每一页都带 cover（见 CHROME_CSS 上面那段），env 值处处一样，位置就一样。 */
  .vp-tabs { position: fixed; z-index: 90; left: 50%;
    transform: translateX(-50%);
    bottom: calc(16px + env(safe-area-inset-bottom, 0px));
    display: flex; align-items: stretch; gap: 2px; width: calc(100% - 24px); max-width: 420px;
    height: 54px; min-height: 54px; max-height: 54px; box-sizing: border-box;
    overflow: hidden; /* 写死高度：各页底栏必须一样高（12-09 小满：还是高的） */
    padding: 6px; background: rgba(253, 253, 253, 0.94); backdrop-filter: blur(12px);
    border: 1px solid #e2e2e2; border-radius: 18px; box-shadow: 0 4px 16px rgba(39, 39, 39, 0.1); }
  /* 12-10：底栅换成液态玻璃（滤镜那层由 liquid-glass.js 铺）。
     不支持的就还是上面那条实的，不认 url() 也不会变白板。 */
  @supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
    .vp-tabs { background: rgba(253, 253, 253, 0.2); border-color: rgba(255, 255, 255, 0.5);
      box-shadow: 0 10px 30px rgba(30, 45, 80, 0.16), 0 2px 8px rgba(30, 45, 80, 0.06); }
  }
  /* 未读行动卡的小徽标：浅灰小圆、白字、右上角（12-10 小满，参考微信） */
  .vp-tab { position: relative; }
  .act-badge { position: absolute; top: 4px; right: 50%; margin-right: -22px;
    min-width: 15px; height: 15px; padding: 0 4px; border-radius: 999px;
    background: #c4c4c4; color: #fff; font-size: 10px; font-style: normal;
    line-height: 15px; text-align: center; letter-spacing: 0; }
  .vp-tab { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 1px; min-height: 0; height: 100%; padding: 3px 2px; border-radius: 13px;
    color: #868686; text-decoration: none; font-size: 10px; line-height: 1.15;
    white-space: nowrap; overflow: hidden; }
  .vp-tab svg { width: 19px; height: 19px; fill: currentColor; }
  /* 12-10 深夜小满：「不是页面滑动，是导览小块在导览上滑动」。
     所以选中的那格不再是自己带底色，改成一颗单独的小块（.vp-tab-pill），
     换页时这颗小块横向滑到新格子上 —— 换页本身用叠化，不再整页推。 */
  .vp-tab.on { color: #4d4d4d; font-weight: 600; }
  .vp-tab-pill { position: absolute; left: 0; top: 0; z-index: 0; pointer-events: none;
    border-radius: 13px; background: rgba(255, 255, 255, 0.66);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.95), inset 0 0 0 1px rgba(255, 255, 255, 0.7),
      0 2px 6px -2px rgba(30, 45, 80, 0.22);
    transition: transform 0.26s cubic-bezier(0.32, 0.72, 0, 1), width 0.26s cubic-bezier(0.32, 0.72, 0, 1);
    will-change: transform, width; }
  .vp-tabs.vp-no-anim .vp-tab-pill { transition: none; }
  .vp-tab:active { background: rgba(77, 77, 77, 0.07); }
  .vp-tab:focus-visible { outline: 2px solid #4d4d4d; outline-offset: 1px; }
  /* 正文底下留够：底栅 54 + 离底 16 + home 条，再留一点气。
     留不够就是「底下的内容被导览压住」（12-10 小满，iPhone 14）。 */
  body.vp-has-tabs main { padding-bottom: calc(104px + env(safe-area-inset-bottom, 0px)) !important; }

  /* 音乐播放器全屏盖上来时，底栅会从它下面透出来、和播放器自己的控制条叠在一起，
     两个都点不准（小满 10-31）。播放器是外壳的 #player，底栅在 iframe 里，
     外壳 CSS 管不到，所以由外壳 postMessage 过来给 body 加这个类。
     注意底栅现在挂在 <html> 下、是 body 的兄弟节点，所以用 ~ 不用后代选择器。 */
  body.vp-player-open ~ .vp-tabs { display: none; }

  /* 右上角那个三条杠：底栅替代了它。
     转发过来的页面（.vp-menu-fixed，比如记忆库）留着——那几页没有底栅，
     把菜单也藏了就出不来了。 */
  .vp-menu:not(.vp-menu-fixed) { display: none !important; }

  /* 主页以外都不要那个大标题。各页的标题块类名不完全一致，
     常见的这几种都盖上；盖不到的最多是标题还在，不致命。 */
  body.vp-no-hero .hero,
  body.vp-no-hero > main > header.hero,
  body.vp-no-hero .page-hero { display: none !important; }
  body.vp-no-hero main { padding-top: 52px !important; }

  /* 左上角返回键，只给二级页面。避开刘海（12-10 小满：返回键压到字 / 被刘海挡） */
  .vp-back { position: fixed; z-index: 92;
    top: calc(12px + env(safe-area-inset-top, 0px)); left: 12px;
    display: flex; align-items: center; justify-content: center; gap: 4px;
    min-width: 44px; height: 38px; padding: 0 13px 0 10px; border: 1px solid #e2e2e2;
    border-radius: 999px; background: rgba(253, 253, 253, 0.94); backdrop-filter: blur(10px);
    color: #4d4d4d; font-size: 13px; text-decoration: none;
    box-shadow: 0 2px 10px rgba(39, 39, 39, 0.12); }
  .vp-back svg { width: 16px; height: 16px; fill: currentColor; }
  .vp-back:active { background: #f0f0f0; }
  .vp-back:focus-visible { outline: 2px solid #4d4d4d; outline-offset: 2px; }

  html[data-face="night"] .vp-tabs, html[data-face="dusk"] .vp-tabs,
  html[data-face="night"] .vp-back, html[data-face="dusk"] .vp-back {
    background: rgba(52, 52, 52, 0.92); border-color: #434343; }
  html[data-face="night"] .vp-tab, html[data-face="dusk"] .vp-tab { color: #939393; }
  html[data-face="night"] .vp-tab.on, html[data-face="dusk"] .vp-tab.on {
    color: #bfbfbf; background: rgba(191, 191, 191, 0.14); }
  html[data-face="night"] .vp-back, html[data-face="dusk"] .vp-back { color: #bfbfbf; }

  /* 12-09 小满：除了「发现」是 App 网格（要有方框），其它页面一律去掉卡片边框和阴影，
     改成细横线分割。线两头跟着条目内边距缩进，不是通屏的一道。 */
  body.vp-flat .card,
  body.vp-flat .row,
  body.vp-flat .lib,
  body.vp-flat .entry,
  body.vp-flat .notice,
  body.vp-flat .box,
  body.vp-flat .panel,
  body.vp-flat .item,
  body.vp-flat .spot {
    border: none !important;
    box-shadow: none !important;
    background: transparent !important;
    border-radius: 0 !important;
  }
  /* 横线不在这层统一加：每页自己用「相邻兄弟 + ::before」画一条内缩的，
     否则嵌套的卡片会叠出一堆线（12-09 小满：怎么多了一堆横线）。 */
`;

// 跑在 CHROME_SCRIPT 末尾：补底栅、按页面层级决定要不要返回键。
export const TABS_SCRIPT = `(function () {
  var TABS = ${JSON.stringify(TABS)};
  var UNDER = ${JSON.stringify(UNDER)};
  var path = location.pathname;

  var here = '';
  for (var i = 0; i < TABS.length; i++) if (path === TABS[i].href) here = TABS[i].href;
  var primary = !!here;
  if (!here) {
    Object.keys(UNDER).forEach(function (tab) {
      UNDER[tab].forEach(function (p) {
        if (path === p || path.indexOf(p + '/') === 0) here = tab;
      });
    });
  }

  // 书架那页不插：NEST 自己底部就有一条栅（书架/书签/我），
  // 两条叠在一起会把它压住点不到。那页有左上角返回键和三条杠，够用了。
  // 具体聊天窗里不要底栏（12-09 小满）；聊天列表那页保留
  if (/^\\/chat\\/\\d+$/.test(path)) return;
  if (path.indexOf('/books') === 0) return;

  // 底栅：页面自己渲染过就不重复插。
  // 但不管谁渲染的，都把它挪到 <html> 下面 —— 有的页面是服务端把 nav 写在 body 里，
  // 有的是这段脚本补进来的；挂在两处，祖先上只要有一个 transform/filter（换页动画
  // 就会给 main 加），position: fixed 就变成「相对那个祖先」，滚动时底栅会跟着飘。
  // 统一挂到 <html>，所有页面的定位基准就完全一样了。
  var nav = document.querySelector('[data-tabs]');
  if (nav && nav.parentNode !== document.documentElement) document.documentElement.appendChild(nav);
  // canvas 版「真变形」先不接（12-10 深夜：iPhone 上切换页面会卡半截）。
  // 等版式在真机上稳了再打开 —— glass-lens.js 认这个标记。
  if (nav) nav.removeAttribute('data-glass-lens');
  if (!nav) {
    nav = document.createElement('nav');
    nav.className = 'vp-tabs';
    nav.setAttribute('data-tabs', '');
    nav.setAttribute('aria-label', '\u5bfc\u822a');
    nav.innerHTML = TABS.map(function (t) {
      var on = t.href === here;
      return '<a class="vp-tab' + (on ? ' on' : '') + '" href="' + t.href + '" data-no-stars'
        + (on ? ' aria-current="page"' : '') + '>'
        + '<svg viewBox="0 0 24 24" aria-hidden="true">' + t.icon + '</svg>'
        + '<span>' + t.label + '</span></a>';
    }).join('');
    document.documentElement.appendChild(nav);
  }
  document.body.classList.add('vp-has-tabs');

  // ── 选中那颗小块 ──
  // 换页时它从原来那格滑到新的一格。整页是重新载入的，所以「上一格是哪」得靠
  // sessionStorage 带过来（点的时候记，新页读完就删）。新页先把小块摆在老位置，
  // 下一帧再摆到新位置 —— 看上去就是一路滑过去的。
  var pill = document.createElement('span');
  pill.className = 'vp-tab-pill';
  pill.setAttribute('aria-hidden', 'true');
  nav.insertBefore(pill, nav.firstChild);

  function tabsOf() { return nav.querySelectorAll('.vp-tab'); }
  function activeTab() {
    var list = tabsOf();
    for (var i = 0; i < list.length; i++) if (list[i].classList.contains('on')) return list[i];
    return list[0] || null;
  }
  function placePill(el, animate) {
    if (!el) return;
    if (!animate) {
      nav.classList.add('vp-no-anim');
      pill.style.width = el.offsetWidth + 'px';
      pill.style.height = el.offsetHeight + 'px';
      pill.style.transform = 'translate(' + el.offsetLeft + 'px,' + el.offsetTop + 'px)';
      void pill.offsetWidth;  // 把「这一帧不许动」先落实了
      return;
    }
    nav.classList.remove('vp-no-anim');
    void pill.offsetWidth;    // 让「可以动了」先生效，再改位置，才会真的过渡
    pill.style.width = el.offsetWidth + 'px';
    pill.style.height = el.offsetHeight + 'px';
    pill.style.transform = 'translate(' + el.offsetLeft + 'px,' + el.offsetTop + 'px)';
  }

  var active = activeTab();
  placePill(active, false);

  var rawFrom = null;
  try {
    rawFrom = sessionStorage.getItem('vp-tab-from');
    sessionStorage.removeItem('vp-tab-from');
  } catch (e) {}
  if (rawFrom !== null && rawFrom !== '') {
    var old = tabsOf()[Number(rawFrom)];
    if (old && old !== active) {
      placePill(old, false);
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { placePill(active, true); });
      });
    }
  }

  // 点的时候先把「从哪一格来的」记下，顺便让小块当场滑过去（就算新页慢半拍，
  // 这一下也已经给出反馈了）。导航本身由 page-chrome.js 统一处理（叠化 + 跳）。
  nav.addEventListener('click', function (e) {
    var a = e.target.closest ? e.target.closest('.vp-tab') : null;
    if (!a || a.classList.contains('on')) return;
    var list = tabsOf();
    for (var i = 0; i < list.length; i++) {
      if (list[i] === active) { try { sessionStorage.setItem('vp-tab-from', String(i)); } catch (err) {} break; }
    }
    placePill(a, true);
  }, true);

  window.addEventListener('resize', function () { placePill(activeTab(), false); });

  // 12-10 小满：「仅保留主页和导览卡的液态玻璃，其余还是横线分割」。
  // 除主页外都回到平板样式（去方框、细线分割）；玻璃那边也只认 /home。
  if (path !== '/home' && path.indexOf('/discover') !== 0 && path !== '/moments') document.body.classList.add('vp-flat');

  // 主页留着那个大标题（它是整个东西的名字，下面还挂着心绪和唤醒时间）
  if (path !== '/home') document.body.classList.add('vp-no-hero');

  // 返回键只给二级页面：底栅那五页本来就是平的，没「回去」这回事
  if (!primary && !document.querySelector('[data-back]')) {
    var fallback = here || '/home';
    var back = document.createElement('a');
    back.className = 'vp-back';
    back.setAttribute('data-back', '');
    back.setAttribute('data-no-stars', '');
    back.setAttribute('href', fallback);
    back.setAttribute('aria-label', '\u8fd4\u56de');
    back.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">'
      + '<path d="M14.6 5.4l-6.6 6.6 6.6 6.6 1.5-1.5-5.1-5.1 5.1-5.1z"/></svg>'
      + '<span>\u8fd4\u56de</span>';
    back.addEventListener('click', function (e) {
      // 有来处就退回去；直接打开这一页的（比如从主屏幕）就回所属栅目。
      // 不做淡出（12-10：换页动画在 iOS 上会把底栅画成半截）。
      if (window.history.length > 1) {
        e.preventDefault();
        window.history.back();
      }
    });
    document.body.appendChild(back);
  }
})();`;