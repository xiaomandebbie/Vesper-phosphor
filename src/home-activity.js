// 主页下半部分那些动作卡。
//
// ── 2026-12-10 重做（小满）──
//
//   · 一律按天看：默认今天，0 点换天；要别的日子从「选择日期」进
//   · 一页 20 张**卡**（叠起来的一摞算一张，不是按行动条数算）
//   · 页码写成「< 1/3 >」，左右箭头翻页
//   · 同一个服务器、时间挨着的行动叠成一摞，摞上标出有几张
//   · 没点开过的卡右上角一颗灰星，点开就没了；「一键已读」全清
//
// 渲染时机：一天的行数有限（几十到几百），一次读完在内存里分组，
// 只把当前这一页拼成 HTML；卡片再靠 content-visibility 让浏览器跳过屏外排版。

import db from './state.js';
import { tidyActivityContent, tidyActivityDetail } from './actions/activity.js';

const PER_PAGE = 20; // 一页 20 张卡
const STACK_GAP_MS = 20 * 60 * 1000; // 同一个服务器，相邻两张隔多久还算同一段

const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 行动卡的正文是「MM-DD HH:mm\n做了什么」
function splitCard(raw) {
  const text = tidyActivityContent(raw);
  const nl = text.indexOf('\n');
  if (nl < 0) return { when: '', body: text.trim() };
  return { when: text.slice(0, nl).trim(), body: text.slice(nl + 1).trim() };
}

// 这张卡是哪个服务器干的
export function serverOf(content) {
  const s = String(content ?? '');
  // 锈潮那座岛的地方名也算锈潮——「走到了萤河森林·林间小径」是他的地图，不是别处
  if (/锈潮|xiuchao|星落村|萤河|林间小径|萤光谷|锈潮镇/i.test(s)) return { key: 'xiuchao', name: '锈潮' };
  if (/Leto|小岛/i.test(s)) return { key: 'leto', name: 'Leto' };
  if (/Lutopia|论坛/i.test(s)) return { key: 'lutopia', name: '论坛' };
  if (/记忆库|存入了一条记忆|Ombre|OB /i.test(s)) return { key: 'ombre', name: 'Ombre' };
  if (/小酒馆|自斟|调了一杯/i.test(s)) return { key: 'proof', name: '小酒馆' };
  if (/花园/i.test(s)) return { key: 'garden', name: '花园' };
  if (/星星罐|摇了摇/i.test(s)) return { key: 'jar', name: '星星罐' };
  if (/钱包/i.test(s)) return { key: 'wallet', name: '钱包' };
  if (/上班|workkk|互联网精力|写了一段代码|捧了个?bug|买了杯咖啡|今日进度/i.test(s)) {
    return { key: 'workkk', name: '上班' };
  }
  if (/共读|书架|读到第|《/i.test(s)) return { key: 'books', name: '书架' };
  // 歌、歌词、批注本都算点歌台——「在一首歌的批注本里写了一笔」以前被当成别的服务器了
  if (/在听什么|搜了搜歌|点了一首歌|歌词|歌单|网易云|点歌台|认真听了|批注本|一首歌/i.test(s)) {
    return { key: 'music', name: '听歌' };
  }
  // 台灯（12-10 补）：light 工具写出来的话全带「灯」
  if (/台灯|灯|米家|亮度|色温/i.test(s)) return { key: 'light', name: '台灯' };
  // Galatea：棋桌、桌上聊天
  if (/Galatea|galatea|棋桌|牌局|桌上聊天/i.test(s)) return { key: 'galatea', name: 'Galatea' };
  // 页面上新接的 MCP：「……用了 xxx 的 yyy」——按 server 名归堆，不用再一条条加
  const used = /用了\s*([A-Za-z][A-Za-z0-9_-]{1,20})\s*的/.exec(s);
  if (used) return { key: `srv:${used[1].toLowerCase()}`, name: used[1] };
  const m = /在\s*([^\s，。、]{2,12})/.exec(s);
  if (m) return { key: `srv:${m[1]}`, name: m[1] };
  return { key: 'other', name: '' };
}

// 同一个服务器、时间挨着的，归成一摞
// 同一个服务器的归成一摞。
// 12-10 修：原来只认「相邻两张」，可是一次醒来的顺序常常是
//   论坛 → 上班 → 论坛 → 上班 …
// 交错的就会被拆成好几摞（12:44 那次就是）。现在改成：
// 只要同一个服务器、和这一摞最新那张隔不超过 20 分钟，就并进去，
// 中间夹着别的服务器也没关系。各摞仍按「最新那张」的时间排序。
const MAX_STACK = 10;

