// 日记页 /diary：heartbeat 自动写的日记，换成晨暮星的样子。只读，不改 heartbeat 的任何东西。
// heartbeat 把日记存成一天一个 .md 文件（YYYY-MM-DD.md），每篇是「## YYYY-MM-DD HH:mm」开头的一段。
// 目录在 .env 的 HEARTBEAT_DIARY_DIR 里配（绝对路径）；没配就不挂这个页面，/diary 还是跳回动态页。
// 标题那块和梦境、心绪、动态一样，从 page-title.js 拿（跳星星 + 晨暮星 + 英文✦中文）。
// 顶上那张卡片是 heartbeat 的运行状态（Gateway 运行了多久、Auto Wakeup 上次心跳），从 heartbeat 管理页读过来。
// vesper.js 里挂载：registerDiaryRoutes(app, { requireBasicAuth })，要挂在动态页路由之前。
import fs from 'fs';
import db from './state.js';
import path from 'path';
import { pad, wallParts, parseDate, parseMonth, daysInMonth, firstWeekday } from './wall-time.js';
import { renderMenu, HEAD_SCRIPT, CHROME_CSS, CHROME_SCRIPT, diaryDir } from './page-chrome.js';
import { renderPageTitle, PAGE_TITLE_CSS } from './page-title.js';

const FILE_RE = /^(\d{4})-(\d{2})-(\d{2})\.md$/;
// 每篇的开头：heartbeat 写的「## 2026-10-01 07:34」。正文里 TA 自己写的「## 小标题」不算新的一篇
const ENTRY_HEAD_RE = /^##[ \t]+(\d{4}-\d{2}-\d{2}[ T]\d{1,2}:\d{2}[^\n]*)$/m;
// 一天的日记最多读这么多，再多就截断（正常一天几 KB）
const MAX_FILE_BYTES = 512 * 1024;
// 读 heartbeat 状态最多等这么久，超时就当连不上，不拖慢日记页
const STATUS_TIMEOUT_MS = 3000;
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

const env = (k) => String(process.env[k] ?? '').trim();

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ymd = (p) => `${p.y}-${pad(p.m)}-${pad(p.d)}`;

function shiftMonth(y, m, delta) {
  const t = new Date(Date.UTC(y, m - 1 + delta, 1));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1 };
}

const dayUrl = (key) => `/diary?day=${key}`;
const monthUrl = (y, m) => `/diary?month=${y}-${pad(m)}&open=1`;

// 有日记的日子，新的在前。目录还不存在就当没有
// 记忆库里的日记（memory_journal）。12-09 起一天一篇写在这儿，
// 页面优先读它；库里还没有的旧日子再回退到 heartbeat 的 .md 文件。
function dbDays() {
  try {
    return db
      .prepare('SELECT DISTINCT day FROM memory_journal ORDER BY day DESC')
      .all()
      .map((r) => String(r.day));
  } catch {
    return [];
  }
}

function dbEntry(key) {
  try {
    const row = db
      .prepare('SELECT day, content FROM memory_journal WHERE day = ? ORDER BY created_at DESC LIMIT 1')
      .get(key);
    if (!row) return null;
    const body = String(row.content ?? '').trim();
    if (!body) return null;
    return { when: `## ${key} 00:00`, body };
  } catch {
    return null;
  }
}

function listDays(dir) {
  // 12-10 小满：日记不链 heartbeat 了，只看记忆库里我们自己写的那些。
  // （旧的 .md 还在磁盘上，但不再读、也不再混进列表）
  void dir;
  return dbDays().sort().reverse();
}

// 一天的日记拆成一篇篇：「## 日期 时间」是每篇的开头，前面没有标题的部分也算一篇
function readEntries(dir, key) {
  // 记忆库里先看：一天一篇就存在那儿
  const fromDb = dbEntry(key);
  if (fromDb) return { entries: [fromDb], truncated: false };
  // 12-10：不再回退到 heartbeat 的 .md。库里没有就是没有。
  void dir;
  return { entries: [], truncated: false };
}

// 标题里有时间就只显示时间（"2026-10-01 07:34" → "07:34"）
function entryTime(when) {
  const m = /(\d{1,2}:\d{2})/.exec(when);
  return m ? m[1] : when;
}

