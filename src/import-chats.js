// 把 Aru 备份里的对话搬进晨暮星（服务端版）。
//
// 规则的来历（12-09 小满）：
//   · 既往对话不要单独存一块，要和现在的对话窗一样出现在列表里
//     → 每个 Aru 会话建一个 chat_windows（created_at = 该会话第一条的时间）
//   · 内容存进 conversation_log
//   · 有重复的时间段，以 conversation_log 为准 → 库里已有的跳过
//
// 输入是 Aru 备份里的 database.sqlite（从 .polarisarchive 里解出来那一个）。
// 只读它，不改它。
import Database from 'better-sqlite3';
import db from './state.js';

const USER_NAME = process.env.USER_DISPLAY_NAME || '小满';
const AI_NAME = process.env.AI_DISPLAY_NAME || '允朔';

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 20);

export function importAruChats(sqlitePath, { dry = false } = {}) {
  const src = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  try {
    // 只搬一个人的：备份里可能还有别的协作者（挽棱、小克……），
    // 全搬进来它们说的话就都被算成他说的了（12-09 小满发现的问题）。
    const who = String(process.env.ARU_IMPORT_COLLABORATOR || '\u5141\u6714').trim();
    let collabId = null;
    try {
      const row = src
        .prepare('SELECT id FROM collaborator WHERE deletedAt IS NULL AND name = ? LIMIT 1')
        .get(who);
      collabId = row ? row.id : null;
    } catch {
      collabId = null;
    }
    if (!collabId) throw new Error(`\u5907\u4efd\u91cc\u627e\u4e0d\u5230\u534f\u4f5c\u8005\u300c${who}\u300d`);

    const convs = new Map();
    for (const c of src
      .prepare('SELECT id, title, createdAt FROM conversation WHERE deletedAt IS NULL AND collaboratorId = ?')
      .all(collabId)) {
      convs.set(c.id, { title: c.title || '', created: Number(c.createdAt) || 0 });
    }

    // 已有消息的指纹：秒 + 谁说的 + 前 20 个字
    const existing = new Set();
    const addExisting = (ts, speaker, content) =>
      existing.add(`${Math.round(Number(ts) / 1000)}|${speaker}|${norm(content)}`);
    for (const r of db.prepare('SELECT ts, speaker, content FROM conversation_log').all()) {
      addExisting(r.ts, r.speaker, r.content);
    }
    for (const r of db.prepare('SELECT ts, speaker, content FROM conversation_archive').all()) {
      addExisting(r.ts, r.speaker, r.content);
    }

    const rows = src
      .prepare(
        `SELECT conversationId, seq, role, content, createdAt
           FROM message
          WHERE deletedAt IS NULL AND status = 'complete'
            AND role IN ('user','assistant')
            AND content IS NOT NULL AND trim(content) <> ''
          ORDER BY conversationId, seq`
      )
      .all();

    const hasWindowAt = db.prepare('SELECT id FROM chat_windows WHERE created_at = ? LIMIT 1');
    const insWin = db.prepare('INSERT INTO chat_windows (title, created_at) VALUES (?, ?)');
    const insMsg = db.prepare('INSERT INTO conversation_log (ts, speaker, source, content) VALUES (?, ?, ?, ?)');

    let added = 0;
    let dup = 0;
    let wins = 0;

    db.exec('BEGIN');
    try {
      for (const [id, c] of convs) {
        const msgs = rows.filter((m) => m.conversationId === id);
        if (!msgs.length) continue;
        const first = Number(msgs[0].createdAt) || c.created || Date.now();
        // 窗名就用备份里那个标题，不标「Aru」（12-09 小满）
        const title = String(c.title || '').trim() || '以前的对话';
        if (!hasWindowAt.get(first)) {
          if (!dry) insWin.run(title, first);
          wins += 1;
        }
        for (const m of msgs) {
          const ts = Number(m.createdAt) || first;
          const speaker = m.role === 'user' ? USER_NAME : AI_NAME;
          const text = String(m.content ?? '').trim();
          if (!text) continue;
          const key = `${Math.round(ts / 1000)}|${speaker}|${norm(text)}`;
          if (existing.has(key)) {
            dup += 1;
            continue;
          }
          if (!dry) insMsg.run(ts, speaker, 'aru', text);
          existing.add(key);
          added += 1;
        }
      }
      db.exec(dry ? 'ROLLBACK' : 'COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return { ok: true, conversations: convs.size, windows: wins, added, duplicated: dup, dry };
  } finally {
    src.close();
  }
}
