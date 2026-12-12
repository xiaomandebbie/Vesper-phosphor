// 聊天：两层。
//
//   /chat      → 窗口列表（竖着排，每条带改名，顶上一个「开一个新窗」）
//   /chat/<id> → 那个窗的具体界面
//
// ── 这个文件为什么反复整体重写 ──
//
// 2026-10-30 这一天它被九个脚本轮流改过。最后一次（chat_v3）把 JS 改坏了，
// 消息和发送键同时没了——那就是整段脚本报错的样子：消息要靠脚本 fetch 回来画，
// 按钮要靠脚本绑点击。所以不再打补丁：改这个文件一律整体重写。
//
// ── 聊天怎么通的 ──
//
// 后端是 Tidal_Echo 的 relay（见 echo-relay.js、chat-queue.js）。
// 发出去的话先落本地队列，不立刻惊动他。两条出口：
//   点发送键（输入框空着）→ 攒着的合成一条递给 relay，他当场回
//   不点                  → 他下次唤醒自己读（见 phosphor.js 的 handleChatReplies）
//
// 小满 10-30：「在输入的时候点发送键是发送。消息空的时候点发送键是让允朔回复。
// 唤醒的时候他可以读取到我只发送未让他回复的消息。」
//
// 所以发送和「让他回复」是同一个按钮，不是两个——两个挤在一起才是之前
// 老点错的根。
//
// 密钥不进浏览器：前端只打 /chat/api/*，走晨暮星自己的登录。
//
// ── 行动卡片 ──
//
// 和消息按时间混排（小满 10-30）。所以卡片不能服务端直接写成 HTML——
// 那样它们永远在最上面。现在当数据发下来，和历史消息、攒着的话一起
// 按时间戳排好再画。
//
// ── 三个踩过的坑，都在下面的代码里注了 ──
//
// 1. 时间戳单位：relay 的 ts 可能是秒，我们的 Date.now() 是毫秒。混着排序
//    整批消息会被甩到几十年前，表现出来就是「消息不见了」。→ normTs
// 2. 认领要用整段原文，不能用第一句：一段话被拆成几个气泡，拿第一句去比
//    SSE 推回来的整段对不上，同一句话会被画两遍，第二遍带着发送时间。
//    → data-full
// 3. 进窗跳到最上面：浏览器记着滚动位置，而消息是 fetch 回来才画的——
//    画完之前页面很短滚不动，画完了它又把记录的 0 用上。→ scrollRestoration + 哨兵

import db from './state.js';
import { listMomentsBetween, getProfile } from './moments-store.js';
import { tidyActivityContent, tidyActivityDetail } from './actions/activity.js';
import { lookCSS } from './chat-look.js';
import { windowCards, windowPreview, dropWindow } from './chat-windows.js';
import { renderMenu, HEAD_SCRIPT, CHROME_CSS, CHROME_SCRIPT } from './page-chrome.js';
import { renderTabs, TABS_CSS } from './tabs.js';
import { formatDateTime } from './wall-time.js';

const PREFIX = '/chat';
const AI_NAME = process.env.AI_DISPLAY_NAME || 'TA';
const LIMIT = 60;
const MAX_TITLE = 24;

db.exec(`
CREATE TABLE IF NOT EXISTS chat_windows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT,
  created_at INTEGER NOT NULL
);
`);

const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

function listWindows() {
  return stmt('SELECT id, title, created_at FROM chat_windows ORDER BY created_at DESC, id DESC').all();
}

function getWindow(id) {
  if (!Number.isInteger(id)) return null;
  return stmt('SELECT id, title, created_at FROM chat_windows WHERE id = ?').get(id) || null;
}

// 第一次进来没有窗口，建一个——不让列表空着
function ensureWindow() {
  const list = listWindows();
  if (list.length) return list;
  stmt('INSERT INTO chat_windows (title, created_at) VALUES (?, ?)').run(null, Date.now());
  return listWindows();
}

function newWindow() {
  return stmt('INSERT INTO chat_windows (title, created_at) VALUES (?, ?)').run(null, Date.now()).lastInsertRowid;
}

