// 一次改完。下不到多文件的话，只跑这一个就够。
//
//   node scripts/unify-conversation.mjs
//
// 它做四件事：
//   1. 写出 src/conversation-source.js（格式函数，不靠下载）
//   2. 给 conversation_log 加 source 列，addConversationMessage 收 source 和 ts
//   3. 让 gateway / bark / echo-relay 按来源记账，并补上「他说的每一句」
//   4. 让他读到的上下文带来源，时间去掉年份
//
// 每一处都按原文精确匹配。任何一处找不到就整体不动，并告诉你哪一处。
// 先备份，再写，再 node --check。
import fs from 'fs';
import { execFileSync } from 'child_process';

// ── 1. 格式函数（原样写出，不从网上拉） ──
const SOURCE_FILE = [
  '// 统一量度：conversation_log 的每一行怎么写成一句话。',
  '//',
  '//   [11-29 15:46] 小满[aru]: 我今天去医院了',
  '//   [11-29 16:47] 豆枝南[leto/public]: “一句话…”',
  '//',
  '// 四个要素：时间（MM-DD HH:mm）、说话人、来源（方括号）、冒号。',
  '//',
  '// ── 为什么不把这一行直接存进 content ──',
  '//',
  '//   1. 聊天气泡：chat-windows.js 把 content 原样交给前端画，每句前面会挂一串前缀。',
  '//   2. 跨前端去重：cross-front.js 拿 content 前 20 字去客户端历史里找，带前缀就永远对不上。',
  '//   3. 上下文：context.js 自己已经拼了时间和说话人，会双前缀。',
  '//',
  '// 所以正文存干净的 content，另存一列 source；要那一行时现拼。',
  "import { formatDateTime } from './wall-time.js';",
  '',
  'export const KNOWN_SOURCES = [',
  "  'aru',",
  "  'aru/bridge',",
  "  'app',",
  "  'heartbeat/chat',",
  "  'heartbeat/diary',",
  "  'leto/private',",
  "  'leto/public',",
  '];',
  '',
  "export const SOURCE_UNKNOWN = 'unknown';",
  '',
  'export function normalizeSource(value, fallback = SOURCE_UNKNOWN) {',
  "  const s = String(value ?? '').trim().slice(0, 48);",
  '  return s || fallback;',
  '}',
  '',
  '// [11-29 15:46] 小满[aru]: 内容',
  'export function formatConversationLine(row) {',
  '  const when = formatDateTime(Number(row?.ts) || Date.now()).slice(5);',
  "  const who = String(row?.speaker ?? '').trim() || 'unknown';",
  '  const src = normalizeSource(row?.source);',
  "  const body = String(row?.content ?? '');",
  '  return `[${when}] ${who}[${src}]: ${body}`;',
  '}',
  '',
  '// 带年份的版本，跨年语料用。',
  'export function formatConversationLineFull(row) {',
  '  const when = formatDateTime(Number(row?.ts) || Date.now());',
  "  const who = String(row?.speaker ?? '').trim() || 'unknown';",
  '  const src = normalizeSource(row?.source);',
  "  const body = String(row?.content ?? '');",
  '  return `[${when}] ${who}[${src}]: ${body}`;',
  '}',
  '',
  'export function formatConversationLines(rows, { full = false } = {}) {',
  '  const fn = full ? formatConversationLineFull : formatConversationLine;',
  "  return (rows ?? []).map(fn).join('\\n');",
  '}',
  '',
].join('\n');

