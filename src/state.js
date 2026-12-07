import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// data/ 不在 git 里（.gitignore 忽略了 db 文件，git 也不跟踪空目录），
// 新 clone 下来没有这个目录，better-sqlite3 会直接报错。先建好。
const DATA_DIR = path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'state.db'));

db.exec(`
CREATE TABLE IF NOT EXISTS wake_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  mode TEXT DEFAULT 'normal',
  next_wake_at INTEGER,
  mood TEXT DEFAULT '平静',
  updated_at INTEGER
);
INSERT OR IGNORE INTO wake_state (id, next_wake_at, updated_at)
  VALUES (1, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000);

CREATE TABLE IF NOT EXISTS pending_wake (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wake_at INTEGER NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  acknowledged INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS wake_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  scheduled_at INTEGER,
  fired_at INTEGER NOT NULL,
  actions TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS device_reports (
  ts TEXT, battery REAL, location TEXT, screen_time_min INTEGER
);

-- 旧的日记表。日记已经换成"动态"，这张表留着不删，启动时会把里面的内容搬进 moments。
CREATE TABLE IF NOT EXISTS diary (
  ts TEXT, content TEXT, image_url TEXT, audio_url TEXT
);

CREATE TABLE IF NOT EXISTS conversation_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  speaker TEXT,
  content TEXT
);

-- 对话记录的归档：整理 conversation_log 时先搬到这里再删，原话不会真的消失。
-- 平时没人读它，只在翻旧账（跳天锚点、按时间回查）时才查。
CREATE TABLE IF NOT EXISTS conversation_archive (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  speaker TEXT,
  content TEXT,
  archived_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversation_archive_ts ON conversation_archive (ts);

-- 某一轮回复没能落进 conversation_log（正文和思考都取不到）时记一笔。
-- 聊天里那种"中间像读别人的字"的断片，就从这张表查。
CREATE TABLE IF NOT EXISTS capture_warnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  reason TEXT NOT NULL,
  note TEXT
);

-- 动态：TA 发的，像朋友圈。可以配图、配音。
CREATE TABLE IF NOT EXISTS moments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  content TEXT,
  image_url TEXT,
  audio_url TEXT
);

-- 动态下的留言。author 是 'user'（你）或 'assistant'（TA）。
-- reply_to：回复的是哪条留言，直接给动态留言时是 NULL。
-- handled：你的留言 TA 有没有看过（看过但没回也算）。TA 的回复写入时直接是 1。
CREATE TABLE IF NOT EXISTS moment_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  moment_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  author TEXT NOT NULL,
  content TEXT NOT NULL,
  reply_to INTEGER,
  handled INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_moment_comments_moment ON moment_comments (moment_id);
CREATE INDEX IF NOT EXISTS idx_moment_comments_pending ON moment_comments (author, handled);

-- 最近在论坛做过的事（命令原文 + 看到的一小段），下次醒来带给 TA，想接着看、接着聊时有 post_id 可用。
CREATE TABLE IF NOT EXISTS forum_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  command TEXT NOT NULL,
  excerpt TEXT
);

-- 记录哪些一次性迁移已经做过
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`);

// 兼容旧数据库：这几列是后加的，已存在时会报错，直接忽略。
const migrations = [
  "ALTER TABLE diary ADD COLUMN audio_url TEXT",
  "ALTER TABLE wake_log ADD COLUMN mode TEXT",
  "ALTER TABLE wake_log ADD COLUMN gap_minutes REAL",
  "ALTER TABLE wake_log ADD COLUMN decision TEXT",
  "ALTER TABLE wake_log ADD COLUMN result TEXT",
  "ALTER TABLE wake_log ADD COLUMN error TEXT",
  "ALTER TABLE conversation_log ADD COLUMN source TEXT",
  "ALTER TABLE conversation_archive ADD COLUMN source TEXT",
];
for (const sql of migrations) {
  try {
    db.exec(sql);
  } catch (err) {
    // column already exists — 正常情况
  }
}

// 预编译语句缓存。
// 原来每次调用都 db.prepare() 一个新 Statement，用完丢给垃圾回收；
// 进程退出时 Node 在拆环境，这些还没回收的 Statement 才析构，
// 就撞上日志里那个 RemoveEnvironmentCleanupHook / (env) != nullptr 断言。
// 缓存起来之后 Statement 数量固定、一直被引用，关库时统一收尾。
const stmtCache = new Map();
function stmt(sql) {
  let s = stmtCache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    stmtCache.set(sql, s);
  }
  return s;
}