function intoStacks(rows) {
  const groups = [];
  for (const m of rows) {
    const info = serverOf(m.content);
    let target = null;
    for (let i = groups.length - 1; i >= 0; i -= 1) {
      const g = groups[i];
      if (g.key !== info.key) continue;
      if (g[0].ts - m.ts > STACK_GAP_MS) break; // 更早的摞只会更久远
      target = g;
      break;
    }
    if (target && info.key !== 'other' && target.length < MAX_STACK) {
      target.push(m);
      continue;
    }
    const arr = [m];
    arr.key = info.key;
    arr.name = info.name;
    groups.push(arr);
  }
  // 摞按最新一条的时间排（最近做的在最上面）
  groups.sort((a, b) => b[0].ts - a[0].ts);
  return groups;
}

const STAR =
  '<svg viewBox="0 0 24 24" aria-hidden="true">' +
  '<path d="M12 4.2c.5 2.4 1.8 3.7 4.2 4.2-2.4.5-3.7 1.8-4.2 4.2-.5-2.4-1.8-3.7-4.2-4.2 2.4-.5 3.7-1.8 4.2-4.2z"/>' +
  '<path d="M18.4 14.2c.3 1.3 1 2 2.3 2.3-1.3.3-2 1-2.3 2.3-.3-1.3-1-2-2.3-2.3 1.3-.3 2-1 2.3-2.3z"/></svg>';

// 一摞的角标：看得出有几张（12-10 小满：不然会漏）
// 一摞的点：几张就几个点，滑到哪张哪个点亮，放右上角（12-10 小满）
function stackDots(n, active) {
  let out = '';
  for (let i = 0; i < n; i += 1) out += `<i class="act-dot${i === active ? ' on' : ''}"></i>`;
  return `<span class="act-dots" data-act-dots aria-hidden="true">${out}</span>`;
}

function cardInner(m, stackSize, dotIndex) {
  const { when, body } = splitCard(m.content);
  const detail = tidyActivityDetail(m.detail);
  const unread = `<i class="act-unread" aria-hidden="true">${STAR}</i>`;
  const dots = stackSize > 1 ? stackDots(stackSize, dotIndex || 0) : '';
  const head =
    `<span class="act-when">${escapeHtml(when)}</span>` +
    `<span class="act-body">${escapeHtml(body)}</span>`;
  const inner = detail
    ? `<details class="act-fold" data-act-fold>
        <summary>${dots}${unread}${head}<i class="act-more" aria-hidden="true">\u203a</i></summary>
        <div class="act-detail">${escapeHtml(detail)}</div>
      </details>`
    : `<div class="act-plain">${dots}${unread}${head}</div>`;
  return `<article class="act${stackSize > 1 ? ' act-item' : ''}" data-act-card="${m.id}">${inner}</article>`;
}

// 一摞：横向滑，一屏一张，角标写着有几张
function renderStack(items) {
  if (items.length === 1) return cardInner(items[0], 1, 0);
  const ordered = [...items].reverse();
  // 一屏一张，右上角一排点表示这一摞有几张；一开始停在最新那张
  return `<section class="act-stack" data-act-stack aria-label="同一件事的 ${ordered.length} 条">
    <div class="act-vp" data-act-vp>${ordered
      .map((m, i) => cardInner(m, ordered.length, i))
      .join('')}</div>
  </section>`;
}

function ymd(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dayRange(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) {
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    return { key: ymd(now), from, to: from + 86400000 };
  }
  const from = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return { key: day, from, to: from + 86400000 };
}

// page 从 1 开始；day 可选
export function renderActivityStrip(page = 1, day = '') {
  const range = dayRange(day);
  let rows = [];
  try {
    rows = stmt(
      "SELECT id, ts, content, detail FROM moments WHERE kind = 'activity' AND ts >= ? AND ts < ? ORDER BY ts DESC, id DESC LIMIT 800"
    ).all(range.from, range.to);
  } catch (err) {
    console.error('home page: 读不到动作卡', err.message);
    return '';
  }

  const stacks = intoStacks(rows);
  const pages = Math.max(1, Math.ceil(stacks.length / PER_PAGE));
  const p = Math.min(Math.max(1, Math.floor(Number(page) || 1)), pages);
  const slice = stacks.slice((p - 1) * PER_PAGE, p * PER_PAGE);
  const q = range.key === ymd(new Date()) ? '' : `&day=${encodeURIComponent(range.key)}`;

  if (!stacks.length) {
    return `<section class="act-strip" data-act-strip data-page="${p}" data-pages="${pages}">
      <p class="act-end">这一天没有行动。</p>
    </section>`;
  }

  const body = slice.map(renderStack).join('');
  return `<section class="act-strip" data-act-strip data-page="${p}" data-pages="${pages}">
    <div class="act-page" data-act-page>${body}</div>
    <p class="act-pager">
      <a class="act-nav${p <= 1 ? ' off' : ''}" href="/home?act=${Math.max(1, p - 1)}${q}" data-act-prev aria-label="上一页">\u2039</a>
      <span class="act-pno" data-act-pno>${p}/${pages}</span>
      <a class="act-nav${p >= pages ? ' off' : ''}" href="/home?act=${Math.min(pages, p + 1)}${q}" data-act-next aria-label="下一页">\u203a</a>
    </p>
  </section>`;
}