const P = [
  // ───────── state.js ─────────
  {
    file: 'src/state.js',
    label: '旧库补 source 列',
    find: '  "ALTER TABLE wake_log ADD COLUMN error TEXT",',
    replace: [
      '  "ALTER TABLE wake_log ADD COLUMN error TEXT",',
      '  "ALTER TABLE conversation_log ADD COLUMN source TEXT",',
      '  "ALTER TABLE conversation_archive ADD COLUMN source TEXT",',
    ].join('\n'),
  },
  {
    file: 'src/state.js',
    label: 'addConversationMessage 收 source 和 ts',
    find: [
      'export function addConversationMessage(speaker, content) {',
      "  stmt('INSERT INTO conversation_log (ts, speaker, content) VALUES (?, ?, ?)').run(",
      '    Date.now(),',
      '    speaker ?? null,',
      "    content ?? ''",
      '  );',
      '}',
    ].join('\n'),
    replace: [
      '// source：哪来的（aru / app / leto/public …）；ts：补录历史时传当时的时间。',
      'export function addConversationMessage(speaker, content, source = null, ts = null) {',
      '  const when = Number.isFinite(Number(ts)) && Number(ts) > 0 ? Number(ts) : Date.now();',
      "  stmt('INSERT INTO conversation_log (ts, speaker, content, source) VALUES (?, ?, ?, ?)').run(",
      '    when,',
      '    speaker ?? null,',
      "    content ?? '',",
      '    source ?? null',
      '  );',
      '}',
    ].join('\n'),
  },
  {
    file: 'src/state.js',
    label: '整理对话时带上 source',
    find: 'SELECT id, ts, speaker, content FROM conversation_log',
    replace: 'SELECT id, ts, speaker, content, source FROM conversation_log',
  },
  {
    file: 'src/state.js',
    label: '归档写入带 source',
    find: 'INSERT INTO conversation_archive (ts, speaker, content, archived_at) VALUES (?, ?, ?, ?)',
    replace: 'INSERT INTO conversation_archive (ts, speaker, content, source, archived_at) VALUES (?, ?, ?, ?, ?)',
  },
  {
    file: 'src/state.js',
    label: '归档传参',
    find: 'for (const r of doomed) insert.run(r.ts, r.speaker, r.content, now);',
    replace: 'for (const r of doomed) insert.run(r.ts, r.speaker, r.content, r.source ?? null, now);',
  },
  {
    file: 'src/state.js',
    label: '归档列表带 source',
    find: 'SELECT ts, speaker, content FROM conversation_archive ORDER BY ts DESC, id DESC LIMIT ?',
    replace: 'SELECT ts, speaker, content, source FROM conversation_archive ORDER BY ts DESC, id DESC LIMIT ?',
  },
  {
    file: 'src/state.js',
    label: '归档搜索带 source',
    find: 'SELECT ts, speaker, content FROM conversation_archive WHERE content LIKE ?',
    replace: 'SELECT ts, speaker, content, source FROM conversation_archive WHERE content LIKE ?',
  },
  {
    file: 'src/state.js',
    label: '跳天锚点带 source',
    find: "const head = 'SELECT ts, speaker, content FROM';",
    replace: "const head = 'SELECT ts, speaker, content, source FROM';",
  },
  {
    file: 'src/state.js',
    label: '加导出用查询',
    find: '// 关库。重复调用安全：已关就跳过。',
    replace: [
      '// 导出语料：log 和归档合在一起，按时间正序。',
      'export function listConversationForExport({ from = 0, to = Number.MAX_SAFE_INTEGER } = {}) {',
      '  return stmt(',
      '    `SELECT ts, speaker, content, source FROM conversation_log WHERE ts >= ? AND ts <= ?',
      '     UNION ALL',
      '     SELECT ts, speaker, content, source FROM conversation_archive WHERE ts >= ? AND ts <= ?',
      '     ORDER BY ts ASC`',
      '  ).all(from, to, from, to);',
      '}',
      '',
      '// 关库。重复调用安全：已关就跳过。',
    ].join('\n'),
  },

  // ───────── vesper.js ─────────
  {
    file: 'src/vesper.js',
    label: '导入导出函数',
    find: "  getRecentConversation,\n} from './state.js';",
    replace: [
      '  getRecentConversation,',
      '  listConversationForExport,',
      "} from './state.js';",
      "import { formatConversationLines } from './conversation-source.js';",
    ].join('\n'),
  },
  {
    file: 'src/vesper.js',
    label: '/wake/conversation 收 source 和 ts',
    find: [
      '  const { speaker, content, messages } = req.body;',
      '  if (Array.isArray(messages)) {',
      '    for (const m of messages) addConversationMessage(m.speaker, m.content);',
      '    return res.json({ ok: true, count: messages.length });',
      '  }',
      "  if (!content) return res.status(400).json({ error: 'content required' });",
      '  addConversationMessage(speaker, content);',
    ].join('\n'),
    replace: [
      '  const { speaker, content, messages, ts } = req.body;',
      '  // source 由调用方说了算：heartbeat 填 heartbeat/chat，Leto 填 leto/private、leto/public。',
      '  // 没填就是 null，导出时落成 unknown —— 不猜。',
      '  const source = req.body.source ?? null;',
      '  if (Array.isArray(messages)) {',
      '    for (const m of messages) addConversationMessage(m.speaker, m.content, m.source ?? source, m.ts ?? ts ?? null);',
      '    return res.json({ ok: true, count: messages.length });',
      '  }',
      "  if (!content) return res.status(400).json({ error: 'content required' });",
      '  addConversationMessage(speaker, content, source, ts ?? null);',
    ].join('\n'),
  },
  {
    file: 'src/vesper.js',
    label: '加导出接口',
    find: "app.get('/wake/conversation', requireApiKey, (req, res) => {",
    replace: [
      '// 按统一格式导出语料，一行一条：',
      '//   /wake/conversation/export?from=2026-10-09&to=2026-11-29&full=1',
      '// full=1 带上年份。',
      "app.get('/wake/conversation/export', requireApiKey, (req, res) => {",
      '  const from = req.query.from ? Date.parse(req.query.from) : 0;',
      '  const to = req.query.to',
      '    ? Date.parse(req.query.to) + 24 * 60 * 60 * 1000 - 1',
      '    : Number.MAX_SAFE_INTEGER;',
      '  if (!Number.isFinite(from) || !Number.isFinite(to)) {',
      "    return res.status(400).json({ error: 'from/to 要写成 2026-10-09 这样' });",
      '  }',
      '  const rows = listConversationForExport({ from, to });',
      "  const full = String(req.query.full ?? '') === '1';",
      "  res.type('text/plain; charset=utf-8').send(formatConversationLines(rows, { full }));",
      '});',
      '',
      "app.get('/wake/conversation', requireApiKey, (req, res) => {",
    ].join('\n'),
  },

  // ───────── gateway.js ─────────
  {
    file: 'src/gateway.js',
    label: '认来源的小函数',
    find: "const AI_NAME = process.env.AI_DISPLAY_NAME || 'assistant';",
    replace: [
      "const AI_NAME = process.env.AI_DISPLAY_NAME || 'assistant';",
      '',
      '// 这一轮该记成哪个来源。',
      '// 前端可以带 X-Vesper-Source 头说清楚；没带就用 CONVERSATION_SOURCE_DEFAULT，默认 aru。',
      'function conversationSourceOf(req) {',
      "  const header = String(req.headers['x-vesper-source'] ?? '').trim();",
      '  if (header) return header.slice(0, 48);',
      "  return String(process.env.CONVERSATION_SOURCE_DEFAULT ?? 'aru').trim() || 'aru';",
      '}',
    ].join('\n'),
  },
  {
    file: 'src/gateway.js',
    label: 'recordUserMessage 收来源',
    find: 'function recordUserMessage(messages) {',
    replace: 'function recordUserMessage(messages, source) {',
  },
  {
    file: 'src/gateway.js',
    label: '记录对方的话带来源',
    find: '    addConversationMessage(USER_NAME, cleaned);',
    replace: '    addConversationMessage(USER_NAME, cleaned, source);',
  },
  {
    file: 'src/gateway.js',
    label: '算出来源并传进去',
    find: '  if (recordConversation) recordUserMessage(req.body.messages);',
    replace: [
      '  const conversationSource = conversationSourceOf(req);',
      '  if (recordConversation) recordUserMessage(req.body.messages, conversationSource);',
    ].join('\n'),
  },
  {
    file: 'src/gateway.js',
    label: '记录回复带来源',
    find: '            addConversationMessage(AI_NAME, trimmed);',
    replace: '            addConversationMessage(AI_NAME, trimmed, conversationSource);',
  },

  // ───────── actions/bark.js ─────────
  {
    file: 'src/actions/bark.js',
    label: 'bark 引入账本',
    find: "import { isWakeBridgeEnabled, submitWakeEvent } from './wake-bridge.js';",
    replace: [
      "import { isWakeBridgeEnabled, submitWakeEvent } from './wake-bridge.js';",
      "import { addConversationMessage } from '../state.js';",
      '',
      "const AI_NAME = process.env.AI_DISPLAY_NAME || 'assistant';",
    ].join('\n'),
  },
  {
    file: 'src/actions/bark.js',
    label: 'bark 说的话先进账本',
    find: "  const message = stripNamePrefix(detail) || '嗨，我醒了';",
    replace: [
      "  const message = stripNamePrefix(detail) || '嗨，我醒了';",
      '',
      '  // 先说给自己听：这句话进了账本，下次醒来才读得到。',
      '  // 放在推送之前——“他说了”不取决于推送成不成功。',
      '  try {',
      "    addConversationMessage(AI_NAME, message, 'heartbeat/chat');",
      '  } catch (err) {',
      "    console.error('bark(): 这句话没记进 conversation_log', err.message);",
      '  }',
    ].join('\n'),
  },

  // ───────── echo-relay.js ─────────
  {
    file: 'src/echo-relay.js',
    label: 'echo-relay 引入账本',
    find: "import { getRecentConversation } from './state.js';",
    replace: "import { getRecentConversation, addConversationMessage } from './state.js';",
  },
  {
    file: 'src/echo-relay.js',
    label: 'echo-relay 认出自己的名字',
    find: "const USER_NAME = process.env.USER_DISPLAY_NAME || 'user';",
    replace: [
      "const USER_NAME = process.env.USER_DISPLAY_NAME || 'user';",
      "const AI_NAME = process.env.AI_DISPLAY_NAME || 'assistant';",
    ].join('\n'),
  },
  {
    file: 'src/echo-relay.js',
    label: 'replyToChat 推出去的也落账本',
    find: [
      "  const t = String(text ?? '').trim();",
      "  if (!t) return { ok: false, status: 0, body: 'empty' };",
    ].join('\n'),
    replace: [
      "  const t = String(text ?? '').trim();",
      "  if (!t) return { ok: false, status: 0, body: 'empty' };",
      '',
      '  // 以前这里什么都没写，注释还说“已经被 decide 记过了”——没人记。',
      '  try {',
      "    addConversationMessage(AI_NAME, t, 'heartbeat/chat');",
      '  } catch (err) {',
      "    console.error('chat: 这句话没记进 conversation_log', err.message);",
      '  }',
    ].join('\n'),
  },
  {
    file: 'src/echo-relay.js',
    label: '把那句假注释改对',
    find: [
      '// 不再经过一次模型，所以不走 askUpstream。它已经被 decide 那边记过库了。',
    ].join('\n'),
    replace: [
      '// 不再经过一次模型，所以不走 askUpstream。',
      '// 账本由这里自己记（2026-11-29）：以前以为 decide 记过了，其实没有。',
    ].join('\n'),
  },

  // ───────── context.js ─────────
  {
    file: 'src/context.js',
    label: '锚点带 source',
    find: [
      '    return rows.map((m) => ({',
      '      ts: m.ts,',
      "      speaker: m.speaker ?? '?',",
      '      content: clip(m.content),',
      '      anchor: true,',
      '    }));',
    ].join('\n'),
    replace: [
      '    return rows.map((m) => ({',
      '      ts: m.ts,',
      "      speaker: m.speaker ?? '?',",
      '      content: clip(m.content),',
      '      source: m.source ?? null,',
      '      anchor: true,',
      '    }));',
    ].join('\n'),
  },
  {
    file: 'src/context.js',
    label: '最近对话带 source',
    find: [
      '  const chat = getRecentConversation(limit).map((m) => ({',
      '    ts: m.ts,',
      "    speaker: m.speaker ?? '?',",
      '    content: clip(m.content),',
      '  }));',
    ].join('\n'),
    replace: [
      '  const chat = getRecentConversation(limit).map((m) => ({',
      '    ts: m.ts,',
      "    speaker: m.speaker ?? '?',",
      '    content: clip(m.content),',
      '    source: m.source ?? null,',
      '  }));',
    ].join('\n'),
  },
  {
    file: 'src/context.js',
    label: '拼文本时带上来源、时间去年份',
    find: '    lines.push(`[${formatWallTime(new Date(e.ts))}] ${e.speaker}: ${e.content}`);',
    replace: [
      '    // [11-29 15:46] 小满[aru]: 内容',
      '    // 没有 source 的老数据不加括号，不凭空造一个。',
      "    const from = e.source ? `[${e.source}]` : '';",
      '    lines.push(`[${formatWallTime(new Date(e.ts)).slice(5)}] ${e.speaker}${from}: ${e.content}`);',
    ].join('\n'),
  },
];