function renameWindow(id, title) {
  const t = String(title ?? '').trim().slice(0, MAX_TITLE);
  return stmt('UPDATE chat_windows SET title = ? WHERE id = ?').run(t || null, id).changes;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const titleOf = (w) => w.title || `${formatDateTime(w.created_at).slice(5, 16)} 的窗`;

// 行动卡片的正文是「MM-DD HH:mm\n做了什么」两行（见 addActivityMoment）
function splitCard(raw) {
  const text = tidyActivityContent(raw);
  const nl = text.indexOf('\n');
  if (nl < 0) return { when: '', body: text.trim() };
  return { when: text.slice(0, nl).trim(), body: text.slice(nl + 1).trim() };
}

function activityCards(now) {
  const rows = listMomentsBetween(now - 7 * 86400000, now + 60000)
    .filter((m) => m.kind === 'activity')
    .slice(0, LIMIT);
  return rows.map((m) => {
    const { when, body } = splitCard(m.content);
    return { id: m.id, ts: m.ts, when, body, detail: tidyActivityDetail(m.detail) };
  });
}

// 最近一张卡片的摘要，摆在列表里当预览
function latestLine(now) {
  const cards = activityCards(now);
  if (!cards.length) return '';
  const c = cards[0];
  const chars = Array.from(c.body);
  const body = chars.length > 28 ? `${chars.slice(0, 28).join('')}…` : c.body;
  return `${c.when}\u3000${body}`;
}

const SOURCE_STYLE = `
  :root { --ink: #1a1a1a; --muted: #7a7a7a; }
  * { box-sizing: border-box; }
  body { margin: 0; color: var(--ink); font-size: 14px;
    font-family: -apple-system, "PingFang SC", "Helvetica Neue", sans-serif; }
  main { max-width: 600px; margin: 0 auto; padding: 16px 14px 120px; }
  .sub { margin: 0 0 14px; font-size: 12px; line-height: 1.6; color: var(--muted); }
  .m { padding: 9px 12px; border-radius: 12px; margin-bottom: 3px; }
  .m.hl { background: #fff5d6; }
  .m-h { margin-bottom: 3px; font-size: 11px; color: #a8a8a8; }
  .m-t { margin: 0; font-size: 13.5px; line-height: 1.62; white-space: pre-wrap; word-break: break-word; }
  .back { display: inline-block; margin-top: 20px; font-size: 13px; color: var(--muted); text-decoration: none; }
  .empty { margin: 40px 0; text-align: center; font-size: 13px; color: var(--muted); }
`;

const LIST_STYLE = `
  :root { --ink: #1a1a1a; --muted: #7a7a7a; --card: #ffffff; --line: #e4e4e4; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; color: var(--ink); font-size: 14px;
    font-family: -apple-system, "PingFang SC", "Helvetica Neue", sans-serif; }
  main { position: relative; z-index: 1; max-width: 600px; margin: 0 auto; padding: 18px 16px 48px; }
  .new { margin: 0 0 18px; }
  .new button { width: 100%; min-height: 42px; border-radius: 13px; border: none;
    background: #f2f2f2; color: var(--ink); font-size: 13px; }
  .new button:active { background: #e8e8e8; }
  /* 卡片去框：一块浅底就是一张，不再描边加阴影（12-09 小满：方框又多又丑） */
  .win { display: block; position: relative; margin-bottom: 2px; padding: 0;
    background: transparent; border: none; border-radius: 14px; box-shadow: none; overflow: hidden; }
  .win-slide { display: flex; align-items: center; gap: 8px; padding: 14px 12px 14px 14px;
    transition: transform .24s cubic-bezier(.34,1.2,.64,1); }
  .win.open .win-slide { transform: translateX(-96px); }
  .win-slide:active { background: #f6f6f6; }
  /* 左滑露出来的删除：暗红，圆润方框 */
  .win-del { position: absolute; top: 8px; right: 8px; bottom: 8px; width: 84px;
    border: none; border-radius: 12px; background: #7d2b2b; color: #fff; font-size: 13px;
    opacity: 0; transition: opacity .18s ease; pointer-events: none; }
  .win.open .win-del { opacity: 1; pointer-events: auto; }
  .win-del:active { background: #6a2222; }
  .win-del-form { display: none; }
  .win-go { flex: 1; min-width: 0; color: inherit; text-decoration: none; }
  .win-go:active { opacity: 0.7; }
  .win-name { display: block; font-size: 14px; font-weight: 500; color: var(--ink); letter-spacing: 0; }
  .win-when { display: block; margin-top: 2px; font-size: 10.5px; color: #a8a8a8; }
  .win-last { display: block; margin-top: 5px; font-size: 12px; line-height: 1.5; color: #6f6f6f;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .win-tag { display: inline-block; margin-top: 6px; font-size: 10px; color: #8a8a8a;
    background: #efefef; border: none; border-radius: 999px; padding: 1px 7px; }
  .win-edit { flex: none; width: 30px; height: 30px; border-radius: 9px; border: none;
    background: none; color: #b4b4b4; font-size: 14px; }
  .win-edit:active { background: #ededed; }
  .rename { display: none; gap: 6px; margin: 8px 0 0; }
  .rename.on { display: flex; }
  .rename input { flex: 1; min-width: 0; height: 38px; padding: 0 11px; border-radius: 12px;
    border: 1px solid var(--line); background: #fff; font-size: 15px; color: var(--ink); }
  .rename button { flex: none; min-width: 52px; height: 38px; border-radius: 12px; border: none;
    background: #1a1a1a; color: #fdfdfd; font-size: 13px; }
  .win-del { flex: none; margin: 0; }
  .arch { display: flex; align-items: center; gap: 10px; margin: 22px 0 0; padding: 14px;
    background: transparent; border: none; border-top: 1px solid #eee; border-radius: 0;
    color: inherit; text-decoration: none; }
  .arch:active { background: #f2f2f2; }
  .arch-n { flex: none; font-size: 14px; font-weight: 600; color: var(--ink); }
  .arch-w { flex: 1; min-width: 0; font-size: 11.5px; line-height: 1.5; color: var(--muted); }
  .arch-g { flex: none; color: #b0b0b0; font-size: 17px; }
  .foot { margin: 20px 6px 0; font-size: 11px; line-height: 1.7; color: #a0a0a0; }
`;

const LIST_SCRIPT = `(function () {
  // 长按改名：按住那一行 480ms 不动就弹出重命名。
  // 左滑露删除：横着拖过 40px 打开，往回拖关掉；点别处也关掉。
  var HOLD = 480;
  var holdTimer = null;
  var startX = 0, startY = 0, moved = false, current = null;

  function openRename(win) {
    var id = win.getAttribute('data-win');
    var box = win.querySelector('[data-rename="' + id + '"]');
    if (!box) return;
    win.classList.remove('open');
    box.classList.add('on');
    var input = box.querySelector('input');
    if (input) { input.focus(); input.select(); }
  }

  function closeAll(except) {
    var wins = document.querySelectorAll('.win.open');
    for (var i = 0; i < wins.length; i++) if (wins[i] !== except) wins[i].classList.remove('open');
  }

  document.addEventListener('touchstart', function (e) {
    var win = e.target.closest ? e.target.closest('.win') : null;
    if (!win) return;
    current = win;
    moved = false;
    var t = e.touches[0];
    startX = t.clientX; startY = t.clientY;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(function () {
      if (!moved) openRename(win);
    }, HOLD);
  }, { passive: true });

  document.addEventListener('touchmove', function (e) {
    if (!current) return;
    var t = e.touches[0];
    var dx = t.clientX - startX;
    var dy = t.clientY - startY;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) { moved = true; clearTimeout(holdTimer); }
    if (Math.abs(dx) > 30 && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) { closeAll(current); current.classList.add('open'); }
      else current.classList.remove('open');
    }
  }, { passive: true });

  document.addEventListener('touchend', function () {
    clearTimeout(holdTimer);
    current = null;
  }, { passive: true });

  document.addEventListener('click', function (e) {
    // 删除
    var del = e.target.closest ? e.target.closest('[data-del]') : null;
    if (del) {
      var id = del.getAttribute('data-del');
      var f = document.querySelector('[data-del-form="' + id + '"]');
      if (f) f.submit();
      return;
    }
    // 长按之后的那次 click 会误触跳转：吃掉它
    if (moved && e.target.closest && e.target.closest('.win-go')) {
      moved = false;
      e.preventDefault();
      return;
    }
    if (!e.target.closest || !e.target.closest('.win')) closeAll(null);
  }, true);
})();`;

const ROOM_STYLE = `
  :root { --ink: #1a1a1a; --muted: #7a7a7a; --card: #ffffff; --line: #e4e4e4; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; color: var(--ink); font-size: 14px;
    font-family: -apple-system, "PingFang SC", "Helvetica Neue", sans-serif; }
  main { position: relative; z-index: 1; max-width: 600px; margin: 0 auto;
    padding: 60px 16px 260px; }

  /* 顶条：窗的名字。返回键在左上角（tabs.js 负责插），所以这儿居中 */
  .room-top { position: fixed; top: calc(12px + env(safe-area-inset-top, 0px)); left: 0; right: 0;
    z-index: 60; text-align: center; pointer-events: none; }
  .room-name { display: inline-block; max-width: 56%; padding: 8px 14px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.94); backdrop-filter: blur(10px); border: 1px solid var(--line);
    font-size: 13px; font-weight: 600; color: var(--ink);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.06); }

  /* 行动提示：一行、小字、浅灰，首尾两颗细线小星（12-10 小满）。
     和普通对话比，间距更小、颜色更浅 */
  .card { display: flex; align-items: center; justify-content: center; gap: 7px;
    width: 100%; margin: 7px 0; padding: 2px 6px; border: none; background: none;
    text-align: center; font: inherit; color: #b3b3b3;
    -webkit-appearance: none; appearance: none; }
  .card-when, .card-body { display: none; }
  .act-txt { font-size: 11px; line-height: 1.45; color: #b3b3b3; letter-spacing: 0.02em;
    font-variant-numeric: tabular-nums; }
  .act-star { width: 9px; height: 9px; flex: none; fill: none; stroke: currentColor;
    stroke-width: 1.15; stroke-linejoin: round; color: #cfcfcf; }
  .card.tap .act-txt { color: #a9a9a9; }
  .card.tap { cursor: pointer; border-radius: 14px; }
  .card.tap:active { background: rgba(0, 0, 0, 0.04); }

  /* 说过的话。一组 = 一次张口，里面按句子拆成几个气泡：
     每句左边都有头像（第二句起隐形占位，所以缩进对齐），
     名字只在第一句上面出一次，时间只跟在最后一个气泡旁边 */
  .grp { margin: 0 0 18px; }
  .ln { display: flex; align-items: flex-end; gap: 9px; margin-bottom: 6px; }
  .grp.me .ln { flex-direction: row-reverse; }
  .av { flex: none; width: 38px; height: 38px; border-radius: 50%; overflow: hidden;
    background: #f0f0f0; border: 1px solid var(--line); display: flex;
    align-items: center; justify-content: center; font-size: 14px; color: var(--ink); }
  .av img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .av.ghost { visibility: hidden; }
  .who { margin: 0 0 5px 47px; font-size: 11px; color: var(--muted); }
  .grp.me .who { margin: 0 47px 5px 0; text-align: right; }
  .bub { max-width: 72%; padding: 11px 15px; border-radius: 18px; font-size: 15px;
    line-height: 1.7; white-space: pre-wrap; word-break: break-word; }
  .grp.me .bub { background: #1a1a1a; color: #fdfdfd; border-bottom-right-radius: 6px; }
  .grp.ta .bub { background: #f0f0f0; color: var(--ink); border-bottom-left-radius: 6px; }
  .bub.draft { opacity: 0.72; }

  /* 时间和已读/未读：只跟在最后一个气泡旁边。
     flex-direction 已经把我这边翻过来了，所以同样 append 就是他的在右、我的在左 */
  .meta { flex: none; display: flex; flex-direction: column; align-items: flex-end;
    gap: 2px; padding-bottom: 3px; }
  .grp.me .meta { align-items: flex-start; }
  .at { font-size: 10px; color: #a0a0a0; font-variant-numeric: tabular-nums; }
  .seen { font-size: 10px; color: #b0b0b0; }
  .seen.unread { color: #6a6a6a; }

  /* 攒着还没递出去的：气泡半透。收回走长按菜单，不再常驻一个小叉——
     那个叉位置还算错了：.grp.me .ln 是 row-reverse，append 会跑到最左。*/
  .grp.wait .bub { opacity: 0.55; }
  .bub { -webkit-touch-callout: none; }

  /* 长按菜单（小满 10-30：「消息长按编辑/删除」）*/
  .lp-mask { position: fixed; inset: 0; z-index: 97; display: none;
    align-items: center; justify-content: center; padding: 24px;
    background: rgba(0, 0, 0, 0.28); }
  .lp-mask.on { display: flex; }
  .lp-box { width: 100%; max-width: 300px; background: var(--card);
    border: 1px solid var(--line); border-radius: 16px; overflow: hidden;
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.2); }
  .lp-item { display: block; width: 100%; min-height: 50px; padding: 0 18px;
    border: none; border-bottom: 1px solid var(--line); background: none;
    font: inherit; font-size: 16px; color: var(--ink); text-align: left; }
  .lp-item:last-child { border-bottom: none; }
  .lp-item:active { background: #f4f4f4; }
  .lp-item.danger { color: #8a2a2a; }
  .lp-item.off { color: #b4b4b4; }

  .lp-edit { width: 100%; max-width: 360px; background: var(--card);
    border: 1px solid var(--line); border-radius: 16px; padding: 14px;
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.2); }
  .lp-edit textarea { width: 100%; min-height: 96px; padding: 10px 12px;
    border: 1px solid var(--line); border-radius: 12px; background: #fff;
    font: inherit; font-size: 16px; line-height: 1.6; color: var(--ink);
    resize: vertical; -webkit-appearance: none; appearance: none; }
  .lp-row { display: flex; gap: 8px; margin-top: 10px; }
  .lp-row button { flex: 1; min-height: 42px; border-radius: 12px;
    border: 1px solid var(--line); background: none; font: inherit;
    font-size: 14px; color: var(--muted); }
  .lp-row button.main { border: none; background: #1a1a1a; color: #fdfdfd; }

  /* 思考链：默认露前几句，点了展开成全文 + 工具调用（和 Aru 那边一样） */
  .think { margin: 0 0 12px 47px; }
  .think-top { display: inline-flex; align-items: center; gap: 5px; padding: 4px 11px;
    background: none; border: 1px solid var(--line); border-radius: 999px;
    font: inherit; font-size: 11px; color: var(--muted); }
  .think-caret { font-size: 9px; transition: transform 0.15s; }
  .think.on .think-caret { transform: rotate(90deg); }
  .think-brief { margin: 7px 0 0; padding: 9px 13px; border-radius: 12px; background: #f7f7f7;
    font-size: 12px; line-height: 1.7; color: #8a8a8a; }
  .think-full { display: none; margin: 7px 0 0; padding: 10px 13px; border-radius: 12px;
    background: #f7f7f7; font-size: 12px; line-height: 1.75; color: #5f5f5f; }
  .think.on .think-brief { display: none; }
  .think.on .think-full { display: block; }
  .think-text { margin: 0; white-space: pre-wrap; word-break: break-word; }

  /* 工具卡片：头像旁边一行小字，点开看详情。
     47px = 头像 38 + 间距 9，和 .think 一个缩进 */
  .card.tool { width: auto; max-width: 80%; margin: 0 0 11px 47px; padding: 6px 13px;
    text-align: left; border: 1px solid var(--line); border-radius: 999px;
    background: rgba(255, 255, 255, 0.72); }
  .card.tool .card-body { display: inline; margin: 0; font-size: 11.5px; color: var(--muted); }
  .card.tool .card-more { display: inline; margin: 0 0 0 5px; font-size: 11px; }
  .card.tool:active { background: #f0f0f0; }

  .msg-act { margin: 0 0 12px; text-align: center; font-size: 11px; color: #9a9a9a; }
  .typing { margin: 0 0 12px 47px; font-size: 12px; color: var(--muted); }
  .typing::after { content: ''; animation: thinkdots 1.2s steps(1, end) infinite; }
  @keyframes thinkdots {
    0% { content: ''; } 25% { content: '\u00b7'; }
    50% { content: '\u00b7\u00b7'; } 75% { content: '\u00b7\u00b7\u00b7'; } 100% { content: ''; } }

  /* 详情：居中，底下留出输入框和标签栏的高度 */
  .sheet { position: fixed; inset: 0; z-index: 95; display: none; align-items: center;
    justify-content: center; padding: 16px 16px calc(96px + env(safe-area-inset-bottom, 0px));
    background: rgba(0, 0, 0, 0.32); }
  .sheet.on { display: flex; }
  .sheet-box { width: 100%; max-width: 560px; max-height: 68vh; overflow-y: auto;
    background: var(--card); border: 1px solid var(--line); border-radius: 18px;
    padding: 10px 18px 16px; box-shadow: 0 12px 34px rgba(0, 0, 0, 0.18); }
  .sheet-head { display: flex; align-items: center; justify-content: space-between; gap: 12px;
    margin-bottom: 10px; }
  .sheet-when { font-size: 12px; color: var(--muted); }
  .sheet-head { min-height: 0; margin-bottom: 2px; }
  .sheet-body { margin-top: 2px; }
  .sheet-x { border: none; background: none; font-size: 20px; line-height: 1; color: var(--muted);
    padding: 6px 4px; }
  .sheet-title { display: none; }
  .sheet-body { margin: 0; padding: 0; font-size: 13px; line-height: 1.75; white-space: pre-wrap;
    word-break: break-word; color: var(--ink); font-family: inherit; }

  /* 记忆来源卡片（照 Aru 那个面板的样子） */
  .mem-sum { margin: 0 0 14px; font-size: 12.5px; line-height: 1.7; color: var(--muted);
    white-space: normal; }
  .mem-sum strong { font-size: 15px; color: var(--ink); font-weight: 600; }
  .mem { margin: 0 0 12px; padding: 15px 16px 12px; background: #fff; border: 1px solid #ececec;
    border-radius: 18px; white-space: normal; }
  .mem.done { opacity: 0.45; }
  .mem-k { font-size: 12px; color: #9a9a9a; }
  .mem-h { margin: 3px 0 10px; font-size: 14.5px; font-weight: 600; color: var(--ink); }
  .mem-hit { margin: 0 0 6px; font-size: 13.5px; line-height: 1.65; color: var(--ink); }
  .mem-ctx { margin: 0 0 10px; padding-left: 11px; border-left: 2px solid #eee; }
  .mem-ctx p { margin: 0 0 5px; font-size: 13px; line-height: 1.6; color: #6f6f6f; }
  .mem-ctx p:last-child { margin-bottom: 0; }
  .mem-more { color: #a8a8a8 !important; font-size: 11.5px !important; }
  .mem-chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0 10px; }
  .mem-chip { font-size: 11.5px; color: #6f6f6f; background: #f4f4f4; border-radius: 999px;
    padding: 3px 10px; }
  .mem-src { display: block; margin: 0 0 12px; font-size: 13px; color: #7a7a7a; text-decoration: none; }
  .mem-src:active { opacity: 0.6; }
  .mem-acts { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .mem-acts button { min-height: 44px; border: none; border-radius: 12px; background: #f6f6f6;
    color: #5f5f5f; font-size: 13px; }
  .mem-acts button:active { background: #ececec; }

  /* 思考与行动面板 */
  .tr-k { margin: 14px 0 6px; font-size: 12px; font-weight: 600; color: #9a9a9a; }
  .tr-k:first-child { margin-top: 0; }
  .tr-think { margin: 0; font-size: 13px; line-height: 1.7; color: #4a4a4a; white-space: pre-wrap; }
  .tr-step { margin: 0 0 6px; padding: 9px 11px; background: #f7f7f7; border-radius: 10px; }
  .tr-step summary { display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px;
    font-size: 12.5px; color: #3a3a3a; cursor: pointer; list-style: none; }
  .tr-step summary::-webkit-details-marker { display: none; }
  .tr-step b { font-weight: 600; }
  .tr-sum { color: #8a8a8a; font-size: 12px; }
  /* MCP 工具：名字前面挂一行「MCP · 服务器」，否则 mcp__x__y 太长看不清 */
  .tr-from { flex: none; font-size: 10.5px; letter-spacing: .04em; color: #a5a5a5; }
  .tr-args { color: #b0b0b0; font-size: 11px; font-family: ui-monospace, Menlo, monospace; }
  /* 思考面板里的零件 */
  .tr-more { margin: 4px 0 8px; padding: 0; border: none; background: none;
    color: #7a7a7a; font-size: 12px; text-decoration: underline; }
  .tr-rest { margin-top: 6px !important; }
  .tr-ms { color: #b0b0b0; font-size: 11px; }
  .tr-args { margin: 6px 0 0; font-family: ui-monospace, Menlo, monospace;
    font-size: 11px; color: #8a8a8a; word-break: break-all; }
  .tr-foot { margin-top: 8px; }
  .tr-omit { border: none; border-radius: 9px; background: #ededed; color: #6f6f6f;
    font-size: 11.5px; padding: 6px 10px; }
  .tr-omit.on { background: #f3e4e4; color: #8a4a4a; }
  .tr-out { margin: 8px 0 0; padding: 8px 10px; background: #fff; border-radius: 8px;
    font-family: ui-monospace, Menlo, monospace; font-size: 11px; line-height: 1.55;
    color: #5f5f5f; white-space: pre-wrap; word-break: break-word;
    max-height: 40vh; overflow: auto; }

  /* 从「打开来源对话」跳进来时，那条消息闪一下 */
  /* 点气泡出来的两个小按钮：脑子在左，垃圾桶在右，都小小的 */
  /* 「允朔」这个名字那一行：名字 + 想了想（同一行，靠右） */
  .who { display: flex; align-items: center; gap: 8px; }
  /* 自己那边名字要贴右（原来是 text-align:right，改成 flex 后失效了） */
  .grp.me .who { justify-content: flex-end; }
  .who .card.tool { margin: 0; padding: 0; font-size: 11.5px; border-radius: 0;
    background: none; box-shadow: none; border: none; color: #9a9a9a; }
  .who .card-more { margin-left: 4px; font-size: 11px; }
  /* 表情包别占满整行：按小图走（12-09 小满） */
  .bub-img { display: block; max-width: 168px; max-height: 220px; width: auto;
    border-radius: 12px; }
  .bub:has(.bub-img) { padding: 4px; background: transparent; }
  .plus { flex: none; width: 36px; height: 36px; border-radius: 50%; border: none;
    background: #f2f2f2; color: #6f6f6f; font-size: 20px; line-height: 1; align-self: center; }
  .plus:active { background: #e6e6e6; }
  .sw { position: relative; display: inline-block; width: 44px; height: 26px;
    border-radius: 999px; background: #e2e2e2; transition: background 0.18s ease; }
  .sw::after { content: ''; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px;
    border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,0.18);
    transition: transform 0.18s cubic-bezier(0.2, 0.8, 0.2, 1); }
  .sw.on { background: #1a1a1a; }
  .sw.on::after { transform: translateX(18px); }
  .pm { display: flex; flex-direction: column; gap: 8px; }
  .pm .pitem { width: 100%; min-height: 46px; border: none; border-radius: 12px;
    background: #f6f6f6; color: #3a3a3a; font-size: 14px; }
  .pm .mrow { display: flex; align-items: center; justify-content: space-between;
    padding: 12px 14px; background: #f6f6f6; border-radius: 12px; font-size: 14px; color: #3a3a3a; }
  .acts { display: none; align-items: center; gap: 6px; margin: 4px 0 0 47px; }
  .grp.me .acts { justify-content: flex-end; margin: 4px 47px 0 0; }
  .grp.on .acts { display: flex; }
  .act { width: 26px; height: 26px; padding: 0; border: none; border-radius: 8px;
    background: #efefef; font-size: 13px; line-height: 1; color: #6f6f6f; }
  .act:active { background: #e2e2e2; }
  .act.del:active { background: #f0dada; }
  .grp.flash { animation: memflash 2.4s ease; }
  /* 「更早的」：摆在这一页最上面，点一下往上一页 */
  .more { display: block; width: 100%; margin: 4px 0 12px; padding: 10px 0; border: none;
    border-radius: 12px; background: #f2f2f2; color: #6f6f6f; font-size: 12.5px; }
  @keyframes memflash {
    0%, 55% { background: #fff6d6; border-radius: 12px; }
    100% { background: transparent; }
  }

  /* 输入框。发送和「让他回复」是同一个按钮（小满 10-30）：
     输入框有字 = 发送，空着 = 把攒着的递给他让他回复。
     两个按钮挤在一起是之前点错的根，合成一个就不存在了 */
  .composer { position: fixed; left: 50%; transform: translateX(-50%);
    /* 聊天窗里没有底栏，输入框直接贴底（12-09 小满）；列表页用上面的 76px */
    bottom: calc(14px + env(safe-area-inset-bottom, 0px)); z-index: 80;
    display: flex; gap: 8px; width: calc(100% - 24px); max-width: 440px; padding: 7px;
    background: rgba(255, 255, 255, 0.96); backdrop-filter: blur(10px);
    border: 1px solid var(--line); border-radius: 22px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.08); }
  .composer input { flex: 1; min-width: 0; height: 40px; padding: 0 13px; border-radius: 15px;
    border: 1px solid var(--line); background: #fff; font-size: 16px; color: var(--ink);
    -webkit-appearance: none; appearance: none; }
  .go { flex: none; min-width: 44px; height: 40px; padding: 0 14px; border-radius: 15px;
    border: none; background: #1a1a1a; color: #fdfdfd; font-size: 14px; white-space: nowrap;
    -webkit-appearance: none; appearance: none; }
  .go:disabled { background: #d4d4d4; color: #fafafa; }

  .tip { position: fixed; left: 50%; transform: translateX(-50%);
    bottom: calc(130px + env(safe-area-inset-bottom, 0px)); z-index: 96;
    max-width: calc(100% - 40px); padding: 9px 16px; border-radius: 999px;
    background: rgba(26, 26, 26, 0.9); color: #fdfdfd; font-size: 12px; line-height: 1.5;
    opacity: 0; pointer-events: none; transition: opacity 0.22s ease; }
  .tip.on { opacity: 1; }

  .empty { text-align: center; font-size: 13px; line-height: 1.7; color: var(--muted); margin: 32px 10px; }
`;

// 注：这整段是模板字符串，里面不能出现 ${ —— 会被当成插值。字符串拼接一律用 +。
const ROOM_SCRIPT = `(function () {
  var main = document.querySelector('main');
  // 12-09：她那边出过一次「生成完了要刷新才看见」，先在浏览器这边把异常抓出来。
  window.addEventListener('error', function (e) {
    try {
      fetch('/chat/api/client-error', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          msg: e.message, src: (e.filename || '') + ':' + (e.lineno || ''),
          stack: (e.error && e.error.stack) || ''
        })
      });
    } catch (err) {}
  });
  window.addEventListener('unhandledrejection', function (e) {
    try {
      fetch('/chat/api/client-error', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          msg: 'unhandledrejection: ' + String((e.reason && e.reason.message) || e.reason || ''),
          stack: String((e.reason && e.reason.stack) || '')
        })
      });
    } catch (err) {}
  });
  var stream = document.querySelector('[data-stream]');
  var tipEl = document.querySelector('[data-tip]');
  var form = document.querySelector('[data-send]');
  var input = form && form.querySelector('input');
  var btn = document.querySelector('[data-go]');
  if (!stream) return;

  // 浏览器自带滚动位置恢复，而消息是 fetch 回来才画的——画完之前页面很短、
  // 滚不动，等画完了它又把记录的那个位置（0）用上。这就是「跳到最上面」。
  try { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; } catch (e) {}

  // 底部的哨兵：滚到它就是滚到最新一条。比算 scrollHeight 可靠——
  // fixed 元素、安全区、动态 padding 都不影响它。
  var endMark = document.createElement('div');
  endMark.setAttribute('data-end', '');
  endMark.style.height = '1px';
  stream.appendChild(endMark);

  function toBottom(force) {
    try {
      // 她已经往上翻在看了：别再把她拽回底部（12-09：生成时页面乱飞）
      var near = (window.innerHeight + window.scrollY) >= (document.documentElement.scrollHeight - 160);
      if (!force && !near) return;
      stream.appendChild(endMark);
      endMark.scrollIntoView({ block: 'end' });
    } catch (e) {
      try { window.scrollTo(0, document.documentElement.scrollHeight); } catch (e2) {}
    }
  }

  // 连着试几次：头像图片加载完、字体换成 PingFang、fixed 元素入场，
  // 每一步都会再推一把布局。一次不够。
  function lockBottom() {
    toBottom();
    if (window.requestAnimationFrame) requestAnimationFrame(toBottom);
    [60, 200, 500, 1000].forEach(function (ms) { setTimeout(toBottom, ms); });
  }

  // 底部留白：量输入框的实际位置，不写固定值。
  // 固定值总有算不准的时候（安全区、按钮文字变长、转屏），
  // 而标签栏在输入框下面，已经被这个距离包含。
  // +72：小满 10-30「最新一条消息下面要留多一点空隙」——贴着输入框没地方透气。
  function fitBottom() {
    if (!main || !form) return;
    var top = form.getBoundingClientRect().top;
    var need = Math.max(220, Math.round(window.innerHeight - top + 72));
    // tabs.js 里那条 body.vp-has-tabs main { padding-bottom: … !important }
    // 会盖过普通内联样式。同样带 important 时内联赢。
    main.style.setProperty('padding-bottom', need + 'px', 'important');
  }

  function attr(k, d) {
    var v = stream.getAttribute(k);
    return v ? v : d;
  }
  var who = {
    ai: { name: attr('data-ta-name', 'TA'), av: attr('data-ta-av', '') },
    human: { name: attr('data-me-name', '我'), av: attr('data-me-av', '') }
  };

  function toast(text) {
    if (!tipEl) return;
    tipEl.textContent = text;
    tipEl.classList.add('on');
    setTimeout(function () { tipEl.classList.remove('on'); }, 2800);
  }

  // relay 那边的 ts 和我们的 Date.now() 不一定同一个单位。
  // 秒和毫秒混着排序，整批消息会被甩到几十年前 —— 表现出来就是「消息不见了」。
  // 时间戳三种形状都要认：
  //   毫秒数字（1793363025127）—— 我们自己的 Date.now()
  //   秒数字（1793363025）   —— Python 的 time.time()
  //   ISO 字符串（"2026-10-30T19:00:00"）—— FastAPI 序列化 datetime 的样子
  //
  // 之前只认前两种，Number("2026-10-30T…") 是 NaN，所以所有 relay 消息
  // 都被当成「没时间」——排错位置，还显示成了当前时间。
  function normTs(ts) {
    if (ts == null) return 0;
    if (typeof ts === 'number') {
      if (!isFinite(ts) || ts <= 0) return 0;
      return ts < 1e12 ? ts * 1000 : ts;
    }
    var s = String(ts).trim();
    if (!s) return 0;
    // 纯数字的字符串（"1793363025"）
    if (/^\d+(\.\d+)?$/.test(s)) {
      var n = Number(s);
      if (!isFinite(n) || n <= 0) return 0;
      return n < 1e12 ? n * 1000 : n;
    }
    // ISO。不带时区的字串 Safari 按本地时间读，正是我们要的——
    // 服务器和手机都在 CST。
    var d = Date.parse(s);
    if (!isNaN(d)) return d;
    // "2026-10-30 19:00:00" 这种空格分隔的，换成 T 再试一次
    d = Date.parse(s.replace(' ', 'T'));
    return isNaN(d) ? 0 : d;
  }

  // relay 返回的时间字段叫什么不确定——文档写 ts，实现可能是 created_at。
  // 猜错的后果是所有消息 ts=0 全排最前，卡片带着真实时间排到后面——
  // 表现出来就是「09:08 的卡片排在 20:10 的消息后面」。所以按顺序试。
  function msgTs(m) {
    if (!m) return 0;
    var keys = ['ts', 'created_at', 'time', 'created', 'timestamp'];
    for (var i = 0; i < keys.length; i++) {
      var v = normTs(m[keys[i]]);
      if (v) return v;
    }
    return 0;
  }

  // 读不到就不打。回退成 new Date() 是比「没有时间」更坏的错：
  // 后者只是缺一块信息，前者是编了一个假的——
  // 小满 20:24：「之前消息时间都错了，那几条是下午和 19 点发的」。
  function hhmm(ts) {
    var n = normTs(ts);
    if (!n) return '';
    var d = new Date(n);
    var h = d.getHours(), m = d.getMinutes();
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  // 逐句：句读点和换行都算一句。标点留在句尾，后面跟的引号、来号也跟着走。
  function sentences(text) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return [];
    var out = [];
    var buf = '';
    var stop = '。！？!?…';
    var tail = '”’）)」』。！？!?…';
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (c === '\\n') {
        if (buf.trim()) out.push(buf.trim());
        buf = '';
        continue;
      }
      buf += c;
      if (stop.indexOf(c) >= 0) {
        while (i + 1 < s.length && tail.indexOf(s.charAt(i + 1)) >= 0) { buf += s.charAt(++i); }
        if (buf.trim()) out.push(buf.trim());
        buf = '';
      }
    }
    if (buf.trim()) out.push(buf.trim());
    return out.length ? out : [s];
  }

  // 我自己打的字：只按换行拆，不按句读点拆。
  // 她打出来的已经是她分好的，不该替她再切一次（小满 20:35）。
  // 但攒着的那几条是用换行拼成一条递出去的，回来还要按换行分开。
  // 模型写图片时常常被拆成「!」「[](url)」或者「[]」「(url)」几段——
  // 拆句是按标点走的，正好切在 ! 和 ] 上。这里把它们拼回去（12-09）。
  function mergeImageParts(parts) {
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      var n = parts[i + 1];
      if (n && /(?:^!$|\[\s*\]?$)/.test(p) && /^[\[\(]/.test(n) && n.indexOf('http') >= 0) {
        out.push(p + n);
        i += 1;
        continue;
      }
      out.push(p);
    }
    return out;
  }
  function lines(text) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return [];
    var out = s.split('\\n').map(function (x) { return x.trim(); }).filter(Boolean);
    return out.length ? out : [s];
  }

  var typingEl = null;
  function setTyping(on) {
    if (on && !typingEl) {
      typingEl = document.createElement('div');
      typingEl.className = 'typing';
      typingEl.textContent = '想了想';
      typingEl.setAttribute('data-typing', '1');
      stream.insertBefore(typingEl, endMark);
      toBottom();
    } else if (!on) {
      if (typingEl && typingEl.parentNode) typingEl.parentNode.removeChild(typingEl);
      typingEl = null;
      var all = stream.querySelectorAll('.typing');
      for (var ti = 0; ti < all.length; ti++) if (all[ti].parentNode) all[ti].parentNode.removeChild(all[ti]);
    }
  }

  // 哨兵永远在最后：新元素插在它前面
  function put(el) {
    // 有新内容就说明不是「还在想」的那个瞬间了，残留的指示器先扫掉
    if (typingEl && el !== typingEl) {
      if (typingEl.parentNode) typingEl.parentNode.removeChild(typingEl);
      typingEl = null;
    }
    if (typingEl) stream.insertBefore(el, typingEl);
    else stream.insertBefore(el, endMark);
  }

  // ── 更早的：这个窗从开窗那一刻起的话都在库里，
  // 但一次只取最近一页；往上翻再取 before 之前的一页（见 listWindowMessages）。
  var olderBtn = null;
  var oldestTs = 0;
  var loadingOlder = false;

  function addOlderBtn(hasMore) {
    if (olderBtn && olderBtn.parentNode) olderBtn.parentNode.removeChild(olderBtn);
    olderBtn = null;
    if (!hasMore) return;
    olderBtn = document.createElement('button');
    olderBtn.type = 'button';
    olderBtn.className = 'more';
    olderBtn.textContent = '\u2191 \u66f4\u65e9\u7684';
    olderBtn.addEventListener('click', loadOlder);
    stream.insertBefore(olderBtn, stream.firstChild);
  }

  function loadOlder() {
    if (loadingOlder || !oldestTs) return;
    loadingOlder = true;
    if (olderBtn) olderBtn.textContent = '\u6b63\u5728\u53d6\u2026';
    fetch('/chat/api/history' + winId + (winId ? '&' : '?') + 'before=' + oldestTs, {
      credentials: 'same-origin'
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        loadingOlder = false;
        var rows = (d && d.messages) || [];
        if (!rows.length) {
          addOlderBtn(false);
          toast('\u5230\u5f00\u7a97\u90a3\u91cc\u4e86');
          return;
        }
        var anchor = stream.firstChild;
        // 有加载按钮就插在它后面，保持它在最上面
        if (anchor && anchor.className === 'more') anchor = anchor.nextSibling;
        for (var i = 0; i < rows.length; i++) {
          traceOf(rows[i]);
          var node = group(rows[i].from === 'human' ? 'human' : 'ai', rows[i].text || '', msgTs(rows[i]));
          if (node && anchor) stream.insertBefore(node, anchor);
          else if (node) put(node);
        }
        oldestTs = msgTs(rows[0]) || oldestTs;
        addOlderBtn(true);
      })
      .catch(function () {
        loadingOlder = false;
        addOlderBtn(true);
        toast('\u6ca1\u53d6\u5230\u66f4\u65e9\u7684');
      });
  }

  function avatar(side, ghost) {
    var el = document.createElement('div');
    el.className = 'av' + (ghost ? ' ghost' : '');
    var info = who[side] || who.ai;
    if (info.av) {
      var img = document.createElement('img');
      img.src = info.av;
      img.alt = '';
      el.appendChild(img);
    } else {
      el.textContent = (info.name || '?').slice(0, 1);
    }
    return el;
  }

  // 哪条还攒着，记在组上——长按的时候要知道能不能改。
  // 不再放常驻的小叉：那个在 row-reverse 里会跑到最左，而且平时用不到。
  function markPid(g, pid) {
    if (g && pid) g.setAttribute('data-pid', pid);
  }

  // 一组话。side 是 human 或 ai。read: 'read' 已读、'unread' 未读、不传不显示。
  // 返回最后一个气泡元素（流式草稿要接着往里写）。
  function group(side, text, ts, opts) {
    opts = opts || {};
    // 模型有时把图片写成两截：「[]」换行再「(https://…)」。
    // 先把这种断行接回去，再判断是不是一张图——不然会被按句子拆成两个气泡。
    // 攒着合递的消息前面带过「【12-09 22:31】」，显示时别让它顶在气泡里
    text = String(text == null ? '' : text)
      .replace(/【\\d{2}-\\d{2} \\d{2}:\\d{2}】\\s*/g, ' ')
      .replace(/\\]\\s*\\n\\s*\\(/g, '](')
      .trim();
    if (/^!?\\[[^\\]]*\\]\\((?:https?:\\/\\/|\\/chat\\/uploads\\/)[^\\s)]+\\)$/.test(text.trim())) opts.noSplit = true;
    // 他的话按句拆（模型一口气生成的一大段，拆了才像说话），
    // 我的只按换行拆（已经是我分好的）。小满 20:35：「他的分段我的不分」。
    var cut = side === 'human' ? lines : sentences;
    var parts = opts.draft || opts.noSplit ? [text] : mergeImageParts(cut(text));
    if (!parts.length) return null;
    var g = document.createElement('div');
    g.className = 'grp ' + (side === 'human' ? 'me' : 'ta') + (opts.wait ? ' wait' : '');
    // 整段原文存在这儿。认领 SSE 推回来的那条要用它——
    // 用 .bub 的文字只能拿到第一句，对不上，于是同一句话被画两遍，
    // 第二遍带着 relay 那边的发送时间——这就是「时间被改写」的根。
    g.setAttribute('data-full', String(text == null ? '' : text));
    // 编辑后要重画这一组，时间不能丢
    if (ts) g.setAttribute('data-ts', String(normTs(ts) || ''));

    var nm = document.createElement('div');
    nm.className = 'who';
    nm.textContent = (who[side] || who.ai).name;
    g.appendChild(nm);

    var last = null;
    for (var i = 0; i < parts.length; i++) {
      var ln = document.createElement('div');
      ln.className = 'ln';
      ln.appendChild(avatar(side, i > 0));
      var b = document.createElement('div');
      b.className = 'bub' + (opts.draft ? ' draft' : '');
      // 图片：Aru 那种 ![](url) 格式，直接画成图（12-09 小满）
      // 注意：这段在模板字符串里，反斜杠要写两个，不然渲染出来正则就残了
      var mImg = /^!\\[[^\\]]*\\]\\(((?:https?:\\/\\/|\\/chat\\/uploads\\/)[^\\s)]+)\\)\\s*$/.exec(String(parts[i] || '').trim());
      if (mImg) {
        var im = document.createElement('img');
        im.className = 'bub-img';
        im.src = mImg[1];
        im.loading = 'lazy';
        im.alt = '';
        im.addEventListener('load', function () { toBottom(); });
        b.appendChild(im);
      } else {
        b.textContent = parts[i];
      }
      ln.appendChild(b);
      if (i === parts.length - 1) {
        var meta = document.createElement('div');
        meta.className = 'meta';
        var at = document.createElement('span');
        at.className = 'at';
        at.textContent = hhmm(ts);
        meta.appendChild(at);
        // 已读/未读只给自己发的。口径是「进没进了他的输入」，
        // 不是「他真的读懂了」—— 后者我确定不了。
        if (opts.read) {
          var sn = document.createElement('span');
          sn.className = 'seen' + (opts.read === 'unread' ? ' unread' : '');
          sn.textContent = opts.read === 'unread' ? '未读' : '已读';
          meta.appendChild(sn);
        }
        ln.appendChild(meta);
        // 攒着的那条把 id 记在组上，长按菜单用它判能不能改
        if (opts.wait && opts.pid) markPid(g, opts.pid);
      }
      g.appendChild(ln);
      last = b;
    }
    // 点一下气泡才出来：🧠 记忆 在前面，🗑 删除 在后面（12-09 小满）
    var acts = document.createElement('div');
    acts.className = 'acts';
    var bBrain = document.createElement('button');
    bBrain.type = 'button';
    bBrain.className = 'act';
    bBrain.setAttribute('data-act-brain', '1');
    bBrain.textContent = '\u{1F9E0}';
    var bDel = document.createElement('button');
    bDel.type = 'button';
    bDel.className = 'act del';
    bDel.setAttribute('data-act-del', '1');
    bDel.textContent = '\u{1F5D1}';
    acts.appendChild(bBrain);
    acts.appendChild(bDel);
    g.appendChild(acts);

    put(g);
    return last;
  }

  // 聊天里每轮只露一行「想了想 · N 步」，点开才是面板：
  // 思考（前三行 + 展开全文）+ 每一次工具调用（点标题看返回；右上角可以设「下轮不发给模型」）。
  function thinkPanelHtml(text, tools) {
    var full = String(text || '').trim();
    var lines = full ? full.split('\\n') : [];
    var head = lines.slice(0, 3).join('\\n');
    var hasMore = lines.length > 3;

    var h = [];
    if (full) {
      h.push('<div class="tr-k">\u601d\u8003</div>');
      h.push('<p class="tr-think">' + esc(head) + '</p>');
      if (hasMore) {
        h.push('<p class="tr-think tr-rest" hidden>' + esc(lines.slice(3).join('\\n')) + '</p>');
        // 「展开全文 / 收起」放在段末（12-09 小满：收起要在展开后的段落后面）
        h.push('<button type="button" class="tr-more" data-thinkmore="1">\u5c55\u5f00\u5168\u6587</button>');
      }
    }
    if (tools && tools.length) {
      h.push('<div class="tr-k">\u884c\u52a8</div>');
      for (var i = 0; i < tools.length; i++) {
        var t = tools[i];
        var name = t.name || t.label || '\u5de5\u5177';
        // MCP 的名字长成 mcp__服务器__工具，面板上拆开显示：
        // 「MCP · ombre-brain」+「memory_search」，一眼看得出用的是哪个服务。
        var shown = name;
        var from = '';
        if (name.indexOf('mcp__') === 0) {
          var bits = name.slice(5).split('__');
          if (bits.length > 1) { from = bits[0]; shown = bits.slice(1).join('__'); }
        }
        var args = t.args && Object.keys(t.args).length ? JSON.stringify(t.args) : '';
        h.push(
          '<details class="tr-step"><summary>' +
            (from ? '<span class="tr-from">MCP \u00b7 ' + esc(from) + '</span>' : '') +
            '<b>' + esc(shown) + '</b>' +
            (t.summary ? '<span class="tr-sum">' + esc(t.summary) + '</span>' : '') +
            (t.ms ? '<span class="tr-ms">' + Math.round(t.ms / 100) / 10 + 's</span>' : '') +
            '</summary>' +
            (args ? '<div class="tr-args">' + esc(args) + '</div>' : '') +
            '<pre class="tr-out">' + esc(t.detail || '') + '</pre>' +
            '<div class="tr-foot"><button type="button" class="tr-omit" data-omit="' + esc(name) + '">' +
            '\u4e0b\u8f6e\u4e0d\u53d1\u7ed9\u6a21\u578b</button></div>' +
            '</details>'
        );
      }
    }
    return h.join('');
  }

  function thinking(text, tools) {
    var list = Array.isArray(tools) ? tools : [];
    return makeCard({
      id: 'th-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      label: '\u60f3\u4e86\u60f3' + (list.length ? ' \u00b7 ' + list.length + ' \u6b65' : ''),
      detail: { html: thinkPanelHtml(text, list) }
    });
  }

  // 行动卡片。和消息按时间混排，所以这儿也是前端画。
  var details = {};
  // 窗内的行动提示（12-10 小满）：一行、小字、浅灰，首尾各一颗线条星星。
  // 不再是「时间一行 + 正文一行」两块，也不再占普通对话那么高的间距。
  var ACT_STAR =
    '<svg class="act-star" viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M12 4.2c.5 2.4 1.8 3.7 4.2 4.2-2.4.5-3.7 1.8-4.2 4.2-.5-2.4-1.8-3.7-4.2-4.2 2.4-.5 3.7-1.8 4.2-4.2z"/>' +
    '<path d="M18.4 14.2c.3 1.3 1 2 2.3 2.3-1.3.3-2 1-2.3 2.3-.3-1.3-1-2-2.3-2.3 1.3-.3 2-1 2.3-2.3z"/></svg>';

  function cardEl(c) {
    var has = !!c.detail;
    if (has) details[c.id] = c.detail;
    var el = document.createElement(has ? 'button' : 'div');
    el.className = 'card' + (has ? ' tap' : '');
    if (has) {
      el.type = 'button';
      el.setAttribute('data-detail', c.id);
    }
    el.innerHTML =
      ACT_STAR +
      '<span class="act-txt">' +
      esc(c.when ? c.when + ' ' : '') +
      esc(c.body || '') +
      '</span>' +
      ACT_STAR;
    put(el);
  }

  var seen = {};
  var drafts = {};
  var mine = [];
  var pendingN = 0;
  var generating = false;

  // 历史里的思考链、召回、工具。
  //
  // 顺序和当时一样：先想，再查，再说。所以这三样都在气泡前面。
  // 召回和工具走 .card.tool tap，点一下进详情弹窗（details + sheet 这套现成的）。
  // 「思考与行动」面板：一轮里想了什么、调了哪些工具、每次的参数和原始返回。
  // 面板里的每一步用 <details> 收着，点开就是那一大段原文（不占列表高度）。
  function traceHtml(m) {
    var parts = [];
    if (m.reasoning) {
      parts.push('<div class="tr-k">\u601d\u8003</div>');
      parts.push('<p class="tr-think">' + esc(m.reasoning) + '</p>');
    }
    var tools = Array.isArray(m.tools) ? m.tools : [];
    if (tools.length) {
      parts.push('<div class="tr-k">\u884c\u52a8</div>');
      tools.forEach(function (t) {
        var name = t.name || t.label || '\u5de5\u5177';
        var args = t.args && Object.keys(t.args).length ? JSON.stringify(t.args) : '';
        parts.push(
          '<details class="tr-step"><summary><b>' + esc(name) + '</b>' +
            (t.summary ? '<span class="tr-sum">' + esc(t.summary) + '</span>' : '') +
            (args ? '<span class="tr-args">' + esc(args) + '</span>' : '') +
            '</summary><pre class="tr-out">' + esc(t.detail || '') + '</pre></details>'
        );
      });
    }
    return parts.join('');
  }

  function traceOf(m) {
    var tools = Array.isArray(m.tools) ? m.tools : [];
    // 工具结果都在「想了想」面板里，外面不再单独列一行（12-09 小满）
    // 思考和行动合成一块（12-09 小满：不用另开一行）
    if (m.reasoning || tools.length) return thinking(m.reasoning || '', tools);
    return null;
    // 召回也不单独占一行：刷新之后它就在气泡上的 🧠 里
  }

  function paint(it) {
    if (it.t === 'card') { cardEl(it.c); return; }
    if (it.t === 'pending') {
      group('human', it.text, it.ts, { wait: true, pid: it.id, read: 'unread' });
      return;
    }
    var m = it.m;
    // 网关在「只有思考没有正文」那几轮会用思考兜底记一笔。
    // 那不是他说出口的话，别显示成气泡，缩成一行小字（12-09）。
    if (String(m.text || '').indexOf('（这一轮只留下了思考') === 0) {
      var noteEl = document.createElement('div');
      noteEl.className = 'msg-act';
      noteEl.textContent = '（这一轮只有思考，没说出口）';
      put(noteEl);
      return;
    }
    var kind = m.kind || 'reply';
    if (kind === 'act') {
      var a = document.createElement('div');
      a.className = 'msg-act';
      a.textContent = m.text || '';
      put(a);
      return;
    }
    if (kind === 'thinking') { thinking(m.text || ''); return; }
    var human = m.from === 'human';
    // 他说的话：先把那一轮的思考链、工具、召回补在前面
    var thinkNode = null;
    if (!human) thinkNode = traceOf(m);
    // relay 历史里我的消息都已经递过了，所以都算已读
    var bubLast = group(human ? 'human' : 'ai', m.text || '', msgTs(m), human ? { read: 'read' } : {});
    var grpEl = bubLast && bubLast.closest ? bubLast.closest('.grp') : null;
    if (grpEl) {
      grpEl.__trace = { reasoning: m.reasoning || '', tools: m.tools || [], recalled: m.recalled || '' };
      // 「想了想」放在「允朔」同一行右边（12-09 小满）
      if (thinkNode) {
        var whoEl = grpEl.querySelector('.who');
        if (whoEl) whoEl.appendChild(thinkNode);
      }
    }
  }

  // SSE 推来的新消息：直接接在最后（它就是最新的）
  function add(m) {
    if (!m) return;
    if (m.id != null) {
      if (seen[m.id]) return;
      seen[m.id] = 1;
    }
    // 自己刚递出去的那条：SSE 会把它原样推回来。
    // 认领本地已经画好的，别让同一句话出现两遍。
    if (m.from === 'human') {
      for (var i = 0; i < mine.length; i++) {
        if (mine[i] === (m.text || '')) {
          mine.splice(i, 1);
          return;
        }
      }
    }
    paint({ t: 'msg', m: m });
    toBottom();
  }

  // 边想边推的思考链。同一轮只建一个框，后续只更新正文。
  // 折叠/展开走的是现有的 [data-think] handler，这边不再绑事件。
  var thinks = {};
  function liveThink(sid, text) {
    var box = thinks[sid];
    if (!box) {
      box = document.createElement('div');
      box.className = 'think';
      var top = document.createElement('button');
      top.type = 'button';
      top.className = 'think-top';
      top.setAttribute('data-think', '1');
      var caret = document.createElement('span');
      caret.className = 'think-caret';
      caret.setAttribute('aria-hidden', 'true');
      caret.textContent = '\u25b6';
      var label = document.createElement('span');
      label.textContent = '\u60f3\u4e86\u60f3';
      top.appendChild(caret);
      top.appendChild(label);
      var brief = document.createElement('div');
      brief.className = 'think-brief';
      var body = document.createElement('div');
      body.className = 'think-full';
      box.appendChild(top);
      box.appendChild(brief);
      box.appendChild(body);
      thinks[sid] = box;
      put(box);
    }
    var b = box.querySelector('.think-full');
    var br = box.querySelector('.think-brief');
    if (b) b.textContent = text;
    if (br) br.textContent = text.length > 90 ? text.slice(0, 90) + '…' : text;
    toBottom();
  }

  // 工具卡片。用 class="card tap" 是为了蹭现有的详情弹窗：
  // 那个 handler 认 .card.tap 和 data-detail，不用再写一遗。
  // ── 记忆来源卡片（对齐 Aru 那个「记忆来源」面板）──
  // 召回那段文本的样子：
  //   [leto]
  //   允朔：命中的那句
  //   · 0.70 · 12-08 18:39
  //   允朔：前一句
  //   小满：后一句
  // 按 [窗口] 切卡片；第一句是命中，第二行是权重和日期。
  function parseMemo(raw) {
    var seg = String(raw || '');
    var from = seg.indexOf('<recalled>');
    var to = seg.indexOf('</recalled>');
    var body = from >= 0 && to > from ? seg.slice(from + 10, to) : seg;
    var out = [];
    var cur = null;
    body.split('\\n').forEach(function (line) {
      var s = line.trim();
      if (!s) return;
      if (/^\u8fd9\u51e0\u4ef6\u662f/.test(s)) return;
      var m = /^\\[([^\\]]+)\\]$/.exec(s);
      if (m) { cur = { win: m[1], hit: '', meta: '', ctx: [] }; out.push(cur); return; }
      if (!cur) { cur = { win: '\u67d0\u5904', hit: '', meta: '', ctx: [] }; out.push(cur); }
      if (s.charAt(0) === '\u00b7') { cur.meta = s.slice(1).trim(); return; }
      if (!cur.hit) { cur.hit = s; return; }
      cur.ctx.push(s);
    });
    return out.filter(function (c) { return c.hit; });
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function memHtml(cards) {
    var parts = ['<div class="mem-sum"><strong>' + cards.length + ' \u6761\u6765\u6e90</strong><br>'
      + '\u8fd9\u6761\u56de\u590d\u5b9e\u9645\u9001\u5165\u8bf7\u6c42\u7684\u8de8\u5bf9\u8bdd\u53ec\u56de\u548c\u603b\u7ed3\u6750\u6599\u3002</div>'];
    cards.forEach(function (c, i) {
      var bits = String(c.meta || '').split('\u00b7').map(function (x) { return x.trim(); }).filter(Boolean);
      var weight = bits[0] || '';
      var when = bits[1] || '';
      var day = when.split(' ')[0] || '';
      var count = c.ctx.length + 1;
      var h = ['<div class="mem" data-i="' + i + '">'];
      h.push('<div class="mem-k">\u5339\u914d\u7684\u4e0a\u4e0b\u6587</div>');
      h.push('<div class="mem-h">[' + esc(c.win) + ']' + (when ? ' \u00b7 ' + esc(when) : '') + '</div>');
      h.push('<p class="mem-hit">' + esc(c.hit) + '</p>');
      if (c.ctx.length) {
        h.push('<div class="mem-ctx">');
        c.ctx.slice(0, 2).forEach(function (line) { h.push('<p>' + esc(line) + '</p>'); });
        if (c.ctx.length > 2) {
          h.push('<p class="mem-more">\u8fd8\u6709 ' + (c.ctx.length - 2) + ' \u53e5\uff0c\u70b9\u4e0b\u9762\u770b</p>');
        }
        h.push('</div>');
      }
      h.push('<div class="mem-chips">'
        + '<span class="mem-chip">' + count + ' \u6761\u539f\u6d88\u606f</span>'
        + (weight ? '<span class="mem-chip">\u6392\u5e8f\u6743\u91cd ' + esc(weight) + '</span>' : '')
        + (day ? '<span class="mem-chip">' + esc(day) + '</span>' : '')
        + '</div>');
      var q = c.hit.indexOf('\uff1a') >= 0 ? c.hit.slice(c.hit.indexOf('\uff1a') + 1) : c.hit;
      h.push('<a class="mem-src" href="/chat/source?q=' + encodeURIComponent(q.slice(0, 48)) +
        '">\u21b3 \u6253\u5f00\u6765\u6e90\u5bf9\u8bdd</a>');
      h.push('<div class="mem-acts" data-text="' + esc(c.hit) + '">'
        + '<button type="button" data-fb="useful">\u25b3 \u6709\u7528</button>'
        + '<button type="button" data-fb="irrelevant">\u2298 \u4e0d\u76f8\u5173</button>'
        + '<button type="button" data-fb="less">\u2296 \u5c11\u63d0</button>'
        + '<button type="button" data-fb="outdated">\u26a0 \u5df2\u8fc7\u65f6</button>'
        + '</div>');
      h.push('</div>');
      parts.push(h.join(''));
    });
    return parts.join('');
  }

  // 造一张「卡片」，但不插进消息流——调用方决定放哪儿。
  function makeCard(d) {
    var id = d.id || ('t' + Date.now() + '-' + Math.random().toString(36).slice(2, 6));
    var has = !!d.detail;
    if (has) details[id] = d.detail;
    var el = document.createElement(has ? 'button' : 'div');
    el.className = 'card tool' + (has ? ' tap' : '');
    if (has) {
      el.type = 'button';
      el.setAttribute('data-detail', id);
    }
    var b = document.createElement('span');
    b.className = 'card-body';
    b.textContent = d.label || '\u7528\u4e86\u4e2a\u5de5\u5177';
    el.appendChild(b);
    if (has) {
      var m = document.createElement('span');
      m.className = 'card-more';
      m.setAttribute('aria-hidden', 'true');
      m.textContent = '\u203a';
      el.appendChild(m);
    }
    return el;
  }

  function toolCard(d) {
    put(makeCard(d));
    toBottom();
  }

  function onFrame(d) {
    if (!d || typeof d !== 'object') return;
    if (d.type === 'ping' || d.type === 'reaction') return;
    if (d.type === 'typing') { if (!d.active) generating = false; setTyping(!!d.active); return; }
    if (d.type === 'reply_delta') {
      var sid = d.stream_id || 'one';
      var b = drafts[sid];
      if (!b) {
        b = group('ai', '', Date.now(), { draft: true });
        if (!b) return;
        drafts[sid] = b;
      }
      if (d.done) {
        var text = d.final_text || b.textContent || '';
        var g = b.closest ? b.closest('.grp') : null;
        if (g && g.parentNode) g.parentNode.removeChild(g);
        delete drafts[sid];
        generating = false;
        setTyping(false);
        // 思考和行动等回完再一起挂上去：生成时不流式显示，先只转个圈（12-09 小满）
        if (text.trim()) {
          var thinkChip = traceOf({ reasoning: d.reasoning || '', tools: Array.isArray(d.tools) ? d.tools : [], ts: Date.now() });
          var newBub = group('ai', text, Date.now());
          var newGrp = newBub && newBub.closest ? newBub.closest('.grp') : null;
          if (newGrp) {
            newGrp.__trace = { reasoning: d.reasoning || '', tools: Array.isArray(d.tools) ? d.tools : [], recalled: d.recalled || '' };
            if (thinkChip) {
              var lw = newGrp.querySelector('.who');
              if (lw) lw.appendChild(thinkChip);
            }
          }
        }
        // 把任何残留的「想了想 ···」扫掉
        var strays = stream.querySelectorAll('.typing');
        for (var si = 0; si < strays.length; si++) if (strays[si].parentNode) strays[si].parentNode.removeChild(strays[si]);
        typingEl = null;
        toBottom();
      } else if (typeof d.text === 'string') {
        // text 可能是累计的也可能是增量的，两种都兜着
        var cur = b.textContent || '';
        b.textContent = d.text.indexOf(cur) === 0 ? d.text : cur + d.text;
        toBottom();
      }
      return;
    }
    if (d.type === 'thinking') {
      // 生成过程中不流式显示思考链；也不要在这里点亮指示器——
      // 它只由 typing 事件开关，否则回完了还会阴魂不散（12-09 小满）。
      return;
    }
    if (d.type === 'tool') {
      // 工具调用不再在外面单独出卡片——它已经在「想了想」面板里了（12-09 小满）
      return;
    }
    if (d.type) return;
    add(d);
  }

  // 按钮：输入框有字 = 发送，空着 = 让他回复。同一个键。
  function syncBtn() {
    if (!btn) return;
    var has = input && input.value.trim().length > 0;
    if (has) {
      btn.textContent = '↑';
      btn.disabled = false;
      btn.setAttribute('data-act', 'send');
      btn.setAttribute('aria-label', '发送');
    } else if (pendingN > 0) {
      btn.textContent = '让' + who.ai.name + '回复';
      btn.disabled = false;
      btn.setAttribute('data-act', 'flush');
      btn.setAttribute('aria-label', '让他读这些话并回复');
    } else {
      btn.textContent = '↑';
      btn.disabled = true;
      btn.removeAttribute('data-act');
    }
    fitBottom();
  }

  // ── 开场：卡片 + 历史 + 攒着的，按时间排好再画 ──
  var cards = [];
  try {
    var tag = document.querySelector('[data-cards]');
    if (tag) cards = JSON.parse(tag.textContent || '[]');
  } catch (e) { cards = []; }

  var winId = (function () {
    var s = document.querySelector('[data-stream]');
    var v = s && s.getAttribute('data-win');
    return v ? '?window=' + encodeURIComponent(v) : '';
  })();

  // 从「打开来源对话」跳进来会带 ?at=<ts>：这一段要取那条附近的，不是最后八十条。
  var atParam = (function () {
    var m = /[?&]at=(\\d+)/.exec(location.search);
    return m ? m[1] : '';
  })();
  fetch('/chat/api/history' + winId + (atParam ? (winId ? '&' : '?') + 'at=' + atParam : ''), { credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      var all = (d && d.messages) || [];
      // relay 给的是从早到晚的全部，这儿只要最后这些。
      // 别用接口的 limit——那个是从头取，取到的全是旧的。
      var msgs = all.length > 80 ? all.slice(all.length - 80) : all;
      // seen 要标全部，不只是画出来的那八十条——
      // 否则 SSE 把一条旧消息再推一遍时会被当成新的。
      for (var i = 0; i < all.length; i++) {
        if (all[i].id != null) seen[all[i].id] = 1;
      }
      return fetch('/chat/api/pending' + winId, { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (p) { return { msgs: msgs, pend: (p && p.pending) || [] }; })
        .catch(function () { return { msgs: msgs, pend: [] }; });
    })
    .then(function (all) {
      if (!all) return;
      var items = [];
      var i;
      for (i = 0; i < cards.length; i++) {
        items.push({ t: 'card', ts: normTs(cards[i].ts), c: cards[i] });
      }
      for (i = 0; i < all.msgs.length; i++) {
        items.push({ t: 'msg', ts: msgTs(all.msgs[i]), m: all.msgs[i] });
      }
      for (i = 0; i < all.pend.length; i++) {
        items.push({
          t: 'pending', ts: normTs(all.pend[i].created_at),
          id: all.pend[i].id, text: all.pend[i].text
        });
      }
      // 消息一条时间也没有的话（字段名全没猜对），按 relay 给的原顺序摆在最后——
      // 它本来就是按时间排的，而卡片都是过去的事。比全排最前强。
      var maxCard = 0;
      for (i = 0; i < items.length; i++) {
        if (items[i].t === 'card' && items[i].ts > maxCard) maxCard = items[i].ts;
      }
      var noTs = 0;
      for (i = 0; i < items.length; i++) {
        if (items[i].t === 'msg' && !items[i].ts) {
          items[i].ts = maxCard + 1 + noTs;
          noTs++;
        }
      }
      if (noTs) {
        console.warn('chat: ' + noTs + ' 条消息没读到时间，按 relay 原顺序摆在卡片后面');
      }
      items.sort(function (a, b) { return a.ts - b.ts; });
      for (i = 0; i < items.length; i++) paint(items[i]);
      pendingN = all.pend.length;
      syncBtn();
      fitBottom();
      lockBottom();
      // 往上翻：先只画最近这一段，想看更早的点一下往上加载一页（12-09）。
      oldestTs = msgTs(all.msgs[0]) || 0;
      addOlderBtn(all.msgs.length > 0);
      // 从「打开来源对话」跳进来时带着 ?at=<那条消息的时间>：
      // 滚到它跟前、闪一下。找不到就什么都不做（可能是太老、没在最近 80 条里）。
      (function () {
        var m = /[?&]at=(\\d+)/.exec(location.search);
        if (!m) return;
        var want = Number(m[1]);
        var best = null;
        var nodes = document.querySelectorAll('[data-ts]');
        for (var i = 0; i < nodes.length; i++) {
          var v = Number(nodes[i].getAttribute('data-ts'));
          if (!v) continue;
          if (!best || Math.abs(v - want) < Math.abs(best.v - want)) best = { el: nodes[i], v: v };
        }
        if (!best) return;
        best.el.scrollIntoView({ block: 'center' });
        best.el.classList.add('flash');
        setTimeout(function () { best.el.classList.remove('flash'); }, 2600);
      })();
    })
    .catch(function () {});

  try {
    var es = new EventSource('/chat/api/stream');
    es.onmessage = function (e) {
      if (!e.data) return;
      try { onFrame(JSON.parse(e.data)); } catch (err) {}
    };
    es.onerror = function () { setTyping(false); };
  } catch (err) {}

  // 点思考链展开 / 卡片详情 / 收回攒着的那条
  var sheet = document.querySelector('[data-sheet]');
  var sbox = sheet && sheet.querySelector('[data-sheet-body]');
  var swhen = sheet && sheet.querySelector('[data-sheet-when]');
  function closeSheet() {
    if (!sheet) return;
    sheet.classList.remove('on');
    document.body.style.overflow = '';
  }
  document.addEventListener('click', function (e) {
    if (!e.target.closest) return;
    var th = e.target.closest('[data-think]');
    if (th) { th.parentNode.classList.toggle('on'); return; }
    // 🧠 只看「这一轮用到的记忆」——思考链不在这儿（那个在「想了想」里）
    var brain = e.target.closest('[data-act-brain]');
    if (brain) {
      var bg = brain.closest('.grp');
      var tr = bg && bg.__trace;
      var rec = tr && tr.recalled ? String(tr.recalled) : '';
      var html = '';
      var cards = rec ? parseMemo(rec) : [];
      if (cards.length) {
        html = memHtml(cards);
      } else {
        html = '<div class="mem-sum">\u8fd9\u4e00\u8f6e\u6ca1\u6709\u53ec\u56de\u8bb0\u5fc6\u3002\u4ed6\u8bf4\u7684\u4e8b\u5982\u679c\u4e0d\u5728\u8fd9\u4e2a\u7a97\u91cc\uff0c\u5c31\u662f\u4ed6\u81ea\u5df1\u7f16\u7684\u3002</div>';
      }
      sbox.innerHTML = html;
      if (swhen) swhen.textContent = '';
      sheet.classList.add('on');
      document.body.style.overflow = 'hidden';
      return;
    }
    // 输入框左边那个「+」
    if (e.target.closest('[data-plus]')) { openPlus(); return; }
    var pick = e.target.closest('[data-pick]');
    if (pick) { pickThing(pick.getAttribute('data-pick')); return; }
    var mt = e.target.closest('[data-mcp-toggle]');
    if (mt) {
      var mn = mt.getAttribute('data-mcp-toggle');
      var on = !mt.classList.contains('on');
      mt.classList.toggle('on', on);
      fetch('/chat/api/mcp-toggle', { method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: mn, on: on }) }).catch(function () {});
      return;
    }    var delBtn = e.target.closest('[data-act-del]');
    if (delBtn) {
      var dg = delBtn.closest('.grp');
      if (!dg) return;
      if (!confirm('删掉这条？')) return;
      var dts = dg.getAttribute('data-ts');
      fetch('/chat/api/delete-message', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ts: dts })
      })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d || !d.ok) { toast('没删掉'); return; }
          if (dg.parentNode) dg.parentNode.removeChild(dg);
          toast('删了');
        })
        .catch(function () { toast('没删掉'); });
      return;
    }
    // 点气泡本身：出/收那两个小按钮
    var grp = e.target.closest('.grp');
    if (grp && !e.target.closest('.card') && !e.target.closest('a')) {
      var wasOn = grp.classList.contains('on');
      var allOn = document.querySelectorAll('.grp.on');
      for (var qi = 0; qi < allOn.length; qi++) allOn[qi].classList.remove('on');
      if (!wasOn) grp.classList.add('on');
      return;
    }
    // 面板里「展开全文」
    var more = e.target.closest('[data-thinkmore]');
    if (more) {
      var rest = more.parentNode.querySelector('.tr-rest');
      if (rest) {
        rest.hidden = !rest.hidden;
        more.textContent = rest.hidden ? '\u5c55\u5f00\u5168\u6587' : '\u6536\u8d77';
      }
      return;
    }
    // 「下轮不发给模型」：记在服务端，下一轮的 tool_result 就不带内容了
    var om = e.target.closest('[data-omit]');
    if (om) {
      var nm = om.getAttribute('data-omit');
      om.disabled = true;
      fetch('/chat/api/tool-omit', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: nm, omitted: true })
      })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          om.disabled = false;
          if (d && d.ok) { om.textContent = '已设：下轮不发给模型'; om.classList.add('on'); }
          else { om.textContent = '没设上'; }
        })
        .catch(function () { om.disabled = false; om.textContent = '没设上'; });
      return;
    }
    // 记忆来源卡片上的四个反馈按钮：记下来，下次召回按它筛（见 memory-vectors）。
    var fbtn = e.target.closest('[data-fb]');
    if (fbtn) {
      var box = fbtn.closest('.mem-acts');
      var text = box ? box.getAttribute('data-text') : '';
      fetch('/chat/api/memory-feedback', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: text, action: fbtn.getAttribute('data-fb') })
      })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d || !d.ok) { toast('没记下'); return; }
          var mem = fbtn.closest('.mem');
          if (mem) mem.classList.add('done');
        })
        .catch(function () { toast('没记下'); });
      return;
    }
    var card = e.target.closest('.card.tap');
    if (card && sheet && sbox) {
      var id = card.getAttribute('data-detail');
      var val = details[id];
      if (val && typeof val === 'object' && val.html) sbox.innerHTML = val.html;
      else sbox.textContent = val || '';
      var w = card.querySelector('.card-when');
      if (swhen) swhen.textContent = w ? w.textContent : '';
      sheet.classList.add('on');
      document.body.style.overflow = 'hidden';
      return;
    }
    if (e.target.closest('[data-sheet-x]') || e.target === sheet) { closeSheet(); return; }
    var dp = e.target.closest('[data-drop]');
    if (!dp) return;
    fetch('/chat/api/pending/' + dp.getAttribute('data-drop') + '/drop',
      { method: 'POST', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.dropped) return;
        var g = dp.closest('.grp');
        if (g && g.parentNode) g.parentNode.removeChild(g);
        pendingN = d.pending;
        syncBtn();
      })
      .catch(function () {});
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });

  // ── 长按菜单：编辑 / 删除 / 复制 ──
  //
  // 小满 10-30：「消息长按编辑/删除」。
  //
  // 能改能删的只有攒着还没递出去的（组上有 data-pid）。
  // 已经递出去的只给复制：它进了 relay 的库和他的上文，
  // 在网页上抹掉只是自己看不见——那是假的删除，比不给更坏。
  var lpMask = document.createElement('div');
  lpMask.className = 'lp-mask';
  document.body.appendChild(lpMask);

  function lpClose() {
    lpMask.classList.remove('on');
    lpMask.innerHTML = '';
  }

  function lpItem(box, label, cls, fn) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'lp-item' + (cls ? ' ' + cls : '');
    b.textContent = label;
    if (fn) {
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        fn();
      });
    }
    box.appendChild(b);
  }

  function lpCopy(full) {
    try {
      if (navigator.clipboard) navigator.clipboard.writeText(full);
      else {
        var ta = document.createElement('textarea');
        ta.value = full;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      toast('复制好了');
    } catch (err) {
      toast('复制没成');
    }
    lpClose();
  }

  function lpDrop(g, pid) {
    fetch('/chat/api/pending/' + pid + '/drop',
      { method: 'POST', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        lpClose();
        if (!d || !d.dropped) return;
        if (g && g.parentNode) g.parentNode.removeChild(g);
        pendingN = d.pending;
        syncBtn();
      })
      .catch(function () {
        lpClose();
        toast('没删掉');
      });
  }

  function lpEdit(g, pid, full) {
    lpMask.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'lp-edit';
    var ta = document.createElement('textarea');
    ta.value = full;
    box.appendChild(ta);

    var row = document.createElement('div');
    row.className = 'lp-row';
    var cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = '不改了';
    cancel.addEventListener('click', function (ev) {
      ev.stopPropagation();
      lpClose();
    });
    var save = document.createElement('button');
    save.type = 'button';
    save.className = 'main';
    save.textContent = '存';
    save.addEventListener('click', function (ev) {
      ev.stopPropagation();
      var text = ta.value.trim();
      if (!text) return;
      save.disabled = true;
      var where = g.nextSibling;
      var parent = g.parentNode;
      var ts = g.getAttribute('data-ts');
      fetch('/chat/api/pending/' + pid + '/edit', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: text })
      })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          lpClose();
          if (!d || !d.edited) return;
          // 重画这一组：换行改了的话气泡数量也跟着变
          if (parent) parent.removeChild(g);
          var nb = group('human', text, ts ? Number(ts) : Date.now(),
            { wait: true, pid: pid, read: 'unread' });
          var moved = nb && nb.closest ? nb.closest('.grp') : null;
          // group 总把新组接在最后，这儿把它搬回原位
          if (moved && parent && where && where.parentNode === parent) {
            parent.insertBefore(moved, where);
          }
        })
        .catch(function () {
          lpClose();
          toast('没存上');
        });
    });
    row.appendChild(cancel);
    row.appendChild(save);
    box.appendChild(row);

    lpMask.appendChild(box);
    lpMask.classList.add('on');
    setTimeout(function () { ta.focus(); }, 60);
  }

  function lpOpen(g) {
    var pid = g.getAttribute('data-pid');
    var full = g.getAttribute('data-full') || '';
    lpMask.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'lp-box';
    if (pid) {
      lpItem(box, '编辑', '', function () { lpEdit(g, pid, full); });
      lpItem(box, '删除', 'danger', function () { lpDrop(g, pid); });
    } else {
      lpItem(box, '已经递给他了，改不了', 'off', null);
    }
    lpItem(box, '复制', '', function () { lpCopy(full); });
    lpMask.appendChild(box);
    lpMask.classList.add('on');
  }

  lpMask.addEventListener('click', function (e) {
    if (e.target === lpMask) lpClose();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') lpClose();
  });

  // 长按：按住 460ms、且指头没挪开超过 10px。
  // 没这两个条件，滚动列表时会误触。
  var lpTimer = null, lpX = 0, lpY = 0, lpFired = false;
  stream.addEventListener('pointerdown', function (e) {
    var g = e.target.closest ? e.target.closest('.grp.me') : null;
    if (!g) return;
    lpX = e.clientX;
    lpY = e.clientY;
    lpFired = false;
    clearTimeout(lpTimer);
    lpTimer = setTimeout(function () {
      lpFired = true;
      lpOpen(g);
    }, 460);
  });
  stream.addEventListener('pointermove', function (e) {
    if (!lpTimer) return;
    if (Math.abs(e.clientX - lpX) + Math.abs(e.clientY - lpY) > 10) {
      clearTimeout(lpTimer);
      lpTimer = null;
    }
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
    stream.addEventListener(ev, function () {
      clearTimeout(lpTimer);
      lpTimer = null;
    });
  });
  // 长按弹出菜单之后浏览器还会补一次 click，别让它把菜单立刻关掉
  stream.addEventListener('click', function (e) {
    if (lpFired) {
      e.preventDefault();
      e.stopPropagation();
      lpFired = false;
    }
  }, true);

  function doSend() {
    var text = input ? String(input.value || '').trim() : '';
    if (!text) return;
    // 只贴了一串图片地址：包成 ![](url)，气泡里就画成图（和 Aru 一个写法）
    if (/^https?:\\/\\/\\S+\\.(png|jpe?g|webp|gif)(\\?\\S*)?$/i.test(text)) {
      text = '![](' + text + ')';
    }
    if (input) input.value = '';
    // 先在本地画出来，不等往返 —— 打字发出去该立刻看见。
    // 半透是「还没递给他」，递出去之后才变实。
    var ph = group('human', text, Date.now(), { wait: true, read: 'unread' });
    toBottom();
    fetch('/chat/api/send', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: text })
    })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); })
      .then(function (d) {
        pendingN = d.pending;
        syncBtn();
        var g = ph && ph.closest ? ph.closest('.grp') : null;
        if (g && d.id) markPid(g, d.id);
      })
      .catch(function (err) { toast('没存下：' + err.message); });
    syncBtn();
  }

  function doFlush() {
    if (!btn) return;
    // 正在生成就别再点一次：两路同时跑会让指示器反复冒出来、页面来回跳（12-09）
    if (generating) return;
    generating = true;
    btn.disabled = true;
    fetch('/chat/api/flush', { method: 'POST', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d) { syncBtn(); return; }
        pendingN = d.remaining;
        syncBtn();
        if (d.error) { toast('没递出去：' + d.error); return; }
        // 递出去了：不再半透，未读改已读，小叉收走。
        // 时间不动——小满 10-30「预存好消息之后点击发送，时间不要更新为发送时间」。
        var waiting = stream.querySelectorAll('.grp.wait');
        var joined = [];
        for (var i = 0; i < waiting.length; i++) {
          waiting[i].classList.remove('wait');
          // 递出去了就不再是攒着的，长按菜单里的改/删跟着关掉
          waiting[i].removeAttribute('data-pid');
          var sn = waiting[i].querySelector('.seen');
          if (sn) { sn.textContent = '已读'; sn.classList.remove('unread'); }
          // 认领用整段原文，不是第一句
          var full = waiting[i].getAttribute('data-full');
          if (full) { mine.push(full); joined.push(full); }
        }
        // 攒着的是合成一条递出去的（见 chat-queue.js 的 flushPending），
        // 所以 SSE 推回来的是换行拼起来的整段——这个也要认领。
        if (joined.length > 1) mine.push(joined.join('\\n'));
        // 不要在这里点亮指示器：flush 的响应回来得比 SSE 晚，
        // 点亮了就没有人再收（12-09：刚生成完末尾又冒出来）
        toBottom();
      })
      .catch(function (err) { generating = false; syncBtn(); toast('没递出去：' + err.message); });
  }

  // ── 输入框左边的「+」：发图片 / 发文件 / MCP 开关 ──
  function openSheet(html) {
    sbox.innerHTML = html;
    if (swhen) swhen.textContent = '';
    sheet.classList.add('on');
    document.body.style.overflow = 'hidden';
  }

  function openPlus() {
    openSheet(
      '<div class="pm">' +
        '<button type="button" class="pitem" data-pick="image">\u53d1\u56fe\u7247</button>' +
        '<button type="button" class="pitem" data-pick="file">\u53d1\u6587\u4ef6</button>' +
        '<button type="button" class="pitem" data-pick="mcp">MCP \u5f00\u5173</button>' +
      '</div>'
    );
  }

  function pickThing(kind) {
    if (kind === 'mcp') return openMcp();
    var inp = document.createElement('input');
    inp.type = 'file';
    if (kind === 'image') inp.accept = 'image/*';
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0];
      if (!f) return;
      toast('上传中…');
      fetch('/chat/api/upload?name=' + encodeURIComponent(f.name), {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/octet-stream' }, body: f
      })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (!d || !d.ok) { toast('没传上去'); return; }
          if (input) {
            input.value = kind === 'image' ? '![](' + d.url + ')' : d.url;
          }
          closeSheet();
          doSend();
        })
        .catch(function () { toast('没传上去'); });
    });
    inp.click();
  }

  function openMcp() {
    fetch('/chat/api/mcp', { credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var list = (d && d.servers) || [];
        if (!list.length) { openSheet('<div class="pm"><div class="mrow">\u8fd8\u6ca1\u914d MCP</div></div>'); return; }
        var html = '<div class="pm">';
        for (var i = 0; i < list.length; i++) {
          html += '<div class="mrow"><span>' + esc(list[i].name) + '</span>' +
            '<span class="sw' + (list[i].on ? ' on' : '') + '" data-mcp-toggle="' + esc(list[i].name) + '"></span></div>';
        }
        html += '</div>';
        openSheet(html);
      })
      .catch(function () { toast('读不到 MCP 列表'); });
  }
  function act() {
    if (input && input.value.trim()) doSend();
    else if (pendingN > 0) doFlush();
  }

  if (form) {
    form.addEventListener('submit', function (e) { e.preventDefault(); act(); });
  }
  if (btn) {
    btn.addEventListener('click', function (e) { e.preventDefault(); act(); });
  }
  if (input) {
    input.addEventListener('input', syncBtn);
    input.addEventListener('focus', function () { setTimeout(function () { fitBottom(); toBottom(); }, 300); });
    input.addEventListener('blur', function () { setTimeout(fitBottom, 300); });
  }

  syncBtn();
  fitBottom();
  lockBottom();
  window.addEventListener('load', function () { fitBottom(); lockBottom(); });
  window.addEventListener('resize', fitBottom);
})();`;

function layout(title, style, body, script, opts) {
  const withTabs = !(opts && opts.tabs === false);
  return `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${escapeHtml(title)}</title>
<script>${HEAD_SCRIPT}</script>
<style>${style}${CHROME_CSS}${TABS_CSS}</style>
</head>
<body><main>${renderMenu(PREFIX)}${body}</main>
${withTabs ? renderTabs(PREFIX) : ''}
<script>${CHROME_SCRIPT}</script><script>${script}</script></body>
</html>`;
}

function renderList(list, now) {
  const newest = list[0];
  const last = latestLine(now);
  const items = list
    .map((w) => {
      const isNewest = newest && w.id === newest.id;
      return `<div class="win" data-win="${w.id}">
      <button type="button" class="win-del" data-del="${w.id}" aria-label="删掉这个窗">删除</button>
      <form class="win-del-form" data-del-form="${w.id}" method="POST"
        action="${PREFIX}/${w.id}/delete"
        onsubmit="return confirm('删掉这个窗？说过的话和做过的事都不删，它们并回上一个窗。')"></form>
      <div class="win-slide">
        <a class="win-go" href="${PREFIX}/${w.id}" data-hold="${w.id}">
          <span class="win-name">${escapeHtml(titleOf(w))}</span>
          <span class="win-when">${escapeHtml(formatDateTime(w.created_at).slice(5, 16))} 开的</span>
          ${(() => {
            const p = windowPreview(w.id);
            return `${p ? `<span class="win-last">${escapeHtml(p)}</span>` : ''}` +
              (isNewest ? `<span class="win-tag">新的都进这里</span>` : '');
          })()}
        </a>
      </div>
      <form class="rename" data-rename="${w.id}" method="POST" action="${PREFIX}/${w.id}/rename">
        <input type="text" name="title" value="${escapeHtml(w.title || '')}"
          placeholder="给这个窗起个名字" maxlength="${MAX_TITLE}" />
        <button type="submit">存</button>
      </form>
    </div>`;
    })
    .join('');
  return `<form class="new" method="POST" action="${PREFIX}/new">
    <button type="submit">＋ 开一个新窗</button>
  </form>
  ${items}
`;
}

// 卡片不再服务端直接写成 HTML：要和消息按时间混排，必须交给前端。
// < 转成 \u003c：正文里如果出现 </script> 会把这个标签提前打断。
function renderCards(cards) {
  const json = JSON.stringify(cards).replace(/</g, '\\u003c');
  return `<script type="application/json" data-cards>${json}</script>`;
}

export function registerChatRoutes(app, { requireBasicAuth }) {
  // 表单用 urlencoded，挂在这几条路由自己身上，不动全局
  const form = (req, res, next) => {
    if (req.body && typeof req.body === 'object' && Object.keys(req.body).length) return next();
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 4096) req.destroy();
    });
    req.on('end', () => {
      const out = {};
      for (const pair of raw.split('&')) {
        const eq = pair.indexOf('=');
        if (eq < 0) continue;
        const k = decodeURIComponent(pair.slice(0, eq).replace(/\+/g, ' '));
        const v = decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, ' '));
        out[k] = v;
      }
      req.body = out;
      next();
    });
    req.on('error', () => next());
  };

  app.post(`${PREFIX}/new`, requireBasicAuth, (req, res) => {
    try {
      const id = newWindow();
      console.log(`chat: 开了一个新窗 #${id}`);
      return res.redirect(302, `${PREFIX}/${id}`);
    } catch (err) {
      console.error('chat: 开新窗失败', err.message);
      return res.redirect(302, PREFIX);
    }
  });

  app.post(`${PREFIX}/:id/delete`, requireBasicAuth, (req, res) => {
    try {
      const r = dropWindow(Number(req.params.id));
      if (r.error) console.warn('chat: 没删成', r.error);
    } catch (err) {
      console.error('chat: 删窗失败', err.message);
    }
    return res.redirect(302, PREFIX);
  });

  app.post(`${PREFIX}/:id/rename`, requireBasicAuth, form, (req, res) => {
    const id = Number(req.params.id);
    try {
      if (Number.isInteger(id)) renameWindow(id, req.body?.title);
    } catch (err) {
      console.error('chat: 改名失败', err.message);
    }
    return res.redirect(302, PREFIX);
  });

  // 具体窗。放在列表路由前面，否则 /chat/12 会被列表那条接走
  app.get(`${PREFIX}/:id(\\d+)`, requireBasicAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const now = Date.now();
      const w = getWindow(Number(req.params.id));
      if (!w) return res.redirect(302, PREFIX);
      const list = listWindows();
      const isNewest = list.length && list[0].id === w.id;
      const cards = windowCards(w.id);
      // 头像和名字用动态页那同一份，不另开一套
      const ta = getProfile('assistant');
      const me = getProfile('user');

      res.send(
        layout(
          `${titleOf(w)} · 晨暮星`,
          ROOM_STYLE + lookCSS(),
          `<div class="room-top"><span class="room-name">${escapeHtml(titleOf(w))}</span></div>
      ${renderCards(cards)}
      <div class="stream" data-stream data-win="${w.id}"
        data-ta-name="${escapeHtml(ta.name)}" data-ta-av="${escapeHtml(ta.avatarUrl || '')}"
        data-me-name="${escapeHtml(me.name)}" data-me-av="${escapeHtml(me.avatarUrl || '')}"></div>
      <form class="composer" data-send onsubmit="return false">
        <button type="button" class="plus" data-plus aria-label="更多">+</button>
        <input type="text" placeholder="说点什么…" aria-label="输入" />
        <button type="submit" class="go" data-go aria-label="发送">↑</button>
      </form>
      <div class="tip" data-tip role="status"></div>
      <div class="sheet" data-sheet role="dialog" aria-modal="true">
        <div class="sheet-box">
          <div class="sheet-head">
            <span class="sheet-when" data-sheet-when></span>
            <button type="button" class="sheet-x" data-sheet-x aria-label="关闭">×</button>
          </div>
          <pre class="sheet-body" data-sheet-body></pre>
        </div>
      </div>`,
          ROOM_SCRIPT,
          { tabs: false } // 具体聊天窗里不挂底栏（12-09 小满）
        )
      );
    } catch (err) {
      console.error('chat room: 渲染失败', err);
      res.status(500).send(layout('出错了', ROOM_STYLE, '<p class="empty">这一页出错了。</p>', ''));
    }
  });

  // 打开来源对话：拿命中的那句去回查，把它前后各八条摆出来，命中的那条高亮。
  // 记忆来源卡片上的「打开来源对话」链到这里（见 memHtml）。
  app.get(`${PREFIX}/source`, requireBasicAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const q = String(req.query.q || '').trim().slice(0, 60);
      const page = (body) => layout('来源对话', SOURCE_STYLE, body, '');
      if (!q) {
        res.status(400).send(page('<p class="empty">没给要找哪一句。</p>'));
        return;
      }
      const pick = (sql, args) => {
        try {
          return db.prepare(sql).all(...args);
        } catch {
          return [];
        }
      };
      const pat = `%${q}%`;
      const hit =
        db.prepare('SELECT ts FROM conversation_log WHERE content LIKE ? ORDER BY ts DESC LIMIT 1').get(pat) ||
        db.prepare('SELECT ts FROM conversation_archive WHERE content LIKE ? ORDER BY ts DESC LIMIT 1').get(pat);
      if (!hit) {
        res.status(404).send(page(`<p class="empty">没找到「${escapeHtml(q)}」那句原话。</p>`));
        return;
      }
      const ts = Number(hit.ts);

      // 先试直接跳进那个对话窗口（小满 12-09：人家 Aru 点开就是对话窗口本身）。
      // 窗口管的是时间段 [created_at, 下一个更新的窗)，找最大的那个 <= 这句的时间。
      try {
        const wins = listWindows();
        if (wins.length) {
          let target = null;
          for (const w of wins) {
            if (Number(w.created_at) <= ts) {
              target = w;
              break;
            }
          }
          if (!target) target = wins[wins.length - 1];
          if (target) {
            res.redirect(302, `${PREFIX}/${target.id}?at=${ts}`);
            return;
          }
        }
      } catch (err) {
        console.error('chat source: 找不到窗口，退回来源页', err.message);
      }
      const cols = 'ts, speaker, content';
      const before = [
        ...pick(`SELECT ${cols} FROM conversation_log WHERE ts < ? ORDER BY ts DESC LIMIT 8`, [ts]),
        ...pick(`SELECT ${cols} FROM conversation_archive WHERE ts < ? ORDER BY ts DESC LIMIT 8`, [ts]),
      ]
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 8)
        .reverse();
      const selfRow =
        pick(`SELECT ${cols} FROM conversation_log WHERE ts = ? LIMIT 1`, [ts])[0] ||
        pick(`SELECT ${cols} FROM conversation_archive WHERE ts = ? LIMIT 1`, [ts])[0];
      const after = [
        ...pick(`SELECT ${cols} FROM conversation_log WHERE ts > ? ORDER BY ts ASC LIMIT 8`, [ts]),
        ...pick(`SELECT ${cols} FROM conversation_archive WHERE ts > ? ORDER BY ts ASC LIMIT 8`, [ts]),
      ]
        .sort((a, b) => a.ts - b.ts)
        .slice(0, 8);
      const rows = [...before, ...(selfRow ? [selfRow] : []), ...after];
      const html = rows
        .map((r) => {
          const hl = Number(r.ts) === ts;
          return `<div class="m${hl ? ' hl' : ''}">
            <div class="m-h">${escapeHtml(formatDateTime(r.ts))} · ${escapeHtml(r.speaker || '')}</div>
            <p class="m-t">${escapeHtml(String(r.content || ''))}</p>
          </div>`;
        })
        .join('');
      res.send(
        page(`<p class="sub">「${escapeHtml(q)}」前后几段 · 高亮的是被想起来的那条</p>
          <div>${html}</div>
          <a class="back" href="javascript:history.back()">‹ 回去</a>`)
      );
    } catch (err) {
      console.error('chat source: 渲染失败', err);
      res.status(500).send(layout('出错了', SOURCE_STYLE, '<p class="empty">这一页出错了。</p>', ''));
    }
  });

  // 窗口列表
  app.get(PREFIX, requireBasicAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const now = Date.now();
      const list = ensureWindow();
      res.send(layout('聊天 · 晨暮星', LIST_STYLE, renderList(list, now), LIST_SCRIPT));
    } catch (err) {
      console.error('chat list: 渲染失败', err);
      res.status(500).send(layout('出错了', LIST_STYLE, '<p class="foot">这一页出错了。</p>', ''));
    }
  });

  console.log(`chat: 聊天两层（${PREFIX} 列表，${PREFIX}/<id> 具体窗），发出去先攒着`);
  return { enabled: true };
}
