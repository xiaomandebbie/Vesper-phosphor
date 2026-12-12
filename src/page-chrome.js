// 几个页面共用的外框：右上角的三条杠菜单，换页、换日期时的星星转场，早晚两张脸，以及那几处活起来的细节。
// 主页、动态页、自定义页、心绪页、日记页、梦境页、小酒馆、小钱包、购物页、收藏页、星星罐，以及转发过来的记忆库（Ombre Brain 管理页）都从这里拿，
// 改一处几个页面一起变。
//
// 菜单分三段：最上面「回到主页」、最下面「自定义」钉住不动，中间那些路径可以滑（一眼看三项）。
// 收藏和星星罐不在菜单里了 —— 从动态页进去就够，菜单里再放一遍只是占地方。
//
// 星星转场：点站内链接时先盖上一层粉色雾面，星星一颗颗闪出来，再跳过去；
// 新页面打开时先盖着，星星再闪几下后淡出。系统开了「减弱动态效果」就只淡入淡出。
// 菜单里的外部页面离开时也走转场；那边不是本项目的页面，所以没有进场动画。
// 没有 JavaScript 时链接照常跳，没有转场。表单提交（留言、点赞）不走转场。
//
// 试过给同页面切换加 3D 翻书感，被打回来了 —— 看着头晕。现在就是星星雾面，不要再加了。
//
// 早晚两张脸：页面底色按长沙真实的日出日落走（见 sun-time.js），不按系统时区切。
// 颜色跑在 HEAD_SCRIPT 里，在 head 里最先执行，所以首屏绘制前就定好了，不会先亮一下再变暗。
// 各页自己 STYLE 里 :root 写死的 --ink 这些值照旧留着，当做没 JavaScript 时的底；
// 有 JavaScript 时行内样式挂在 <html> 上，优先级更高，赢过 :root。
//
// 记忆库那页的菜单是固定在屏幕上的，按住可以拖到别处，免得挡住 Ombre Brain 自己的按钮；拖到哪记在这台设备上。
//
// 类名都带 vp- 前缀：记忆库那页是别人的页面，样式要和它的类名错开。

import { FACE_CSS, FACE_SCRIPT } from './sun-time.js';
// 12-09 小满：页面切换和开屏动画都去掉，这里不再引入（文件留着，想恢复就还原这两行）
const FLOURISH_CSS = '';
const FLOURISH_SCRIPT = '';
const STAR_ENTRY_CSS = '';
const STAR_ENTRY_SCRIPT = '';
import { TABS_CSS, TABS_SCRIPT } from './tabs.js';
// 12-10：浮起来的控件（底栅、返回键、三条杠、加号）换成真的液态玻璃。
import { GLASS_CSS, GLASS_SCRIPT } from './liquid-glass.js';
// 玻璃的参数（折射、模糊、底色…）存在库里，自定义页改；这里负责在首屏绘制前
// 把它们盖到 <html> 上，不盖的话每页会先按默认值亮一下再变。
import { GLASS_HEAD } from './glass-look.js';
// 12-10 深夜：iOS/Safari 没有 backdrop-filter: url()，真折射做不出来 ——
// 这条是 canvas 版：把玻璃底下的内容画下来再掰弯。只给底栅用。
import { LENS_CSS, LENS_SCRIPT } from './glass-lens.js';
import { GL_CSS, GL_SCRIPT } from './glass-gl.js';
import fs from 'fs';
import path from 'path';

const env = (k) => String(process.env[k] ?? '').trim();