// ── 2. 逐文件应用 ──
const byFile = new Map();
for (const step of P) {
  if (!byFile.has(step.file)) byFile.set(step.file, []);
  byFile.get(step.file).push(step);
}

let failed = false;
const planned = new Map();

for (const [file, steps] of byFile) {
  if (!fs.existsSync(file)) {
    console.error(`✗ ${file} 不存在 —— 先在 /root/vesper-phosphor 下跑`);
    failed = true;
    continue;
  }
  const original = fs.readFileSync(file, 'utf8');
  let text = original;
  for (const step of steps) {
    const first = text.indexOf(step.find);
    if (first === -1) {
      if (text.includes(step.replace)) {
        console.log(`· ${file}：${step.label} —— 已是新的，跳过`);
        continue;
      }
      console.error(`✗ ${file}：找不到「${step.label}」`);
      failed = true;
      continue;
    }
    if (text.indexOf(step.find, first + 1) !== -1) {
      console.error(`✗ ${file}：「${step.label}」出现不止一次`);
      failed = true;
      continue;
    }
    text = text.slice(0, first) + step.replace + text.slice(first + step.find.length);
  }
  planned.set(file, { original, text });
}

if (failed) {
  console.error('\n没改任何文件。把上面这几处贴给我。');
  process.exit(1);
}