// 旧日记搬进动态，只做一次。
// 三个进程启动时都会跑到这里（pm2 会同时拉起它们），所以用 IMMEDIATE 事务先拿写锁，
// 再查 meta 表里有没有做过的标记。拿不到锁的进程会等前一个做完，然后看到标记就跳过，不会搬两遍。
const migrateDiaryToMoments = db.transaction(() => {
  if (stmt("SELECT 1 FROM meta WHERE key = 'diary_migrated'").get()) return 0;
  let count = 0;
  // moments 已经有东西（比如手动搬过）就只打标记，不再搬
  if (stmt('SELECT COUNT(*) AS c FROM moments').get().c === 0) {
    const insert = stmt('INSERT INTO moments (ts, content, image_url, audio_url) VALUES (?, ?, ?, ?)');
    for (const d of stmt('SELECT * FROM diary ORDER BY ts ASC').all()) {
      insert.run(Date.parse(d.ts) || Date.now(), d.content ?? '', d.image_url ?? null, d.audio_url ?? null);
      count++;
    }
  }
  stmt("INSERT INTO meta (key, value) VALUES ('diary_migrated', ?)").run(String(Date.now()));
  return count;
});
try {
  const n = migrateDiaryToMoments.immediate();
  if (n) console.log(`state: 已把 ${n} 篇旧日记搬进动态`);
} catch (err) {
  console.error('state: 旧日记搬进动态失败（不影响运行，下次启动会再试）:', err.message);
}

export function getWakeState() {
  return stmt('SELECT * FROM wake_state WHERE id = 1').get();
}
export function updateWakeState(fields) {
  const merged = { ...fields, updated_at: Date.now() };
  const keys = Object.keys(merged);
  const sql = `UPDATE wake_state SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = 1`;
  stmt(sql).run(merged);
}

export function addPendingWake(wakeAt, note) {
  return stmt('INSERT INTO pending_wake (wake_at, note, created_at, status) VALUES (?, ?, ?, ?)')
    .run(wakeAt, note ?? null, Date.now(), 'pending').lastInsertRowid;
}
export function getDuePendingWakes(now = Date.now()) {
  return stmt("SELECT * FROM pending_wake WHERE status = 'pending' AND wake_at <= ?").all(now);
}
export function getOverduePendingWakes(now, graceMs) {
  return stmt("SELECT * FROM pending_wake WHERE status = 'pending' AND wake_at <= ?").all(now - graceMs);
}
export function setPendingWakeStatus(id, status) {
  stmt('UPDATE pending_wake SET status = ? WHERE id = ?').run(status, id);
}

// 按 note 撒掉还没到点的约。返回撒掉几条。
//
// 为什么要有这个：「她在做的事」登记时会约一次到点唤醒（见 doing.js 的 scheduleCheck），
// 她提前说「写完了」之后那个约必须撒，不然到点还是会触发一次完整唤醒
// （拉 breath、拉 feel、调模型），然后发现 dueDoings() 是空的，什么都不做。白花一次。
//
// 用 status='cancelled' 而不是真删：跟 pending_wake 其他状态一个做法，也查得到历史。
// 只撒 pending 的：已经 triggered 或 missed 的是发生过的事，不该改。
export function cancelPendingWakeByNote(note) {
  const n = String(note ?? '').trim();
  if (!n) return 0;
  return stmt("UPDATE pending_wake SET status = 'cancelled' WHERE status = 'pending' AND note = ?").run(n)
    .changes;
}

export function getUnacknowledgedMissed() {
  return stmt("SELECT * FROM pending_wake WHERE status = 'missed' AND acknowledged = 0").all();
}
export function acknowledgeMissed(ids) {
  if (ids.length === 0) return;
  const placeholders = ids.map(() => '?').join(',');
  stmt(`UPDATE pending_wake SET acknowledged = 1 WHERE id IN (${placeholders})`).run(...ids);
}