// 正文转义后保留换行。「# 小标题」一行和 **加粗** 显示成加粗，别的 Markdown 原样显示
function formatBody(text) {
  return escapeHtml(text)
    .replace(/^#{1,6}[ \t]+(.+)$/gm, '<b>$1</b>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
}

// ---------- heartbeat 运行状态 ----------
// heartbeat 只在管理页上显示这两行（心跳时间存在它的内存里，没有单独的接口），所以带它的管理页账号去读那一页，
// 只取「Gateway」「Auto Wakeup」两行文字，别的内容不看也不存。
// 没填账号密码时只能问它的 /healthz，知道 Gateway 在不在。

function heartbeatAdminUrl() {
  const explicit = env('HEARTBEAT_ADMIN_URL');
  if (explicit) return explicit;
  try {
    return new URL('/admin', env('HEARTBEAT_EVENT_URL') || 'http://localhost:3000').href;
  } catch {
    return 'http://localhost:3000/admin';
  }
}

// 管理页里是 <p>Gateway <strong>运行中 (123秒)</strong></p> 这样的一行
function pickStatus(html, label) {
  const m = new RegExp('<p>\\s*' + label + '\\s*<strong>([\\s\\S]*?)</strong>', 'i').exec(html);
  return m ? m[1].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() : '';
}

async function readHeartbeatStatus() {
  const adminUrl = heartbeatAdminUrl();
  const user = env('HEARTBEAT_ADMIN_USER');
  const pass = env('HEARTBEAT_ADMIN_PASSWORD');
  try {
    if (!user || !pass) {
      const r = await fetch(new URL('/healthz', adminUrl), { signal: AbortSignal.timeout(STATUS_TIMEOUT_MS) });
      return {
        gateway: r.ok ? '运行中' : `出错了（${r.status}）`,
        down: !r.ok,
        hint: '在 .env 填上 HEARTBEAT_ADMIN_USER / HEARTBEAT_ADMIN_PASSWORD，这里就能看到运行时长和上次心跳',
      };
    }
    const r = await fetch(adminUrl, {
      headers: { authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` },
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    });
    if (r.status === 401) {
      return { gateway: '运行中', hint: 'heartbeat 管理页的账号密码对不上，看一下 HEARTBEAT_ADMIN_USER / HEARTBEAT_ADMIN_PASSWORD' };
    }
    if (!r.ok) return { gateway: `出错了（${r.status}）`, down: true };
    const html = await r.text();
    return { gateway: pickStatus(html, 'Gateway') || '运行中', wakeup: pickStatus(html, 'Auto Wakeup') || '看不到' };
  } catch {
    return { gateway: '连不上', down: true };
  }
}

function renderHeartbeatStatus(s) {
  const line = (label, value, off) =>
    `<p><span class="hb-label" lang="en">${label}</span> <span${off ? ' class="hb-off"' : ''}>${escapeHtml(value)}</span></p>`;
  return `<section class="card hb-status" aria-label="heartbeat 运行状态">
    ${line('Gateway', s.gateway, s.down)}
    ${s.wakeup ? line('Auto Wakeup', s.wakeup, /离线|未启动|看不到/.test(s.wakeup)) : ''}
    ${s.hint ? `<p class="hb-hint">${escapeHtml(s.hint)}</p>` : ''}
  </section>`;
}

// ---------- 页面 ----------

// 日期那一块：大号日 + 年月 + 星期 + 篇数（照 Aru 的样子，12-10 小满）
function renderDayHead(selected, count) {
  const names = ['日', '一', '二', '三', '四', '五', '六'];
  const wd = new Date(selected.y, selected.m - 1, selected.d).getDay();
  return `<section class="dh">
    <div class="dh-left">
      <span class="dh-d">${selected.d}</span><span class="dh-unit">日</span>
    </div>
    <div class="dh-mid">
      <p class="dh-ym">${selected.y}年${selected.m}月</p>
      <p class="dh-wd">星期${names[wd]}</p>
    </div>
    <div class="dh-right"><span class="dh-n">${count}</span> 篇</div>
  </section>`;
}
function renderCalendar({ y, m, today, selected, marked, open }) {
  const prev = shiftMonth(y, m, -1);
  const next = shiftMonth(y, m, 1);
  const todayKey = ymd(today);
  const selectedKey = selected ? ymd(selected) : '';
  const cells = [];
  for (let i = 0; i < firstWeekday(y, m); i++) cells.push('<td></td>');
  for (let d = 1; d <= daysInMonth(y, m); d++) {
    const key = `${y}-${pad(m)}-${pad(d)}`;
    const has = marked.has(key);
    const isToday = key === todayKey;
    const isSelected = key === selectedKey;
    const cls = ['day', has ? 'has' : '', isToday ? 'today' : '', isSelected ? 'selected' : ''].filter(Boolean).join(' ');
    const label = `${m} 月 ${d} 日${isToday ? '，今天' : ''}${has ? '，有日记' : ''}`;
    cells.push(
      `<td><a class="${cls}" href="${dayUrl(key)}" aria-label="${label}"${isSelected ? ' aria-current="date"' : ''}><span aria-hidden="true">${d}</span>${has ? '<i class="dot" aria-hidden="true"></i>' : ''}</a></td>`
    );
  }
  while (cells.length % 7) cells.push('<td></td>');
  const rows = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(`<tr>${cells.slice(i, i + 7).join('')}</tr>`);
  return `<section class="card cal-card" aria-label="日历">
    <a class="cal-nav cal-prev" href="${monthUrl(prev.y, prev.m)}" aria-label="上个月">‹</a>
    <a class="cal-nav cal-next" href="${monthUrl(next.y, next.m)}" aria-label="下个月">›</a>
    <details class="cal-fold"${open ? ' open' : ''}>
      <summary><h2 class="cal-title">${y} 年 ${m} 月</h2><span class="cal-caret" aria-hidden="true">▾</span><span class="sr-only">，点开看日期</span></summary>
      <div class="cal-body">
        <table class="cal">
          <thead><tr>${WEEKDAYS.map((w) => `<th scope="col">${w}</th>`).join('')}</tr></thead>
          <tbody>${rows.join('')}</tbody>
        </table>
      </div>
    </details>
  </section>`;
}

// 一篇日记：平时只露出时间，点开看全文
function renderEntry(e) {
  const when = e.when ? entryTime(e.when) : '没写时间的一段';
  return `<details class="entry">
    <summary class="entry-head"><span class="entry-when"><span aria-hidden="true">✦ </span>${escapeHtml(when)}</span><span class="entry-caret" aria-hidden="true">▾</span><span class="sr-only">，点开看全文</span></summary>
    <div class="entry-body">${formatBody(e.body)}</div>
  </details>`;
}

// 前一篇 / 后一篇：跳到有日记的那一天，不是简单的前一天后一天
function renderDayNav(days, key) {
  const older = days.find((d) => d < key);
  const newer = [...days].reverse().find((d) => d > key);
  const link = (d, text, cls) =>
    d ? `<a class="day-nav-link ${cls}" href="${dayUrl(d)}">${text}</a>` : `<span class="day-nav-link ${cls} off" aria-hidden="true">${text}</span>`;
  return `<nav class="day-nav" aria-label="翻日记">${link(older, '‹ 前一篇', 'prev')}${link(newer, '后一篇 ›', 'next')}</nav>`;
}

const STYLE = `
  :root { --ink: #252525; --muted: #5e5e5e; --accent: #4d4d4d; --gold: #818181; --card: #fdfdfd; --line: #e2e2e2; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; color: var(--ink); font-family: -apple-system, "PingFang SC", "Helvetica Neue", sans-serif;
    background: linear-gradient(180deg, #eaeaea 0%, #f2f2f2 55%, #f9f9f9 100%); }
  main { max-width: 600px; margin: 0 auto; padding: 28px 16px 48px; }
  .hero { margin: 10px 0 20px; }
  .card { background: var(--card); border-radius: 16px; padding: 16px; margin-bottom: 14px; box-shadow: 0 1px 3px rgba(39, 39, 39, 0.08); }
  .notice { font-size: 14px; line-height: 1.6; border-left: 4px solid var(--gold); }
  .notice code { font-size: 12px; background: #f0f0f0; padding: 1px 4px; border-radius: 4px; word-break: break-all; }
  /* heartbeat 运行状态：和 heartbeat 管理页那张卡片一样的两行 */
  .hb-status { padding: 18px 22px; border: 1px solid var(--line); background: rgba(253, 253, 253, 0.88);
    font-family: "Songti SC", "STSong", "Noto Serif SC", Georgia, serif; font-size: 15px; line-height: 1.9; color: var(--accent); }
  .hb-status p { margin: 0; }
  .hb-label { text-transform: uppercase; letter-spacing: 0.06em; }
  .hb-off { color: var(--muted); }
  .hb-hint { font-family: -apple-system, "PingFang SC", sans-serif; font-size: 12px; line-height: 1.6; color: var(--muted); margin-top: 6px !important; }
  /* 日历：平时只有月份这一行，点开才露出日期 */
  .cal-card { position: relative; padding: 0; }
  .cal-fold > summary { list-style: none; display: flex; align-items: center; justify-content: center; gap: 6px;
    min-height: 56px; padding: 6px 56px; cursor: pointer; border-radius: 16px; }
  .cal-fold > summary::-webkit-details-marker { display: none; }
  .cal-title { margin: 0; font-size: 15px; color: var(--accent); letter-spacing: 0.1em; }
  .cal-caret { color: var(--gold); font-size: 12px; transition: transform 0.2s ease; }
  .cal-fold[open] .cal-caret { transform: rotate(180deg); }
  .cal-fold[open] .cal-body { animation: fold-in 0.24s ease-out; }
  @keyframes fold-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
  .cal-body { padding: 0 16px 14px; }
  .cal-nav { position: absolute; top: 6px; z-index: 1; display: inline-flex; align-items: center; justify-content: center;
    width: 44px; height: 44px; font-size: 26px; color: var(--accent); text-decoration: none; border-radius: 50%; }
  .cal-prev { left: 8px; }
  .cal-next { right: 8px; }
  .cal { width: 100%; border-collapse: collapse; table-layout: fixed; }
  .cal th { font-size: 12px; color: var(--muted); font-weight: 500; padding: 6px 0; }
  .cal td { text-align: center; padding: 2px; }
  .day { position: relative; display: flex; align-items: center; justify-content: center; height: 42px; border-radius: 12px;
    color: var(--ink); text-decoration: none; font-size: 15px; }
  .day.today { box-shadow: inset 0 0 0 1.5px var(--accent); font-weight: 700; }
  .day.selected { background: var(--accent); color: #ffffff; }
  .dot { position: absolute; bottom: 5px; left: 50%; width: 5px; height: 5px; margin-left: -2.5px; border-radius: 50%; background: var(--gold); }
  .day.selected .dot { background: #ffffff; }
  .list-title { font-size: 15px; color: var(--accent); margin: 22px 4px 10px; letter-spacing: 0.1em; }
  /* 一篇日记：平时只有时间这一行，点开是全文，正文用宋体，像写在本子上 */
  /* 日记页：照 Aru 那块日期头的排法（12-10 小满） */
  .dh { display: flex; align-items: center; gap: 14px; padding: 6px 2px 2px; }
  .dh-left { display: flex; align-items: baseline; }
  .dh-d { font-family: Georgia, "Times New Roman", serif; font-size: 52px; line-height: 1;
    letter-spacing: -0.02em; color: #2b2b2b; }
  .dh-unit { margin-left: 2px; font-size: 15px; color: #5e5e5e; }
  .dh-mid { flex: 1; }
  .dh-ym { margin: 0; font-size: 15px; color: #3a3a3a; letter-spacing: 0.04em; }
  .dh-wd { margin: 3px 0 0; font-size: 12px; color: #8a8a8a; }
  .dh-right { font-size: 12px; color: #8a8a8a; white-space: nowrap; }
  .dh-n { font-family: Georgia, serif; font-size: 15px; color: #3a3a3a; }

  .dh-bar { display: flex; align-items: center; gap: 18px; margin: 12px 0 4px; }
  .dh-tool { border: none; background: none; padding: 8px 2px; font-size: 12.5px;
    color: #8a8a8a; text-decoration: none; letter-spacing: 0.04em; }
  .dh-tool:active { color: #4a4a4a; }

  .cal-wrap { margin: 8px 0 4px; border-radius: 14px; background: #fff;
    border: 1px solid var(--line, #e6e6e6); overflow: hidden; }
  .cal-sum { padding: 13px 14px; font-size: 13px; color: #6f6f6f; cursor: pointer; list-style: none; }
  .cal-sum::-webkit-details-marker { display: none; }
  .cal-wrap[open] .cal-sum { border-bottom: 1px solid var(--line, #eee); }

  .day-list { margin-top: 14px; }
  .entry { background: var(--card); border-radius: 14px; margin-bottom: 10px;
    box-shadow: 0 1px 3px rgba(39, 39, 39, 0.08); border-left: 3px solid #c2c2c2; }
  .entry-head { list-style: none; display: flex; align-items: center; justify-content: space-between; gap: 10px;
    min-height: 48px; padding: 0 18px; cursor: pointer; border-radius: 14px; }
  .entry-head::-webkit-details-marker { display: none; }
  .entry-when { font-size: 14px; color: var(--gold); letter-spacing: 0.08em; }
  .entry-caret { color: var(--gold); font-size: 12px; transition: transform 0.2s ease; }
  .entry[open] .entry-caret { transform: rotate(180deg); }
  .entry[open] .entry-body { animation: fold-in 0.24s ease-out; }
  .entry-body { padding: 0 18px 16px; font-family: "Songti SC", "STSong", "Noto Serif SC", Georgia, serif; font-size: 16px; line-height: 1.85;
    white-space: pre-wrap; word-break: break-word; }
  .entry-body b { color: var(--accent); }
  .day-nav { display: flex; justify-content: space-between; margin: 6px 4px 0; }
  .day-nav-link { display: inline-flex; align-items: center; min-height: 44px; padding: 0 6px; font-size: 14px; color: var(--accent); }
  .day-nav-link.off { color: #c0c0c0; }
  .empty { color: var(--muted); font-size: 14px; margin: 0 4px; }
  .hint { color: var(--muted); font-size: 12px; margin: 4px 4px 0; }
  a:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  @media (prefers-reduced-motion: reduce) {
    .cal-fold[open] .cal-body, .entry[open] .entry-body { animation: none; }
    .cal-caret, .entry-caret { transition: none; }
  }
${PAGE_TITLE_CSS}`;

function layout(title, body) {
  return `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${escapeHtml(title)}</title>
<script>${HEAD_SCRIPT}</script>
<style>${STYLE}${CHROME_CSS}</style>
</head>
<body><main>${renderMenu('/diary')}${body}</main><script>${CHROME_SCRIPT}</script></body>
</html>`;
}

const hero = () => renderPageTitle('Diary', '日记');

export function registerDiaryRoutes(app, { requireBasicAuth }) {
  // 12-10：日记只读记忆库，不再依赖 heartbeat 的目录；没配也照样挂这个页面
  const configured = diaryDir();
  const dir = configured ? path.resolve(configured) : '';

  app.get('/diary', requireBasicAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    // 状态和读日记同时进行；状态最多等 STATUS_TIMEOUT_MS
    const statusPromise = readHeartbeatStatus();
    try {
      const now = wallParts();
      const today = { y: now.y, m: now.m, d: now.d };
      const days = listDays(dir);
      const selected = parseDate(req.query.day) ?? (days[0] ? parseDate(days[0]) : today);
      const month = parseMonth(req.query.month) ?? { y: selected.y, m: selected.m };
      const key = ymd(selected);
      const { entries, truncated } = readEntries(dir, key);

      const list = entries.length
        ? entries.map(renderEntry).join('')
        : `<p class="empty">${days.length ? '这一天没有日记。' : '还没有日记。每天 04:00 会写一篇。'}</p>`;

      const body = `${renderDayHead(selected, entries.length)}
        <p class="dh-bar">
          <button type="button" class="dh-tool" data-dh-find>查找与替换</button>
          <a class="dh-tool" href="/memories/manage/journal">管理这一天</a>
        </p>
        <details class="cal-wrap"${req.query.open === '1' ? ' open' : ''}>
          <summary class="cal-sum">展开日历</summary>
          ${renderCalendar({ y: month.y, m: month.m, today, selected, marked: new Set(days), open: true })}
        </details>
        <section aria-labelledby="day-title" class="day-list">
          ${list}
          ${truncated ? '<p class="hint">这一天写得太多了，后面没显示全。</p>' : ''}
          ${days.length ? renderDayNav(days, key) : ''}
        </section>`;
      res.send(layout('日记 · 晨暮星', body));
    } catch (err) {
      console.error('diary page: 渲染失败', err);
      await statusPromise.catch(() => {});
      res
        .status(500)
        .send(
          layout(
            '日记 · 晨暮星',
            `${hero()}<div class="card notice" role="alert">读不了日记目录 <code>${escapeHtml(dir)}</code>。看一下 HEARTBEAT_DIARY_DIR 填得对不对、vesper 有没有权限读它。</div>`
          )
        );
    }
  });

  return true;
}
