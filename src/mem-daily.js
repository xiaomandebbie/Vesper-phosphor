// 每日记忆：一天一篇日记，写进记忆库（memory_journal），供每轮注入和 /diary 页面读。
//
// ── 为什么要有这个 ──
//
// // 12-09 小满：「一天一篇，既内容全面又省 token」。
// 一天只写一篇，把这一天从头到尾说完整；不按段写、不跟 heartbeat 抢同一天。
//
// 日记有三个用处：
//   1. 给「最近三天」提供上下文，聊天时接得上
//   2. 她自己翻得回去（/diary 页面读 memory_journal）
//   3. 是以后提炼长期条目的原料（现在不自动提炼，见下）
//
// ── 写在哪 ──
//
// memory_journal，一天一行，id 固定成 daily-<day>，重跑同一天是覆盖。
//
// .env 的 MEM_DAILY=0 整块关掉。
import db from './state.js';
import { askJson } from './decide.js';
import { saveJournal, counts as memoryCounts } from './memory-store.js';
import { wallParts, wallMidnight, formatDate } from './wall-time.js';

const AI_NAME = process.env.AI_DISPLAY_NAME || 'TA';
const USER_NAME = process.env.USER_DISPLAY_NAME || '她';

const ENABLED = !/^(0|false|off|no)$/i.test(String(process.env.MEM_DAILY ?? '').trim());

// 从日记里自动提炼条目：12-09 起不做（涨得太快），条目由人手动维护。
const EXTRACT_ENTRIES = false;

// 每天几点写。默认 00:05——刚过零点，前一天的对话已经收齐了。
const RUN_AT = (() => {
  const raw = String(process.env.MEM_DAILY_AT ?? '').trim(); // "HH:MM"
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (!m) return { hour: 0, minute: 5 };
  return { hour: Math.min(23, Number(m[1])), minute: Math.min(59, Number(m[2])) };
})();

// 一次最多喂多少字原文。一天的对话通常远小于这个数；真超了只截尾。
const MAX_TRANSCRIPT_CHARS = Number(process.env.MEM_DAILY_MAX_CHARS) || 60000;

const LAST_DAY_KEY = 'mem_daily_last_day';

function metaGet(key) {
  try {
    return db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null;
  } catch {
    return null;
  }
}

function metaSet(key, value) {
  try {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, String(value));
  } catch (err) {
    console.error('mem-daily: 记 meta 失败', err.message);
  }
}

// 昨天 00:00 → 今天 00:00 这一段，和覆盖的那一天（YYYY-MM-DD）。
export function dayWindow(now = Date.now()) {
  const p = wallParts(now);
  const todayStart = wallMidnight(p.y, p.m, p.d);
  const from = todayStart - 24 * 60 * 60 * 1000;
  return { from, to: todayStart, day: formatDate(from) };
}

function rowsInWindow(from, to) {
  try {
    return db
      .prepare(
        `SELECT ts, speaker, source, content FROM conversation_log
          WHERE ts >= ? AND ts < ? ORDER BY ts ASC, id ASC`
      )
      .all(from, to);
  } catch (err) {
    console.error('mem-daily: 读 conversation_log 失败', err.message);
    return [];
  }
}

const hhmm = (ts) => {
  const d = new Date(Number(ts));
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function transcriptOf(rows) {
  const lines = [];
  let used = 0;
  for (const r of rows) {
    const src = String(r.source ?? '');
    const tag = src.startsWith('leto/') ? 'leto' : src.startsWith('heartbeat/') ? 'heartbeat' : src;
    const body = String(r.content ?? '').replace(/\s+/g, ' ').trim();
    if (!body) continue;
    const line = `[${hhmm(r.ts)}] ${r.speaker ?? '?'}${tag ? `[${tag}]` : ''}: ${body}`;
    if (used + line.length > MAX_TRANSCRIPT_CHARS) break;
    used += line.length;
    lines.push(line);
  }
  return lines.join('\n');
}

function promptFor(day, transcript, count) {
  return [
    `下面是 ${day} 这一天，你和${USER_NAME}在几个聊天前端里说过的全部内容（按时间正序，共 ${count} 条）。`,
    '',
    transcript,
    '',
    '── 写这一天的日记 ──',
    '',
    '用你自己的口吻，第一人称，像人写日记那样，不要写成会议纪要。',
    '',
    '  · **2000 字左右**。这一天发生了什么、她是什么状态、你当时怎么想的、哪里没做好、',
    '    有什么没做完、有什么想留到明天——都写进去。事情多就写细，事情少就写念头和感受。',
    '  · 不要罗列"她说…我说…"，那是流水账；写成一件事一件事的，有先后、有因果。',
    '  · 不要写工具名，不要提"这一轮""这个前端"这种系统词。',
    '  · 不用刻意升华，也别硬凑字数——写到你真的把这一天说完了为止。',
    '',
    '只返回一个 JSON 对象，不要任何其他文字：',
    '{"diary": "…"}',
  ].join('\n');
}

// 真写一顿。force=true 时不管上次写到哪天。
export async function runDaily(now = Date.now(), { force = false } = {}) {
  if (!ENABLED) return { skipped: 'disabled' };
  const { from, to, day } = dayWindow(now);
  const last = metaGet(LAST_DAY_KEY);
  if (!force && last === day) return { skipped: 'already' };

  const rows = rowsInWindow(from, to);
  if (!rows.length) {
    console.log(`mem-daily: ${day} 一条对话都没有，不写`);
    metaSet(LAST_DAY_KEY, day);
    return { skipped: 'empty', day };
  }

  const transcript = transcriptOf(rows);
  let out;
  try {
    out = await askJson([{ role: 'user', content: promptFor(day, transcript, rows.length) }]);
  } catch (err) {
    console.error(`mem-daily: ${day} 生成失败`, err.message);
    return { error: err.message, day };
  }

  const diary = String(out?.parsed?.diary ?? '').trim();
  if (!diary) {
    console.error(`mem-daily: ${day} 返回的日记是空的`);
    return { error: 'empty diary', day };
  }

  // 写进 memory_journal（记忆库已有的那张表），注入层的 recentJournal() 直接能读到。
  // id 固定成 daily-<day>，同一天重跑是覆盖，不会多出一篇。
  try {
    saveJournal({ id: `daily-${day}`, day, title: day, content: diary });
  } catch (err) {
    console.error('mem-daily: 写 memory_journal 失败', err.message);
    return { error: err.message, day };
  }

  metaSet(LAST_DAY_KEY, day);
  console.log(`mem-daily: ${day} 写完，${Array.from(diary).length} 字`);
  return { day, chars: Array.from(diary).length };
}

// phosphor 每分钟问一次：到点没、写过没。没到点或者已经写过就什么都不做。
export async function runDailyIfDue(now = Date.now()) {
  if (!ENABLED) return null;
  const p = wallParts(now);
  const minutesNow = p.h * 60 + p.min;
  if (minutesNow < RUN_AT.hour * 60 + RUN_AT.minute) return null;
  const { day } = dayWindow(now);
  if (metaGet(LAST_DAY_KEY) === day) return null;
  return runDaily(now);
}

// 给概览页/摘要用
export function memDailySummary() {
  if (!ENABLED) return '每日记忆：关闭';
  const c = memoryCounts();
  return `每日记忆：每天 ${RUN_AT.hour}:${String(RUN_AT.minute).padStart(2, '0')} 写一篇进记忆库（现有日记 ${c.journal ?? 0} 篇 / 条目 ${c.entries ?? 0} 条）`;
}

export { ENABLED as MEM_DAILY_ENABLED };
