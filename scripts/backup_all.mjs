// 把整站该留的东西都备份到 GitHub（12-11 小满：分 chat / memory 之类）。
//
// 一个仓库，几个文件夹：
//
//   chat/YYYY-MM-DD.md          聊天原话（conversation_log + archive）
//   action/YYYY-MM-DD.md        行动卡（moments 里 kind='activity'）
//   memory/entries.md           记忆条目
//   memory/worldbook.md         世界书（含每本书里的条目）
//   memory/cards.md             信息卡（标题 + 摘要）
//   memory/docs/<标题>.md       长期资料（全文）
//   memory/journal/YYYY-MM-DD.md 日记（一天一篇）
//   memory/profile.md           关系画像
//
// 做法照 OB 记忆库那一套：都是 Markdown，git 管版本，天天增量提交推送。
//
// 用法：
//   node --env-file=.env scripts/backup_all.mjs           # 增量
//   node --env-file=.env scripts/backup_all.mjs --force   # 全部重写
//   node --env-file=.env scripts/backup_all.mjs --dry     # 只数数量

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import db from '../src/state.js';

const DIR = String(process.env.BACKUP_DIR || process.env.CHAT_BACKUP_DIR || '/root/vesper-chats');
const REMOTE = String(process.env.BACKUP_REMOTE || process.env.CHAT_BACKUP_REMOTE || '').trim();
const FORCE = process.argv.includes('--force');
const DRY = process.argv.includes('--dry');
const NOW = Date.now();

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (ts) => {
  const d = new Date(Number(ts));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const hhmm = (ts) => {
  const d = new Date(Number(ts));
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const safeName = (s) =>
  oneLine(s)
    .replace(/[\\/:*?"<>|]/g, '－')
    .slice(0, 60) || '未命名';

function git(args) {
  return execFileSync('git', args, { cwd: DIR, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function ensureRepo() {
  fs.mkdirSync(DIR, { recursive: true });
  if (!fs.existsSync(path.join(DIR, '.git'))) {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: DIR });
  }
  fs.writeFileSync(
    path.join(DIR, 'README.md'),
    [
      '# 晨暮星 · 备份',
      '',
      '自动生成，不要手改。每天 04:20 由 `scripts/backup_all.mjs` 重写并提交。',
      '',
      '| 文件夹 | 里面是什么 |',
      '|---|---|',
      '| `chat/` | 聊天原话，一天一个 Markdown |',
      '| `action/` | 行动卡，一天一个 |',
      '| `memory/entries.md` | 记忆条目 |',
      '| `memory/worldbook.md` | 世界书 |',
      '| `memory/cards.md` | 信息卡 |',
      '| `memory/docs/` | 长期资料全文 |',
      '| `memory/journal/` | 日记，一天一篇 |',
      '| `memory/profile.md` | 关系画像 |',
      '',
    ].join('\n'),
    'utf-8'
  );
  if (REMOTE) {
    try {
      if (git(['remote', 'get-url', 'origin']) !== REMOTE) git(['remote', 'set-url', 'origin', REMOTE]);
    } catch {
      git(['remote', 'add', 'origin', REMOTE]);
    }
  }
}

let written = 0;
let skipped = 0;
const stats = {};

function write(rel, content, { always = false } = {}) {
  const file = path.join(DIR, rel);
  if (!FORCE && !always && fs.existsSync(file)) {
    skipped += 1;
    return;
  }
  if (!DRY) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf-8');
  }
  written += 1;
}

// ── chat ──
function exportChat() {
  const rows = db
    .prepare(
      `SELECT ts, speaker, content FROM conversation_log
        UNION ALL
       SELECT ts, speaker, content FROM conversation_archive`
    )
    .all()
    .filter((r) => r && r.ts)
    .sort((a, b) => a.ts - b.ts);

  const byDay = new Map();
  for (const r of rows) {
    const d = dayOf(r.ts);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(r);
  }
  const today = dayOf(NOW);
  for (const [d, list] of [...byDay.entries()].sort()) {
    const body = list
      .map((r) => {
        const text = String(r.content ?? '').replace(/\r/g, '').trim();
        if (!text) return '';
        const lines = text.split('\n');
        return `- ${hhmm(r.ts)} ${r.speaker || ''}：${lines[0]}${
          lines.length > 1 ? '\n' + lines.slice(1).map((l) => `  ${l}`).join('\n') : ''
        }`;
      })
      .filter(Boolean)
      .join('\n');
    write(`chat/${d}.md`, `# ${d}\n\n${body}\n`, {
      always: d === today || d === dayOf(NOW - 86400000),
    });
  }
  stats.chat = byDay.size;
}

// ── action ──
function exportActions() {
  const rows = db
    .prepare("SELECT ts, content, detail FROM moments WHERE kind = 'activity' ORDER BY ts ASC")
    .all();
  const byDay = new Map();
  for (const r of rows) {
    const d = dayOf(r.ts);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(r);
  }
  const today = dayOf(NOW);
  for (const [d, list] of [...byDay.entries()].sort()) {
    const body = list
      .map((r) => {
        const text = String(r.content ?? '').replace(/\r/g, '').trim();
        const [when, ...rest] = text.split('\n');
        const head = rest.join(' ').trim() || when;
        const detail = String(r.detail ?? '').replace(/\s+/g, ' ').trim();
        return `- ${head}${detail ? `\n  - ${detail.slice(0, 300)}` : ''}`;
      })
      .filter(Boolean)
      .join('\n');
    write(`action/${d}.md`, `# ${d}\n\n${body}\n`, {
      always: d === today || d === dayOf(NOW - 86400000),
    });
  }
  stats.action = byDay.size;
}

// ── memory ──
function exportMemory() {
  // 条目
  const entries = db.prepare('SELECT content, tags, created_at FROM memory_entries ORDER BY id ASC').all();
  write(
    'memory/entries.md',
    `# 记忆条目（${entries.length} 条）\n\n` +
      entries
        .map((e) => `- ${oneLine(e.content)}${e.tags ? `　\`${oneLine(e.tags)}\`` : ''}`)
        .join('\n') +
      '\n',
    { always: true }
  );
  stats.entries = entries.length;

  // 世界书
  const books = db.prepare('SELECT id, title, description FROM world_books ORDER BY id ASC').all();
  const wb = db
    .prepare(
      'SELECT book_id, title, content, enabled, constant_active, keywords, position, priority FROM world_book_entries ORDER BY book_id ASC, sort_order ASC'
    )
    .all();
  const parts = [`# 世界书（${books.length} 本 / ${wb.length} 条）\n`];
  for (const b of books) {
    parts.push(`\n## ${oneLine(b.title)}${b.description ? ` — ${oneLine(b.description)}` : ''}\n`);
    const list = wb.filter((e) => Number(e.book_id) === Number(b.id));
    if (!list.length) parts.push('（空）\n');
    for (const e of list) {
      const flags = [e.enabled ? '' : '停用', e.constant_active ? '常驻' : '', e.keywords ? `关键词：${oneLine(e.keywords)}` : '']
        .filter(Boolean)
        .join(' · ');
      parts.push(`### ${oneLine(e.title)}${flags ? `（${flags}）` : ''}\n\n${String(e.content ?? '').trim()}\n`);
    }
  }
  write('memory/worldbook.md', parts.join('\n'), { always: true });
  stats.worldbook = wb.length;

  // 信息卡
  const cards = db.prepare('SELECT subject, synopsis FROM memory_cards ORDER BY id ASC').all();
  write(
    'memory/cards.md',
    `# 信息卡（${cards.length} 张）\n\n` +
      cards.map((c) => `## ${oneLine(c.subject)}\n\n${String(c.synopsis ?? '').trim()}\n`).join('\n'),
    { always: true }
  );
  stats.cards = cards.length;

  // 长期资料：一份一个文件
  const docs = db.prepare('SELECT title, summary, content FROM memory_docs ORDER BY id ASC').all();
  for (const d of docs) {
    write(
      `memory/docs/${safeName(d.title)}.md`,
      `# ${oneLine(d.title)}\n\n${d.summary ? `> ${oneLine(d.summary)}\n\n` : ''}${String(d.content ?? '').trim()}\n`,
      { always: true }
    );
  }
  stats.docs = docs.length;

  // 日记：一天一篇
  const journal = db.prepare('SELECT day, content FROM memory_journal ORDER BY day ASC').all();
  const seen = new Set();
  for (const j of journal) {
    const day = oneLine(j.day).slice(0, 10);
    if (!day || seen.has(day)) continue;
    seen.add(day);
    write(`memory/journal/${day}.md`, `# ${day}\n\n${String(j.content ?? '').trim()}\n`, { always: true });
  }
  stats.journal = seen.size;

  // 关系画像
  try {
    const p = db.prepare('SELECT content, updated_at FROM memory_profile ORDER BY updated_at DESC LIMIT 1').get();
    if (p) {
      write(
        'memory/profile.md',
        `# 关系画像\n\n> 更新于 ${new Date(Number(p.updated_at) || NOW).toLocaleString('zh-CN', { hour12: false })}\n\n${String(p.content ?? '').trim()}\n`,
        { always: true }
      );
      stats.profile = 1;
    }
  } catch {
    /* 没有就算了 */
  }
}

async function main() {
  ensureRepo();
  exportChat();
  exportActions();
  exportMemory();

  console.log(
    `备份：写 ${written} 个，跳过 ${skipped} 个${DRY ? '（dry run）' : ''}｜` +
      `聊天 ${stats.chat} 天 · 行动 ${stats.action} 天 · 条目 ${stats.entries} · ` +
      `世界书 ${stats.worldbook} · 卡 ${stats.cards} · 资料 ${stats.docs} · 日记 ${stats.journal}`
  );
  if (DRY) return;

  try {
    git(['add', '-A']);
  } catch {}
  let changed = false;
  try {
    git(['diff', '--cached', '--quiet']);
  } catch {
    changed = true;
  }
  if (changed) {
    try {
      git(['-c', 'user.name=vesper', '-c', 'user.email=vesper@local', 'commit', '-q', '-m',
        `backup: ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`]);
      console.log('备份：已提交');
    } catch (err) {
      console.error('备份：提交失败', err.message);
    }
  } else {
    console.log('备份：没有变动');
  }

  if (!REMOTE) {
    console.log('备份：没配远端，只留本地');
    return;
  }
  try {
    git(['push', '-q', 'origin', 'HEAD:main']);
    console.log('备份：已推送');
  } catch (err) {
    console.error('备份：推送失败（鉴权或网络）', String(err.message).slice(0, 200));
  }
}

main().catch((err) => {
  console.error('备份失败:', err.message);
  process.exit(1);
});