export const ACTIVITY_STRIP_CSS = `
  .act-strip { margin: 18px 0 0; }
  .act-page { display: flex; flex-direction: column; gap: 8px; }
  .act { position: relative; padding: 10px 13px; border-radius: 13px; background: var(--card, #fdfdfd);
    border: 1px solid var(--line, #e2e2e2); content-visibility: auto; contain-intrinsic-size: 74px; }
  .act-when { display: block; font-size: 10.5px; letter-spacing: 0.05em; color: #7c7c7c;
    font-variant-numeric: tabular-nums; }
  .act-body { display: block; margin-top: 2px; font-size: 13.5px; line-height: 1.5;
    color: var(--ink, #252525); word-break: break-word; padding-right: 30px; }
  .act-fold > summary { list-style: none; cursor: pointer; position: relative; padding-right: 18px; }
  .act-fold > summary::-webkit-details-marker { display: none; }
  .act-plain { position: relative; padding-right: 18px; }

  /* 没点开过的那颗星：要比之前明显（12-10） */
  .act-unread { position: absolute; right: 0; top: 1px; width: 13px; height: 13px;
    color: #9d9d9d; line-height: 0; }
  .act-unread svg { width: 13px; height: 13px; display: block; fill: none;
    stroke: currentColor; stroke-width: 1.35; stroke-linejoin: round; }
  .act[data-seen="1"] .act-unread { display: none; }

  /* 一摞的点：几张几个点，在卡片右上角，滑到哪张哪个亮（12-10 小满） */
  .act-dots { position: absolute; right: 0; top: 2px; display: flex; align-items: center; gap: 3px; }
  .act-dot { width: 4px; height: 4px; border-radius: 3px; background: #dedede;
    transition: width 0.2s ease, background-color 0.2s ease; }
  .act-dot.on { width: 9px; background: #9d9d9d; }
  /* 摞里的卡：星让到右下，右上留给点 */
  .act-item .act-unread { top: auto; bottom: 1px; }

  .act-more { position: absolute; right: 0; top: 50%; margin-top: -9px; font-style: normal;
    font-size: 14px; color: #b5b5b5; transition: transform 0.2s ease; }
  .act-fold[open] .act-more { transform: rotate(90deg); }
  .act-detail { margin-top: 8px; padding: 9px 11px; border-radius: 10px;
    background: var(--card-soft, #f2f2f2); color: var(--ink, #252525);
    font-size: 12px; line-height: 1.6; white-space: pre-wrap; word-break: break-word;
    max-height: 280px; overflow-y: auto; }

  .act-stack .act-vp { display: flex; align-items: flex-start; overflow-x: auto; gap: 8px;
    scroll-snap-type: x mandatory; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
  .act-stack .act-vp::-webkit-scrollbar { display: none; }
  .act-stack .act-item { flex: 0 0 100%; scroll-snap-align: center; content-visibility: visible; }


  .act-pager { display: flex; align-items: center; justify-content: center; gap: 14px;
    margin: 14px 0 0; font-size: 12px; color: #a8a8a8; font-variant-numeric: tabular-nums; }
  .act-nav { min-width: 40px; min-height: 34px; display: inline-flex; align-items: center;
    justify-content: center; color: #a8a8a8; font-size: 17px; text-decoration: none; }
  .act-nav.off { opacity: 0.28; }
  .act-pno { letter-spacing: 0.1em; }
  /* 底栏 Home 图标的未读数：浅灰小圆、白字、右上角（微信那种） */
  .vp-tab, a[href="/home"] { position: relative; }
  .act-badge { position: absolute; top: 3px; right: 50%; margin-right: -20px;
    min-width: 15px; height: 15px; padding: 0 4px; border-radius: 999px;
    background: #c4c4c4; color: #fff; font-size: 10px; font-style: normal;
    line-height: 15px; text-align: center; letter-spacing: 0; }
  .act-end { margin: 8px 0 0; text-align: center; font-size: 12.5px; color: #7c7c7c; }
`;