// 外部地址只放行 http(s)，填错了就当没填。
// allowPath：也接受 /music 这种同一个域名下的路径（比如 nginx 把 /music 转给另一个程序）
function externalUrl(k, { allowPath = false } = {}) {
  const v = env(k);
  if (allowPath && /^\/(?!\/)[^\s"'<>]*$/.test(v)) return v;
  return /^https?:\/\/[^\s"'<>]+$/i.test(v) ? v : '';
}

function escapeAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// heartbeat 存日记的目录（绝对路径）。填了就有站内日记页 /diary
export function diaryDir() {
  return env('HEARTBEAT_DIARY_DIR');
}

// 小酒馆（Proof）配好了没有。填了 token 文件才有站内页 /bar；判断口径和 proof.js 一致
export function barEnabled() {
  return Boolean(env('PROOF_AGENT_TOKEN_FILE'));
}

// 音乐播放器配好了没有。判断口径和 music-proxy.js 的 musicPlayerBase() 一致：
// 填了 MUSIC_PLAYER_URL 就有站内页 /music/。
// 以前这里只看 NAV_MUSIC_URL，于是播放器配着、/music/ 转发正常、悬浮窗能开，
// 菜单里却写着灰色「没配置」——两个变量说两种话，和 Proof 那两个 TTL 是同一类坑。
export function musicEnabled() {
  const raw = env('MUSIC_PLAYER_URL');
  if (!raw || /^(off|0|false|no)$/i.test(raw)) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// 小游戏（WORKKK）配好了没有。判断口径和 game-page.js 一致：
// 填了 WORKKK_PAGE_URL（它的监控大屏在本机的地址），菜单里那一项才能点。
export function workkkEnabled() {
  const raw = env('WORKKK_PAGE_URL');
  if (!raw || /^(off|0|false|no)$/i.test(raw)) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// Ombre Brain 管理页在本机的地址，vesper 把它转发到 /memory/。
// 没填 OMBRE_DASHBOARD_URL 就用 OMBRE_BRAIN_URL 的地址（只取协议、主机和端口，去掉 /mcp）；填 off 不转发
export function ombreDashboardBase() {
  const explicit = env('OMBRE_DASHBOARD_URL');
  if (/^(off|0|false|no)$/i.test(explicit)) return '';
  const raw = explicit || env('OMBRE_BRAIN_URL');
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return explicit ? `${u.origin}${u.pathname.replace(/\/+$/, '')}` : u.origin;
  } catch {
    return '';
  }
}

// 共读书架配好了没有。判断口径和 books-page.js 的 booksUiDir() 一致：
// 填了 BOOKS_UI_DIR、而且那个目录里真有 index.html，才有站内页 /books。
export function booksEnabled() {
  const raw = env('BOOKS_UI_DIR');
  if (!raw || /^(off|0|false|no)$/i.test(raw)) return false;
  try {
    return fs.existsSync(path.join(raw, 'index.html'));
  } catch {
    return false;
  }
}

// 菜单入口，分三段：top 钉在最上面，scroll 可以滑，bottom 钉在最下面。
// 动态、梦境、心绪、小钱包、购物都是 vesper 自己的页面，直接写路径，不用配。
// 日记、记忆库优先用站内页面；没配站内页面时可以用 NAV_DIARY_URL / NAV_MEMORY_URL 跳外部地址，
// 都没配就显示成灰色「没配置」。
// 论坛是给人看的网页（比如 Lutopia 社区首页），填 NAV_FORUM_URL 才能点；和 TA 自己连论坛用的 LUTOPIA_MCP_URL 无关。
// 音乐和日记、记忆库一样，先看真实能力：配了 MUSIC_PLAYER_URL 就指站内 /music/（见 music-proxy.js）。
// 没走转发时才用 NAV_MUSIC_URL，同域名下的路径或完整地址都行。
// 小酒馆排在音乐下面（小满定的位置）：配了 Proof 才能点，没配是灰色「没配置」。
// 购物排在小钱包后面：那两页说的是同一件事的两头（账和东西）。
// 购物页不需要配任何东西就能看：没配本机的手时心愿单照样记，只是不能真去买（见 shopping.js）
// 台灯配好了没有。判断口径和 light-proxy.js 的 lightPageBase() 一致：
// 配了 LIGHT_MCP_URL（或单独的 LIGHT_PAGE_URL）就有站内页 /lamp。
// 两个地方各说一套的话，就是音乐那个坏毛病：转发正常，菜单里却写着「没配置」。
export function lightPageEnabled() {
  const explicit = env('LIGHT_PAGE_URL');
  if (/^(off|0|false|no)$/i.test(explicit)) return false;
  const raw = explicit || env('LIGHT_MCP_URL');
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function navGroups() {
  const diary = diaryDir()
    ? { href: '/diary', label: '日记' }
    : { href: externalUrl('NAV_DIARY_URL'), label: '日记', external: true, note: '没配置' };
  const memory = ombreDashboardBase()
    ? { href: '/memory/', label: '记忆库' }
    : { href: externalUrl('NAV_MEMORY_URL'), label: '记忆库', external: true, note: '没配置' };
  const music = musicEnabled()
    ? { href: '/music/', label: '音乐', noStars: true }
    : { href: externalUrl('NAV_MUSIC_URL', { allowPath: true }), label: '音乐', external: true, note: '没配置' };
  // 共读书架：/books 是我们自己的页面，但里面托的是 NEST 书架 UI（别人的排版），
  // 不跑 HEAD_SCRIPT，所以和 /music/ 同理挂 noStars——进场动画的记号留着没人清，
  // 会在之后打开的页面上乱闪一次
  const books = booksEnabled()
    ? { href: '/books', label: '共读', noStars: true }
    : { href: '', label: '共读', note: '没配置' };
  const bar = barEnabled()
    ? { href: '/bar', label: '小酒馆' }
    : { href: '', label: '小酒馆', note: '没配置' };
  return {
    top: [{ href: '/home', label: '回到主页' }],
    scroll: [
      { href: '/moments', label: '动态' },
      diary,
      // 台灯排在日记后面（小满定的位置）。配了灯才能点，没配是灰色「没配置」。
      // noStars：那页是转发过来的，不跑 HEAD_SCRIPT，不该留进场动画的记号。
      lightPageEnabled()
        ? { href: '/lamp', label: '台灯', noStars: true }
        : { href: '', label: '台灯', note: '没配置' },
      { href: '/dreams', label: '梦境' },
      music,
      books,
      bar,
      { href: '/drives', label: '心绪' },
      memory,
      workkkEnabled()
        ? { href: '/games', label: '小游戏' }
        : { href: '', label: '小游戏', note: '没配置' },
      { href: '/wallet', label: '小钱包' },
      { href: '/shopping', label: '购物' },
      { href: '/logs', label: '后台日志' },
      { href: externalUrl('NAV_FORUM_URL'), label: '论坛', external: true, note: '没配置' },
    ],
    bottom: [{ href: '/moments/profile', label: '自定义' }],
  };
}

// 右上角三条杠。<details> 本身就能展开收起，没有 JavaScript 也能用。
// fixed：固定在屏幕上、可以拖动，给记忆库那种不是我们自己排版的页面用
export function renderMenu(current, { fixed = false } = {}) {
  const renderItem = (item) => {
    if (!item.href) {
      return `<li><span class="vp-menu-soon" aria-disabled="true">${item.label}<small>${item.note || '还没做'}</small></span></li>`;
    }
    const here = !item.external && item.href === current;
    let attrs = item.external ? ' data-stars rel="noopener"' : here ? ' aria-current="page"' : '';
    // 站内但不是我们自己排版的页面（/music/ 是转发过来的播放器）：别留进场动画的记号。
    // 那边不跑 HEAD_SCRIPT，记号没人清，会在之后打开的页面上乱闪一次
    if (item.noStars) attrs += ' data-no-stars';
    return `<li><a href="${escapeAttr(item.href)}"${attrs}>${item.label}</a></li>`;
  };
  const g = navGroups();
  const list = (items, cls) => `<ul class="${cls}">${items.map(renderItem).join('')}</ul>`;
  const hint = fixed ? ' title="点开是菜单，按住可以拖到别处"' : '';
  return `<details class="vp-menu${fixed ? ' vp-menu-fixed' : ''}" data-menu>
    <summary class="vp-menu-btn" aria-label="菜单"${hint}><span class="vp-bars" aria-hidden="true"><i></i><i></i><i></i></span></summary>
    <nav class="vp-menu-panel" aria-label="页面">${list(g.top, 'vp-menu-pin')}${list(g.scroll, 'vp-menu-scroll')}${list(g.bottom, 'vp-menu-pin')}</nav>
  </details>`;
}

// 放在 <head> 里最先跑：
//   1. 把上一版留下的「星星转场」记号清掉（12-09 那套已经关掉，但记号还在
//      sessionStorage 里的话，head 会加 vp-stars-in，body::after 就是一层灰，
//      1.6 秒才淡出去 —— 每次换页都白盖一下，看着就是「卡」）；
//   2. 记下这次是从哪个方向进来的（导览换页 → 滑动用），顺手把记号吃掉；
//   3. 按长沙的日出日落把当下该用的颜色定下来（见 sun-time.js）。
//      要在首屏绘制前做完，所以跑在这里，不在 </body> 前。
// 12-10 小满：「进入自定义有动画，删掉动画」→ 后来是「切换页面就像卡死」。
// 换页动画整套拿掉了：点链接直接跳，什么都不动。
export const HEAD_SCRIPT =
  "try{sessionStorage.removeItem('vp-stars')}catch(e){}" +
  "try{sessionStorage.removeItem('vp-nav')}catch(e){}" +
  FACE_SCRIPT +
  GLASS_HEAD;

// 四张脸要追着改的页面元素。各页 STYLE 里这些颜色是写死的，这里排在它们后面盖过去。
const FACE_PATCH_CSS = `
  /* 标题：苹方超细 + 大字距。
     之前是宋体 700 + 0.35em，粗、紧、端正、居中四个规整叠在一起，所以死沉。
     苹方是系统字体，一定在；行楷、魏碑这些本机没装就会退回宋体，所以没用。
     字重、字距、行高得一起改 —— 只换字体名还是那个骸架。
     字距给最后一个字也加了右边距，用 padding-left 把居中找回来。 */
  .title { font-family: var(--vp-font-serif);
    font-weight: 200; font-size: 34px; letter-spacing: 0.62em; padding-left: 0.62em; line-height: 1.3; }
  .title.title-sm { font-size: 24px; letter-spacing: 0.42em; padding-left: 0.42em; }
  /* 副标跟着疏开一点，和标题的留白对得上 */
  .subtitle { letter-spacing: 0.3em; }

  /* 标题的文字渐变：白天是紫→瑰→金，夜里换成浅紫→粉→淡金，不然深底上的深紫字认不出来 */
  @supports ((-webkit-background-clip: text) or (background-clip: text)) {
    .title { background: linear-gradient(100deg, var(--t1) 0%, var(--t2) 52%, var(--t3) 100%);
      -webkit-background-clip: text; background-clip: text; color: transparent; }
  }
  /* 星星转场的雾面：白天粉色，入夜换成深紫，不然天黑了点个链接闪一屏粉 */
  html[data-face="night"] .vp-veil, html[data-face="night"].vp-stars-in body::after,
  html[data-face="dusk"] .vp-veil, html[data-face="dusk"].vp-stars-in body::after {
    background: linear-gradient(160deg, var(--bg1) 0%, var(--bg2) 55%, var(--bg3) 100%); }
  html[data-face="night"] .vp-veil::before, html[data-face="dusk"] .vp-veil::before {
    background:
      radial-gradient(40% 35% at 25% 30%, rgba(255, 255, 255, 0.16), transparent 70%),
      radial-gradient(35% 30% at 75% 65%, rgba(181, 181, 181, 0.22), transparent 70%),
      radial-gradient(30% 25% at 60% 20%, rgba(187, 187, 187, 0.2), transparent 70%); }
  html[data-face="night"] .vp-menu-soon, html[data-face="dusk"] .vp-menu-soon { color: var(--muted); }
  html[data-face="night"] .vp-menu-soon small, html[data-face="dusk"] .vp-menu-soon small { color: var(--muted); }
  html[data-face="night"] .vp-menu-fixed .vp-menu-btn, html[data-face="dusk"] .vp-menu-fixed .vp-menu-btn {
    background: var(--card); }
`;

export const CHROME_CSS = `
  /* 12-11 小满：「改成衬线体」。
     一个变量管全站：正文字体走这个栈。iOS 上第一条 Songti SC 一定在，
     Windows/安卓没装就依次退到思源宋体、SimSun，最后是一般的 serif。
     底栏/菜单那种小字也用它（不然一页里两种字体，看着拼贴）。 */
  :root {
    --vp-font-serif: "Songti SC", "STSong", "Source Han Serif SC", "Noto Serif CJK SC",
      "Noto Serif SC", SimSun, Georgia, "Times New Roman", serif;
  }
  body { font-family: var(--vp-font-serif); }
  /* 宽度跟着屏幕走，不跟着内容走：自定义页拖动滑杆时整页会被横向拖到屏幕外
     （12-10 小满：「随便拖动一下会滑到界外」）。横向溢出直接关死，
     再关掉 iOS 的文字自动放大，输入框聚焦时整页不会再「变大一点」。 */
  html, body { max-width: 100%; overflow-x: hidden; overscroll-behavior-x: none;
    -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
  /* iPhone 的刘海和 home 条：所有页面都开了 viewport-fit=cover，
     内容统一躲开这两块（不躲的话顶部会被刘海咬、底部会被导览压）。
     固定的底栅/返回键各自再按 env 让一次，见 tabs.js。 */
  body { padding-top: env(safe-area-inset-top, 0px); padding-bottom: env(safe-area-inset-bottom, 0px);
    /* 只让上下滑：iOS 上「随便拖一下整页跑到屏幕外」是捏合/横向拖出来的，
       这里把横向拖动和缩放关掉（页面本来就该整屏宽）。 */
    touch-action: pan-y; }
  /* 任何东西都不许把版心撑宽 */
  img, video, canvas, iframe, svg { max-width: 100%; }
  main { position: relative; max-width: 100%; }
  /* 右上角三条杠，展开后三条变成一个叉。字体、间距都写死，不吃所在页面的样式 */
  .vp-menu, .vp-menu * { box-sizing: border-box; font-family: var(--vp-font-serif);
    letter-spacing: normal; text-transform: none; line-height: 1.4; }
  .vp-menu { position: absolute; top: 14px; right: 12px; z-index: 20; margin: 0; padding: 0; }
  .vp-menu.vp-menu-fixed { position: fixed; top: 10px; right: 10px; z-index: 9990; }
  .vp-menu-btn { list-style: none; display: flex; align-items: center; justify-content: center; width: 44px; height: 44px;
    margin: 0; padding: 0; border-radius: 12px; cursor: pointer; color: #4d4d4d; }
  .vp-menu-btn::-webkit-details-marker { display: none; }
  .vp-menu-btn::marker { content: ''; }
  .vp-menu-fixed .vp-menu-btn { background: rgba(253, 253, 253, 0.94); box-shadow: 0 2px 10px rgba(39, 39, 39, 0.16);
    touch-action: none; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
  .vp-menu-fixed.vp-dragging .vp-menu-btn { cursor: grabbing; box-shadow: 0 6px 18px rgba(39, 39, 39, 0.28); }
  .vp-menu-btn:active { background: rgba(77, 77, 77, 0.08); }
  .vp-bars { display: grid; gap: 4px; width: 20px; }
  .vp-bars i { display: block; height: 2px; border-radius: 1px; background: currentColor; transition: transform 0.25s ease, opacity 0.2s ease; }
  .vp-menu[open] .vp-bars i:nth-child(1) { transform: translateY(6px) rotate(45deg); }
  .vp-menu[open] .vp-bars i:nth-child(2) { opacity: 0; }
  .vp-menu[open] .vp-bars i:nth-child(3) { transform: translateY(-6px) rotate(-45deg); }
  .vp-menu-panel { position: absolute; right: 0; top: 48px; min-width: 10em; padding: 6px; background: #fdfdfd;
    border: 1px solid #e2e2e2; border-radius: 14px; box-shadow: 0 8px 24px rgba(39, 39, 39, 0.16);
    animation: vp-menu-in 0.2s ease-out; transform-origin: top right; }
  /* 菜单被拖到左半边就往右展开，拖到下半边就往上展开，免得跑出屏幕 */
  .vp-menu.vp-menu-left .vp-menu-panel { right: auto; left: 0; transform-origin: top left; }
  .vp-menu.vp-menu-up .vp-menu-panel { top: auto; bottom: 48px; transform-origin: bottom right; }
  .vp-menu.vp-menu-up.vp-menu-left .vp-menu-panel { transform-origin: bottom left; }
  .vp-menu-panel ul { list-style: none; margin: 0; padding: 0; }
  .vp-menu-panel li { margin: 0; padding: 0; list-style: none; }
  /* 中间那段只露三项，剩下的滑着看。两条细线把钉住的头尾分开 */
  .vp-menu-scroll { max-height: 132px; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch;
    margin: 4px 0; padding: 4px 0; border-top: 1px solid #e9e9e9; border-bottom: 1px solid #e9e9e9; }
  .vp-menu-scroll::-webkit-scrollbar { width: 3px; }
  .vp-menu-scroll::-webkit-scrollbar-thumb { background: #d6d6d6; border-radius: 3px; }
  .vp-menu-panel a, .vp-menu-soon { display: flex; align-items: center; min-height: 44px; padding: 0 14px; border-radius: 10px;
    font-size: 15px; font-weight: 400; white-space: nowrap; }
  .vp-menu-panel a { color: #252525; text-decoration: none; background: none; }
  .vp-menu-panel a:hover, .vp-menu-panel a:focus-visible { background: #f0f0f0; }
  .vp-menu-panel a[aria-current="page"] { color: #4d4d4d; font-weight: 600; }
  .vp-menu-panel a[aria-current="page"]::before { content: '✦'; margin-right: 6px; font-size: 12px; color: #818181; }
  .vp-menu-soon { justify-content: space-between; gap: 12px; color: #868686; cursor: default; }
  .vp-menu-soon small { font-size: 11px; color: #9b9b9b; }
  .vp-menu-btn:focus-visible, .vp-menu-panel a:focus-visible { outline: 2px solid #4d4d4d; outline-offset: 2px; }
  @keyframes vp-menu-in { from { opacity: 0; transform: translateY(-4px) scale(0.96); } to { opacity: 1; transform: none; } }

  /* ── 换页：不淡了 ──
     12-10 小满：「切换页面就像卡死」（iPhone 截图里底栏只剩半截、还压着上一页的返回键）。
     叠化是在 body 上做 opacity 动画，iOS 上 fixed 的底栅跟着重绘，换页那一下会出这种
     半截残影。直接切，什么都不动：快，也不会花。 */
  /* 星星转场 */
  html.vp-stars-in body::after { content: ''; position: fixed; inset: 0; z-index: 99998; pointer-events: none;
    background: linear-gradient(160deg, #ebebeb 0%, #dddddd 55%, #e9e9e9 100%);
    animation: vp-cover-out 0.4s ease 1.6s forwards; }
  @keyframes vp-cover-out { to { opacity: 0; visibility: hidden; } }
  .vp-veil { position: fixed; inset: 0; z-index: 99999; overflow: hidden; pointer-events: none; opacity: 0;
    background: linear-gradient(160deg, #ebebeb 0%, #dddddd 55%, #e9e9e9 100%); transition: opacity 0.35s ease; }
  .vp-veil.on { opacity: 1; pointer-events: auto; }
  .vp-veil.instant { transition: none; }
  .vp-veil::before { content: ''; position: absolute; inset: -20%;
    background:
      radial-gradient(40% 35% at 25% 30%, rgba(255, 255, 255, 0.75), transparent 70%),
      radial-gradient(35% 30% at 75% 65%, rgba(207, 207, 207, 0.7), transparent 70%),
      radial-gradient(30% 25% at 60% 20%, rgba(240, 240, 240, 0.8), transparent 70%);
    animation: vp-veil-drift 2s ease-in-out forwards; }

  /* 转场的画面（小满给的三个动效）。用 CSS 背景图当底、video 盖上去：
     视频取不到就剩那张图，不会白屏——这是上次 /app 白屏的教训。
     三个随机：靠 nth-child 做不到随机，所以用 animation-delay 错开同时放三层，
     只显示其中一层（opacity 由 JS 之外的 :nth-of-type 配合 --pick 决定）。
     实际做法更简单：JS 在建 veil 时挑一个，写进 --pick。*/
  .vp-veil { background-color: #14101a; }
  .vp-veil-media { position: absolute; inset: 0; width: 100%; height: 100%;
    object-fit: cover; display: block; z-index: 0; }
  .vp-veil-media.vp-veil-img { z-index: 0; }
  .vp-veil-media.vp-veil-vid { z-index: 1; }
  .vp-veil::before { z-index: 2; }
  .vp-tstar { z-index: 3; }
  @keyframes vp-veil-drift { from { transform: none; } to { transform: translate3d(-3%, 2%, 0) scale(1.06); } }
  .vp-tstar { position: absolute; z-index: 1; width: var(--s); height: var(--s); color: #d4d4d4; opacity: 0;
    filter: drop-shadow(0 0 6px rgba(212, 212, 212, 0.65)); animation: vp-tstar 1.1s ease-in-out var(--d) forwards; }
  .vp-tstar svg { display: block; width: 100%; height: 100%; }
  @keyframes vp-tstar {
    0% { opacity: 0; transform: scale(0.3) rotate(-20deg); }
    40% { opacity: 1; transform: scale(1) rotate(0deg); }
    100% { opacity: 0; transform: scale(0.6) rotate(15deg); }
  }
  @media (prefers-reduced-motion: reduce) {
    .vp-veil::before, .vp-menu-panel { animation: none; }
    .vp-bars i { transition: none; }
  }
${FACE_CSS}${FACE_PATCH_CSS}${FLOURISH_CSS}${STAR_ENTRY_CSS}${TABS_CSS}${GLASS_CSS}${LENS_CSS}${GL_CSS}`;

// 放在 </body> 前：铺上夜空的星星层，菜单点外面收起，站内链接和菜单里的外部页面走星星转场，固定的菜单可以拖
import { PWA_SCRIPT } from './pwa.js';

export const CHROME_SCRIPT = `(function () {
  var KEY = 'vp-stars';
  var SVG = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.5l2.6 6.1 6.6.6-5 4.4 1.5 6.5L12 16.7 6.3 20.1l1.5-6.5-5-4.4 6.6-.6z"/></svg>';
  var root = document.documentElement;
  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // 壁纸层：一张 fixed 的图，五个页面同一个大小、滚动时不动（贴在 <html> 下，
  // 所以 body 的 padding 也影响不到它）。图本身来自 --vp-lg-bg。
  if (!document.querySelector('.vp-wallpaper')) {
    var wall = document.createElement('div');
    wall.className = 'vp-wallpaper';
    wall.setAttribute('aria-hidden', 'true');
    document.documentElement.insertBefore(wall, document.body);
  }

  // 夜空的星星层：白天 --star 是 0，整层透明；入夜浮上来，在最上面。不挡点击
  if (!document.querySelector('.sky')) {
    var sky = document.createElement('div');
    sky.className = 'sky';
    sky.setAttribute('aria-hidden', 'true');
    document.body.insertBefore(sky, document.body.firstChild);
  }

  document.addEventListener('click', function (e) {
    document.querySelectorAll('[data-menu][open]').forEach(function (m) {
      if (!m.contains(e.target)) m.removeAttribute('open');
    });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('[data-menu][open]').forEach(function (m) {
      m.removeAttribute('open');
      var s = m.querySelector('summary');
      if (s) s.focus();
    });
  });

  // 固定在屏幕上的菜单（记忆库那页）：按住拖开，松手记住位置；轻点还是开关菜单
  var fixed = document.querySelector('.vp-menu-fixed');
  var handle = fixed && fixed.querySelector('summary');
  if (fixed && handle) {
    var POS_KEY = 'vp-menu-pos';
    var pos = null;
    var place = function (x, y) {
      var w = handle.offsetWidth || 44, h = handle.offsetHeight || 44;
      x = Math.min(Math.max(4, x), Math.max(4, window.innerWidth - w - 4));
      y = Math.min(Math.max(4, y), Math.max(4, window.innerHeight - h - 4));
      pos = { x: x, y: y };
      fixed.style.left = x + 'px';
      fixed.style.top = y + 'px';
      fixed.style.right = 'auto';
      fixed.classList.toggle('vp-menu-left', x + w / 2 < window.innerWidth / 2);
      fixed.classList.toggle('vp-menu-up', y + h / 2 > window.innerHeight / 2);
    };
    try {
      var saved = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
      if (saved && isFinite(saved.x) && isFinite(saved.y)) place(Number(saved.x), Number(saved.y));
    } catch (err) {}
    // 转屏、窗口变小时拉回屏幕里
    window.addEventListener('resize', function () { if (pos) place(pos.x, pos.y); });

    var drag = null, dragged = false;
    handle.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      var r = fixed.getBoundingClientRect();
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top };
      dragged = false;
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    });
    handle.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      // 挪不到 6 像素算点按，不算拖
      if (!dragged && Math.abs(dx) + Math.abs(dy) < 6) return;
      if (!dragged) { dragged = true; fixed.removeAttribute('open'); fixed.classList.add('vp-dragging'); }
      e.preventDefault();
      place(drag.ox + dx, drag.oy + dy);
    });
    var stop = function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      fixed.classList.remove('vp-dragging');
      if (dragged && pos) { try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch (err) {} }
    };
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
    // 拖完松手时浏览器还会补一次点击，别让它把菜单打开
    handle.addEventListener('click', function (e) {
      if (dragged) { e.preventDefault(); dragged = false; }
    }, true);
  }

  function veil(count, step) {
    // 12-09 小满：切换动画不要了。留个空壳，调用方不用改。
    var v = document.createElement('div');
    v.className = 'vp-veil instant';
    v.setAttribute('aria-hidden', 'true');
    v.style.display = 'none';
    return v;
  }

  function veilOld(count, step) {
    var v = document.createElement('div');
    v.className = 'vp-veil';
    v.setAttribute('aria-hidden', 'true');
    // 三个转场动效随机一个。图先铺上，视频盖在图上；视频起不来就剩图
    // 离场时挑一个记进 sessionStorage，进场那层读同一个 ——
    // 不然离场 t31、进场 t30，一次换页看见两张不同的画
    var pick;
    try { pick = sessionStorage.getItem('vp-pick'); } catch (e) {}
    if (!pick) {
      pick = ['30', '31', '32'][Math.floor(Math.random() * 3)];
      try { sessionStorage.setItem('vp-pick', pick); } catch (e) {}
    }
    var bg = document.createElement('img');
    bg.className = 'vp-veil-media vp-veil-img';
    bg.src = '/motion/p' + pick + '.jpg';
    bg.alt = '';
    v.appendChild(bg);
    if (!reduce) {
      var vid = document.createElement('video');
      vid.className = 'vp-veil-media vp-veil-vid';
      vid.muted = true;
      vid.setAttribute('muted', '');
      vid.setAttribute('playsinline', '');
      vid.setAttribute('webkit-playsinline', '');
      vid.setAttribute('autoplay', '');
      vid.setAttribute('loop', '');
      vid.setAttribute('preload', 'auto');
      vid.src = '/motion/t' + pick + '.webm';
      vid.addEventListener('error', function () { if (vid.parentNode) vid.remove(); });
      v.appendChild(vid);
      try { var pr = vid.play(); if (pr && pr.catch) pr.catch(function () {}); } catch (e) {}
    }
    for (var i = 0; i < count; i++) {
      var s = document.createElement('span');
      s.className = 'vp-tstar';
      s.innerHTML = SVG;
      s.style.setProperty('--s', (12 + Math.random() * 22) + 'px');
      s.style.setProperty('--d', (i * step + Math.random() * 0.05) + 's');
      s.style.left = (6 + Math.random() * 86) + '%';
      s.style.top = (8 + Math.random() * 80) + '%';
      v.appendChild(s);
    }
    document.body.appendChild(v);
    return v;
  }

  // 进场：盖着的那层换成带星星的雾面，闪几下再淡出
  // 12-09：转场关掉，这里永远不进（想恢复就还原这一行）
  if (false && root.classList.contains('vp-stars-in')) {
    try { sessionStorage.removeItem(KEY); } catch (err) {}
    var arrive = veil(reduce ? 0 : 6, 0.08);
    arrive.classList.add('instant', 'on');
    root.classList.remove('vp-stars-in');
    void arrive.offsetWidth;
    arrive.classList.remove('instant');
    // 等视频放完再淡出，没视频就按时间走。
    // 原来写死 650ms，和离场的 2s 不配套，所以画面总像被截断
    var left = false;
    function leaveArrive() {
      if (left) return;
      left = true;
      try { sessionStorage.removeItem('vp-pick'); } catch (e) {}
      arrive.classList.remove('on');
      setTimeout(function () { arrive.remove(); }, 400);
    }
    var av = arrive.querySelector('video');
    if (av && !reduce) {
      av.removeAttribute('loop');
      av.addEventListener('ended', leaveArrive);
      setTimeout(leaveArrive, 4600);
    } else {
      setTimeout(leaveArrive, reduce ? 60 : 650);
    }
  }

  // 离场：直接跳，什么都不做。
  // 12-09 那版在这里 setTimeout 了 2000ms，还留了 vp-stars 记号（新页盖一层灰
  // 1.6 秒）；12-10 又试过 body 淡出 → 停在 iOS 上会把 fixed 的底栅画成半截。
  // 现在一律直接跳：快，也不会花。
  var leaving = false;
  function go(url) {
    // 直接跳：不淡出、不等。iOS 上 body 一淡，fixed 的底栅会重绘出半截残影。
    location.href = url.href;
  }

  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || a.target || a.hasAttribute('download')) return;
    var raw = a.getAttribute('href') || '';
    if (raw.charAt(0) === '#') return;
    var url;
    try { url = new URL(a.href, location.href); } catch (err) { return; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
    var same = url.origin === location.origin;
    if (!same) {
      // 站外（菜单里那些带 data-stars 的页面）：照常跳，不叠化
      if (!a.hasAttribute('data-stars')) return;
      e.preventDefault();
      location.href = url.href;
      return;
    }
    if (url.pathname === location.pathname && url.search === location.search) return;
    if (leaving) return;
    e.preventDefault();
    leaving = true;
    go(url);
  });

  // 从后退缓存回来时把盖着的东西清掉
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    leaving = false;
    root.classList.remove('vp-stars-in');
    try { sessionStorage.removeItem(KEY); } catch (err) {}
    document.querySelectorAll('.vp-veil').forEach(function (v) { v.remove(); });
  });
})();
${FLOURISH_SCRIPT}
${STAR_ENTRY_SCRIPT}
${PWA_SCRIPT}
${TABS_SCRIPT}
${GLASS_SCRIPT}
${LENS_SCRIPT}
${GL_SCRIPT}`;