// logWake 把每次唤醒（包括 noop 和出错）都落盘，TA 不在时发生过什么能通过 GET /wake/log 看回来。
export function logWake({ kind, scheduledAt, mode, gapMinutes, decision, result, error }) {
  stmt(
    `INSERT INTO wake_log (kind, scheduled_at, fired_at, actions, created_at, mode, gap_minutes, decision, result, error)
     VALUES (@kind, @scheduledAt, @firedAt, @actions, @createdAt, @mode, @gapMinutes, @decision, @result, @error)`
  ).run({
    kind,
    scheduledAt: scheduledAt ?? null,
    firedAt: Date.now(),
    actions: decision ? JSON.stringify(decision) : null,
    createdAt: Date.now(),
    mode: mode ?? null,
    gapMinutes: gapMinutes ?? null,
    decision: decision ? JSON.stringify(decision) : null,
    result: result !== undefined ? JSON.stringify(result) : null,
    error: error ?? null,
  });
}
export function getRecentWakeLog(limit = 20) {
  return stmt('SELECT * FROM wake_log ORDER BY fired_at DESC LIMIT ?').all(limit);
}

// 最近几次醒来选的动作（从早到晚），给模型看，避免总选同一个。
export function getRecentActions(limit = 8) {
  const rows = stmt(
    "SELECT fired_at, json_extract(decision, '$.action') AS action FROM wake_log WHERE decision IS NOT NULL ORDER BY fired_at DESC LIMIT ?"
  ).all(limit);
  return rows.reverse();
}

export function saveDeviceReport(r) {
  stmt(
    'INSERT INTO device_reports (ts, battery, location, screen_time_min) VALUES (@ts, @battery, @location, @screen_time_min)'
  ).run(r);
}
export function getLatestDeviceReport() {
  return stmt('SELECT * FROM device_reports ORDER BY ts DESC LIMIT 1').get();
}

// ---------- 动态 ----------