// 前端：点开去星、一键已读、未读徽标
export const ACTIVITY_STRIP_SCRIPT = `(function () {
  var strip = document.querySelector('[data-act-strip]');
  var SEEN = 'vp_act_seen';
  var seen = {};
  try { seen = JSON.parse(localStorage.getItem(SEEN) || '{}') || {}; } catch (e) { seen = {}; }

  // 只留最近 800 个 id，别让它无限长
  function persist() {
    try {
      var keys = Object.keys(seen);
      if (keys.length > 800) keys.slice(0, keys.length - 800).forEach(function (k) { delete seen[k]; });
      localStorage.setItem(SEEN, JSON.stringify(seen));
    } catch (e) {}
  }
  function markSeen(id) { if (id && !seen[id]) { seen[id] = 1; persist(); } }

  function markCard(card) { if (card) card.setAttribute('data-seen', '1'); }

  if (strip) {
    strip.querySelectorAll('[data-act-card]').forEach(function (card) {
      var id = card.getAttribute('data-act-card');
      if (seen[id]) markCard(card);
      var fold = card.querySelector('[data-act-fold]');
      if (fold) fold.addEventListener('toggle', function () {
        if (!fold.open) return;
        markSeen(id); markCard(card); updateBadge();
      });
    });
  }

  // 未读：这一页还没点开过的卡
  function unreadOnPage() {
    if (!strip) return 0;
    return [].slice.call(strip.querySelectorAll('[data-act-card]')).filter(function (c) {
      return !seen[c.getAttribute('data-act-card')];
    }).length;
  }

  function badgeHost() {
    return document.querySelector('.vp-tabs a[href="/home"], .vp-tabs a[href$="/home"]') ||
      document.querySelector('a[href="/home"]');
  }
  function updateBadge() {
    var link = badgeHost();
    if (!link) return;
    var n = unreadOnPage();
    var b = link.querySelector('[data-act-badge]');
    if (!n) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('i');
      b.setAttribute('data-act-badge', '1');
      b.className = 'act-badge';
      link.appendChild(b);
    }
    b.textContent = n > 99 ? '99+' : String(n);
  }
  // 一摞左右滑的时候，右上角的点跟着变
  document.querySelectorAll('[data-act-stack]').forEach(function (stack) {
    var vp = stack.querySelector('[data-act-vp]');
    if (!vp) return;
    var cards = [].slice.call(vp.querySelectorAll('.act-item'));
    function sync() {
      var w = vp.clientWidth || 1;
      var i = Math.round(vp.scrollLeft / w);
      cards.forEach(function (card, k) {
        var dots = card.querySelectorAll('.act-dot');
        for (var d = 0; d < dots.length; d++) dots[d].classList.toggle('on', d === i);
      });
    }
    vp.addEventListener('scroll', function () {
      if (vp.__t) return;
      vp.__t = setTimeout(function () { vp.__t = null; sync(); }, 60);
    }, { passive: true });
    sync();
  });
  updateBadge();

  // 一键已读：这一页的卡全部标成看过
  var all = document.querySelector('[data-act-readall]');
  if (all) all.addEventListener('click', function (e) {
    e.preventDefault();
    if (!strip) return;
    strip.querySelectorAll('[data-act-card]').forEach(function (c) {
      markSeen(c.getAttribute('data-act-card'));
      markCard(c);
    });
    // 一摞左右滑的时候，右上角的点跟着变
  document.querySelectorAll('[data-act-stack]').forEach(function (stack) {
    var vp = stack.querySelector('[data-act-vp]');
    if (!vp) return;
    var cards = [].slice.call(vp.querySelectorAll('.act-item'));
    function sync() {
      var w = vp.clientWidth || 1;
      var i = Math.round(vp.scrollLeft / w);
      cards.forEach(function (card, k) {
        var dots = card.querySelectorAll('.act-dot');
        for (var d = 0; d < dots.length; d++) dots[d].classList.toggle('on', d === i);
      });
    }
    vp.addEventListener('scroll', function () {
      if (vp.__t) return;
      vp.__t = setTimeout(function () { vp.__t = null; sync(); }, 60);
    }, { passive: true });
    sync();
  });
  updateBadge();
  });
})();`;
