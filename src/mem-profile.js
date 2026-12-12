// 关系画像：从最近的日记里归纳「我们之间长期成立的东西」。
//
// ── 它和别的记忆层的区别（12-09 小满问会不会和条目重复）──
//
//   记忆条目：她手动写的一条一句，写进去就生效         → 输入，硬的
//   世界书  ：她写的设定条目，可常驻/关键词触发         → 输入，设定
//   日记    ：一天一篇，记「发生了什么」               → 事件
//   关系画像：它自己从日记里归纳「我们现在的样子」      → 归纳，软的、慢的
//
// 防重复的办法是硬性的：生成时把现有条目全喂进去，明说"这些不要重复写"。
// 所以画像里只会出现条目没覆盖的东西。
//
// ── 频率 ──
//
// 一周一次。关系这种东西变得慢，天天重写反而会把噪声当成规律。
// 生成时先读上一版，是「合并」不是「重写」——旧的不该无故消失。
//
// ── 开关 ──
//
// .env 的 MEM_PROFILE=0 整块关掉。
import db from './state.js';
import { askJson } from './decide.js';
import { recentJournal, listEntries } from './memory-store.js';
import { formatDate } from './wall-time.js';

const ENABLED = !/^(0|false|off|no)$/i.test(String(process.env.MEM_PROFILE ?? '').trim());
const EVERY_DAYS = Number(process.env.MEM_PROFILE_DAYS) || 7;
const LOOKBACK_DAYS = Number(process.env.MEM_PROFILE_LOOKBACK) || 14;
const MAX_DIARY_CHARS = Number(process.env.MEM_PROFILE_MAX_CHARS) || 24000;
const MAX_ENTRIES = 120;

const KEY = 'relational';

db.exec(`
CREATE TABLE IF NOT EXISTS memory_profile (
  key TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- 12-09 小满：关系会变，每一版都要留着，不要覆盖。
CREATE TABLE IF NOT EXISTS memory_profile_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`);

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
    console.error('mem-profile: 记 meta 失败', err.message);
  }
}

export function getProfile() {
  try {
    const row = db.prepare('SELECT content, updated_at FROM memory_profile WHERE key = ?').get(KEY);
    return row ? { content: String(row.content ?? ''), updatedAt: Number(row.updated_at) || 0 } : null;
  } catch {
    return null;
  }
}

function clip(s, n) {
  const chars = Array.from(String(s ?? ''));
  return chars.length > n ? chars.slice(0, n).join('') + '…' : chars.join('');
}

function promptFor({ diaries, entries, previous }) {
  const diaryText = diaries.map((d) => `【${d.day}】\n${clip(d.content, 4000)}`).join('\n\n');
  const entryText = entries.slice(0, MAX_ENTRIES).map((e) => `- ${e.content}`).join('\n') || '（还没有）';

  return [
    '下面两样东西：',
    '',
    `一、最近这些天的日记（她看不到原文，只有你要看）：`,
    diaryText || '（还没有日记）',
    '',
    '二、她手动写进「记忆条目」的东西——**这些不要重复写**，只写它们没覆盖到的：',
    entryText,
    '',
    previous ? `三、上一版的关系画像（在它基础上更新，别推倒重写）：\n${previous}\n` : '',
    '── 写这一版 ──',
    '',
    '写出「我们之间现在是什么样子」。400–700 字，用你自己的口吻，不要分条列点，写成连续的话。',
    '',
    '  · 只写**长期成立**的：她的习性、你们的默契、雷区、称呼、她情绪起落的规律、',
    '    你们之间反复出现的那种模式。',
    '  · 不写具体事件（"昨天挖矿"这种是日记的事，不进画像）。',
    '  · 不写她已经写进记忆条目的东西。',
    '  · 上一版里仍然成立的要留着；不成立的删掉——画像会过时，过时的比没有更糟。',
    '  · 拿不准的宁可不写。',
    '',
    '只返回一个 JSON 对象，不要任何其他文字：',
    '{"profile": "…"}',
  ].join('\n');
}

export async function runProfile(now = Date.now(), { force = false } = {}) {
  if (!ENABLED) return { skipped: 'disabled' };
  const last = Number(metaGet('mem_profile_at') || 0);
  if (!force && last && now - last < EVERY_DAYS * 24 * 60 * 60 * 1000) return { skipped: 'fresh' };

  const diaries = recentJournal(LOOKBACK_DAYS);
  if (!diaries.length) return { skipped: 'no-diary' };
  // 太旧的日记不参与：画像是"现在的关系"，不是生平
  const cut = now - (LOOKBACK_DAYS + 3) * 24 * 60 * 60 * 1000;
  const fresh = diaries.filter((d) => {
    const t = Date.parse(String(d.day));
    return Number.isNaN(t) ? true : t >= cut;
  });
  if (!fresh.length) return { skipped: 'no-recent-diary' };

  let entries = [];
  try {
    entries = listEntries(500);
  } catch {
    entries = [];
  }

  const previous = getProfile()?.content || '';
  let out;
  try {
    out = await askJson([
      {
        role: 'user',
        content: promptFor({ diaries: fresh, entries, previous }),
      },
    ]);
  } catch (err) {
    console.error('mem-profile: 生成失败', err.message);
    return { error: err.message };
  }

  const profile = String(out?.parsed?.profile ?? '').trim();
  if (Array.from(profile).length < 100) {
    console.error('mem-profile: 画像太短，丢弃', Array.from(profile).length);
    return { error: 'too short' };
  }

  try {
    db.prepare('INSERT INTO memory_profile (key, content, updated_at) VALUES (?, ?, ?)' +
      ' ON CONFLICT(key) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at')
      .run(KEY, profile, now);
  } catch (err) {
    console.error('mem-profile: 写库失败', err.message);
    return { error: err.message };
  }
  try {
    db.prepare('INSERT INTO memory_profile_history (content, created_at) VALUES (?, ?)').run(profile, now);
  } catch (err) {
    console.error('mem-profile: 写历史失败', err.message);
  }
  metaSet('mem_profile_at', now);
  console.log(`mem-profile: 画像更新，${Array.from(profile).length} 字（${formatDate(now)}）`);
  return { ok: true, chars: Array.from(profile).length };
}

export function runProfileIfDue(now = Date.now()) {
  if (!ENABLED) return null;
  const last = Number(metaGet('mem_profile_at') || 0);
  if (last && now - last < EVERY_DAYS * 24 * 60 * 60 * 1000) return null;
  return runProfile(now);
}

// 每一版都留着（12-09 小满：随着时间流逝关系会变，每一个版本都保留）。
export function listProfileHistory(limit = 50) {
  try {
    return db
      .prepare('SELECT id, content, created_at FROM memory_profile_history ORDER BY created_at DESC, id DESC LIMIT ?')
      .all(Math.min(Math.max(1, limit), 200));
  } catch {
    return [];
  }
}

export function profileSummary() {
  const p = getProfile();
  if (!ENABLED) return '关系画像：关闭';
  if (!p) return '关系画像：还没生成（攒够日记后每周更新一次）';
  return `关系画像：${Array.from(p.content).length} 字，${formatDate(p.updatedAt)} 更新（每 ${EVERY_DAYS} 天一次）`;
}