// ── 3. 写出去 ──
const sourceExisted = fs.existsSync('src/conversation-source.js');
const oldSource = sourceExisted ? fs.readFileSync('src/conversation-source.js', 'utf8') : null;
if (oldSource !== SOURCE_FILE) {
  fs.writeFileSync('src/conversation-source.js', SOURCE_FILE);
  console.log('✓ src/conversation-source.js 写好了');
} else {
  console.log('· src/conversation-source.js 已经是最新的');
}

for (const [file, { original, text }] of planned) {
  if (original === text) {
    console.log(`· ${file} 没有变化`);
    continue;
  }
  fs.writeFileSync(`${file}.unify.bak`, original);
  fs.writeFileSync(file, text);
  console.log(`✓ ${file} 改好了（备份 ${file}.unify.bak）`);
}

// ── 4. 语法检查 ──
const files = ['src/conversation-source.js', ...planned.keys()];
let broken = false;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    console.log(`  ${file} 语法 OK`);
  } catch (e) {
    broken = true;
    console.error(`  ${file} 语法有问题：${e.stderr?.toString() || e.message}`);
  }
}

if (broken) {
  console.error('\n语法没过。把所有 .unify.bak 换回去：');
  console.error('  for f in src/*.unify.bak src/actions/*.unify.bak; do mv "$f" "${f%.unify.bak}"; done');
  process.exit(1);
}

console.log('\n下一步：');
console.log('  pm2 restart vesper vesper-gateway phosphor --update-env');