export function addMoment({ content, image_url = null, audio_url = null }) {
  return stmt('INSERT INTO moments (ts, content, image_url, audio_url) VALUES (?, ?, ?, ?)').run(
    Date.now(),
    content ?? '',
    image_url,
    audio_url
  ).lastInsertRowid;
}
export function getMoment(id) {
  if (!Number.isInteger(id)) return undefined;
  return stmt('SELECT * FROM moments WHERE id = ?').get(id);
}
export function listMoments(limit = 30) {
  return stmt('SELECT * FROM moments ORDER BY ts DESC, id DESC LIMIT ?').all(limit);
}
export function listMomentComments(momentId) {
  return stmt('SELECT * FROM moment_comments WHERE moment_id = ? ORDER BY ts ASC, id ASC').all(momentId);
}
export function addMomentComment({ momentId, author, content, replyTo = null, handled = 0 }) {
  return stmt(
    'INSERT INTO moment_comments (moment_id, ts, author, content, reply_to, handled) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(momentId, Date.now(), author, content, replyTo, handled ? 1 : 0).lastInsertRowid;
}
// 你留的、TA 还没看过的留言（从早到晚），带上那条动态的正文。
// 如果是回复某条留言，再带上被回复的那条（谁说的、说了什么），TA 才知道你在接哪句话。
export function getPendingComments(limit = 5) {
  return stmt(
    `SELECT c.id, c.moment_id, c.ts, c.content, m.content AS moment_content,
            p.author AS parent_author, p.content AS parent_content
     FROM moment_comments c
     JOIN moments m ON m.id = c.moment_id
     LEFT JOIN moment_comments p ON p.id = c.reply_to
     WHERE c.author = 'user' AND c.handled = 0
     ORDER BY c.ts ASC, c.id ASC LIMIT ?`
  ).all(limit);
}
export function markCommentsHandled(ids) {
  const update = stmt('UPDATE moment_comments SET handled = 1 WHERE id = ?');
  for (const id of ids) update.run(id);
}

// ---------- 论坛笔记 ----------
// phosphor 逛完论坛后把走过的每一步记下来（见 phosphor.js 的 rememberForumSteps），
// 下次醒来取最近几条给 TA 看。表里只留最新 FORUM_NOTES_KEEP 条，不会一直涨。
const FORUM_NOTES_KEEP = 50;

const addForumNotesTx = db.transaction((notes) => {
  const insert = stmt('INSERT INTO forum_notes (ts, command, excerpt) VALUES (?, ?, ?)');
  for (const n of notes) insert.run(n.ts ?? Date.now(), String(n.command ?? ''), n.excerpt ?? null);
  stmt(
    'DELETE FROM forum_notes WHERE id NOT IN (SELECT id FROM forum_notes ORDER BY ts DESC, id DESC LIMIT ?)'
  ).run(FORUM_NOTES_KEEP);
});

export function addForumNotes(notes) {
  if (!Array.isArray(notes) || !notes.length) return;
  addForumNotesTx(notes);
}

// 最近 limit 条（从早到晚）
export function getForumNotes(limit = 6) {
  return stmt('SELECT ts, command, excerpt FROM forum_notes ORDER BY ts DESC, id DESC LIMIT ?').all(limit).reverse();
}

// 对话记录：由外部聊天前端主动上报，phosphor 拿它算密度、当"最近聊了什么"的真实上下文。
// source：哪来的（aru / app / leto/public …）；ts：补录历史时传当时的时间。
export function addConversationMessage(speaker, content, source = null, ts = null) {
  const when = Number.isFinite(Number(ts)) && Number(ts) > 0 ? Number(ts) : Date.now();
  stmt('INSERT INTO conversation_log (ts, speaker, content, source) VALUES (?, ?, ?, ?)').run(
    when,
    speaker ?? null,
    content ?? '',
    source ?? null
  );
}
export function getRecentConversation(limit = 20) {
  const rows = stmt('SELECT * FROM conversation_log ORDER BY ts DESC LIMIT ?').all(limit);
  return rows.reverse(); // 按时间正序返回，方便直接拼进 prompt
}
export function countRecentConversation(windowMs) {
  return stmt('SELECT COUNT(*) AS c FROM conversation_log WHERE ts >= ?').get(Date.now() - windowMs).c;
}

// ---------- 对话记录的归档 ----------
// 从"最近的对话"里搬出来的原话。平时不读，翻旧账时才查（跳天锚点、按时间回查）。

export function listArchivedConversation(limit = 50) {
  return stmt('SELECT ts, speaker, content, source FROM conversation_archive ORDER BY ts DESC, id DESC LIMIT ?')
    .all(limit)
    .reverse();
}

export function countArchivedConversation() {
  return stmt('SELECT COUNT(*) AS c FROM conversation_archive').get().c;
}

// 在归档里按原文找（大小写不敏感的子串，不是语义检索）。
// 想知道某句话是什么时候说的、当时前后聊了什么，用这个。
export function searchArchivedConversation(query, limit = 20) {
  const q = String(query ?? '').trim();
  if (!q) return [];
  return stmt(
    'SELECT ts, speaker, content, source FROM conversation_archive WHERE content LIKE ? ORDER BY ts DESC, id DESC LIMIT ?'
  )
    .all(`%${q}%`, limit)
    .reverse();
}

// 窗口之前的"锚点"：每 bucketMs 一个桶，取桶里最后一条。
// conversation_log 和归档一起查，所以记录被整理过之后，更早的事也还看得见。
export function getConversationAnchors({ before, since, bucketMs, limit = 8 }) {
  const bucket = Math.max(Number(bucketMs) || 6 * 60 * 60 * 1000, 60 * 1000);
  const end = Number.isFinite(before) ? before : Date.now();
  const start = Number.isFinite(since) ? since : 0;
  const head = 'SELECT ts, speaker, content, source FROM';
  const rows = [
    ...stmt(`${head} conversation_log WHERE ts < ? AND ts >= ? ORDER BY ts ASC`).all(end, start),
    ...stmt(`${head} conversation_archive WHERE ts < ? AND ts >= ? ORDER BY ts ASC`).all(end, start),
  ].sort((a, b) => a.ts - b.ts);
  const buckets = new Map();
  for (const r of rows) buckets.set(Math.floor(r.ts / bucket), r);
  return [...buckets.values()].slice(-limit);
}

// ---------- 断片记录 ----------
// gateway 发现某一轮回复既没有正文也没有思考、什么都没落进 conversation_log 时记一笔。
// 聊天里出现的"断片"（前面还接着，中间像读别人的字）就从这里查。

export function logCaptureWarning({ reason, note = null }) {
  return stmt('INSERT INTO capture_warnings (ts, reason, note) VALUES (?, ?, ?)').run(
    Date.now(),
    String(reason ?? 'unknown'),
    note ?? null
  ).lastInsertRowid;
}

export function getRecentCaptureWarnings(limit = 20) {
  return stmt('SELECT ts, reason, note FROM capture_warnings ORDER BY ts DESC, id DESC LIMIT ?').all(limit);
}

// ---------- 对话记录整理 ----------
// conversation_log 只追加不删，时间长了会一直涨。phosphor 隔一段时间整理一次（见 phosphor.js 的 cleanupTick）。
// 上次整理的时间记在 meta 表里，进程重启不会重复清，也不会因为重启把计时清零。
//
// 整理不是直接删：先把要清的那些搬进 conversation_archive，再删 conversation_log。
// 这样"最近的对话"窗口变短了，但原话还在，跳天锚点和按时间回查都还能读到。
// .env 的 CONVERSATION_ARCHIVE=0 可以退回老做法（直接删）。
const CONVERSATION_CLEANED_KEY = 'conversation_log_cleaned_at';

// 用 IMMEDIATE 事务先拿写锁再判断到没到时间，和旧日记迁移同一个做法。
// 第一次运行（meta 里还没有记录）只记下现在的时间，从这一刻开始算，不立刻清。
// 删的是 maxAgeMs 以前的记录，但最新 keep 条无论多旧都留着，免得清完"最近的对话"是空的。
const pruneConversationLogTx = db.transaction(({ intervalMs, maxAgeMs, keep, archive, archiveKeepDays, now }) => {
  const markNow = () =>
    stmt('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(CONVERSATION_CLEANED_KEY, String(now));
  const row = stmt('SELECT value FROM meta WHERE key = ?').get(CONVERSATION_CLEANED_KEY);
  const last = Number(row?.value);
  if (!row || !Number.isFinite(last)) {
    markNow();
    return null;
  }
  if (now - last < intervalMs) return null;

  const doomed = stmt(
    `SELECT id, ts, speaker, content, source FROM conversation_log
     WHERE ts < ?
       AND id NOT IN (SELECT id FROM conversation_log ORDER BY ts DESC, id DESC LIMIT ?)`
  ).all(now - maxAgeMs, keep);

  let archived = 0;
  if (doomed.length) {
    if (archive) {
      const insert = stmt(
        'INSERT INTO conversation_archive (ts, speaker, content, source, archived_at) VALUES (?, ?, ?, ?, ?)'
      );
      for (const r of doomed) insert.run(r.ts, r.speaker, r.content, r.source ?? null, now);
      archived = doomed.length;
      // 归档也不是无底洞：超过保留天数的丢掉（0 = 永久保留）
      if (archiveKeepDays > 0) {
        stmt('DELETE FROM conversation_archive WHERE ts < ?').run(now - archiveKeepDays * 24 * 60 * 60 * 1000);
      }
    }
    const ids = doomed.map((r) => r.id);
    stmt(`DELETE FROM conversation_log WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
  }
  markNow();
  return { deleted: doomed.length, archived };
});

// 到时间了就整理，返回 { deleted, archived }（可能是 0）；还没到时间返回 null。
export function pruneConversationLogIfDue({ intervalMs, maxAgeMs, keep, archive = true, archiveKeepDays = 180 }) {
  return pruneConversationLogTx.immediate({ intervalMs, maxAgeMs, keep, archive, archiveKeepDays, now: Date.now() });
}

// 导出语料：conversation_log 和归档合在一起，按时间正序。
// 小满要把 10-09 起三周的东西喂给 Latent，所以这里连归档一起吐，
// 不然整理过的那几天在导出里就是空的。
export function listConversationForExport({ from = 0, to = Number.MAX_SAFE_INTEGER } = {}) {
  return stmt(
    `SELECT ts, speaker, content, source FROM conversation_log WHERE ts >= ? AND ts <= ?
     UNION ALL
     SELECT ts, speaker, content, source FROM conversation_archive WHERE ts >= ? AND ts <= ?
     ORDER BY ts ASC`
  ).all(from, to, from, to);
}

// 关库。重复调用安全：已关就跳过。
export function closeDb() {
  if (db.open) {
    stmtCache.clear();
    db.close();
  }
}

// 三个进程（vesper / vesper-gateway / phosphor）都 import 这个文件，
// 所以在这里统一挂退出收尾：pm2 stop / restart 发 SIGINT，kill 发 SIGTERM，
// 正常退出或未捕获异常退出走 exit。
process.once('exit', closeDb);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    console.log(`received ${signal}, closing database and exiting`);
    closeDb();
    process.exit(0);
  });
}

export default db;
