// 统一量度：给 conversation_log 加 source 列，让每个前端按同一格式记账。
//
// 在 /root/vesper-phosphor 下跑：
//   node scripts/unify-conversation-source.mjs
//
// ── 为什么不整文件覆盖 ──
//
// VPS 本地的代码和 GitHub 已经分叉，不能 git pull，也不能拿仓库里的版本盖回来。
// 所以这里只做定点替换：每一处都按原文精确匹配，
// 任何一处找不到就整体不动，并告诉你哪一处没找到 —— 不留半截改完的文件。
//
// ── 改了什么 ──
//
// 表里存干净的 content，另存一列 source。
// 不把「[2026-11-29 15:36] assistant[aru]」写进 content，
// 因为那样会同时坏掉聊天气泡、cross-front 去重和 decide 的上下文（见 conversation-source.js）。
// 要那行字面的时候现拼。
import fs from 'fs';
import { execFileSync } from 'child_process';

const P = [
  // ─────────── src/state.js ───────────
  {
    file: 'src/state.js',
    label: '旧库补 source 列（新库建表后也会跑一次 ALTER，报 duplicate column 就忽略）',
    find: '  "ALTER TABLE wake_log ADD COLUMN error TEXT",',
    replace: [
      '  "ALTER TABLE wake_log ADD COLUMN error TEXT",',
      '  "ALTER TABLE conversation_log ADD COLUMN source TEXT",',
      '  "ALTER TABLE conversation_archive ADD COLUMN source TEXT",',
    ].join('\n'),
  },
  {
    file: 'src/state.js',
    label: 'addConversationMessage 接收来源',
    find: 'export function addConversationMessage(speaker, content) {',
    replace: 'export function addConversationMessage(speaker, content, source = null) {',
  },
  {
    file: 'src/state.js',
    label: 'addConversationMessage 写入 source',
    find: "  stmt('INSERT INTO conversation_log (ts, speaker, content) VALUES (?, ?, ?)').run(",
    replace: "  stmt('INSERT INTO conversation_log (ts, speaker, content, source) VALUES (?, ?, ?, ?)').run(",
  },
  {
    file: 'src/state.js',
    label: 'addConversationMessage 传参',
    find: "    speaker ?? null,\n    content ?? ''\n  );",
    replace: "    speaker ?? null,\n    content ?? '',\n    source ?? null\n  );",
  },
  {
    file: 'src/state.js',
    label: '整理对话时把 source 一起搬进归档',
    find: 'SELECT id, ts, speaker, content FROM conversation_log',
    replace: 'SELECT id, ts, speaker, content, source FROM conversation_log',
  },
  {
    file: 'src/state.js',
    label: '归档写入带上 source',
    find: 'INSERT INTO conversation_archive (ts, speaker, content, archived_at) VALUES (?, ?, ?, ?)',
    replace: 'INSERT INTO conversation_archive (ts, speaker, content, source, archived_at) VALUES (?, ?, ?, ?, ?)',
  },
  {
    file: 'src/state.js',
    label: '归档写入传参',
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
    label: '加一个导出用的查询（连归档一起吐）',
    find: '// 关库。重复调用安全：已关就跳过。',
    replace: [
      '// 导出语料：conversation_log 和归档合在一起，按时间正序。',
      '// 小满要把 10-09 起三周的东西喂给 Latent，所以这里连归档一起吐，',
      '// 不然整理过的那几天在导出里就是空的。',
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

  // ─────────── src/vesper.js ───────────
  {
    file: 'src/vesper.js',
    label: '导入导出用的两个东西',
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
    label: '/wake/conversation 接收 source',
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
      '  const { speaker, content, messages } = req.body;',
      '  // source 由调用方说了算：heartbeat 填 heartbeat/chat、heartbeat/diary，',
      '  // Leto 填 leto/private、leto/public（公聊里其他人也当 speaker 传）。',
      '  // 没填就记成 null，导出时会落成 unknown —— 不猜。',
      '  const source = req.body.source ?? null;',
      '  if (Array.isArray(messages)) {',
      '    for (const m of messages) addConversationMessage(m.speaker, m.content, m.source ?? source);',
      '    return res.json({ ok: true, count: messages.length });',
      '  }',
      "  if (!content) return res.status(400).json({ error: 'content required' });",
      '  addConversationMessage(speaker, content, source);',
    ].join('\n'),
  },
  {
    file: 'src/vesper.js',
    label: '加按统一格式导出语料的接口',
    find: "app.get('/wake/conversation', requireApiKey, (req, res) => {",
    replace: [
      '// 按统一格式导出语料：一行一条 [YYYY-MM-DD HH:mm] speaker[source]内容',
      '//   /wake/conversation/export?from=2026-10-09&to=2026-11-29',
      '// 不传就是全部。连归档一起吐。给 Latent 啃语料用。',
      "app.get('/wake/conversation/export', requireApiKey, (req, res) => {",
      '  const from = req.query.from ? Date.parse(req.query.from) : 0;',
      '  const to = req.query.to',
      '    ? Date.parse(req.query.to) + 24 * 60 * 60 * 1000 - 1',
      '    : Number.MAX_SAFE_INTEGER;',
      '  if (!Number.isFinite(from) || !Number.isFinite(to)) {',
      "    return res.status(400).json({ error: 'from/to 要写成 2026-10-09 这样' });",
      '  }',
      '  const rows = listConversationForExport({ from, to });',
      "  res.type('text/plain; charset=utf-8').send(formatConversationLines(rows));",
      '});',
      '',
      "app.get('/wake/conversation', requireApiKey, (req, res) => {",
    ].join('\n'),
  },

  // ─────────── src/gateway.js ───────────
  {
    file: 'src/gateway.js',
    label: '认来源的小函数',
    find: "const AI_NAME = process.env.AI_DISPLAY_NAME || 'assistant';",
    replace: [
      "const AI_NAME = process.env.AI_DISPLAY_NAME || 'assistant';",
      '',
      '// 这一轮该记成哪个来源。',
      '//',
      '// chat / aru-chat 两条线路三个前端都在用：Aru、自建 /app、Aru 桥。',
      '// 光看请求分不出来，所以让前端自己带 X-Vesper-Source 头说清楚；',
      '// 没带就用 CONVERSATION_SOURCE_DEFAULT，默认 aru。',
      'function conversationSourceOf(req) {',
      "  const header = String(req.headers['x-vesper-source'] ?? '').trim();",
      '  if (header) return header.slice(0, 48);',
      "  return String(process.env.CONVERSATION_SOURCE_DEFAULT ?? 'aru').trim() || 'aru';",
      '}',
    ].join('\n'),
  },
  {
    file: 'src/gateway.js',
    label: 'recordUserMessage 接收来源',
    find: 'function recordUserMessage(messages) {',
    replace: 'function recordUserMessage(messages, source) {',
  },
  {
    file: 'src/gateway.js',
    label: '记录对方那句话时带上来源',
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
    label: '记录回复时带上同一来源',
    find: '            addConversationMessage(AI_NAME, trimmed);',
    replace: '            addConversationMessage(AI_NAME, trimmed, conversationSource);',
  },
];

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
        console.log(`· ${file}：${step.label} —— 已经是新的，跳过`);
        continue;
      }
      console.error(`✗ ${file}：找不到「${step.label}」`);
      failed = true;
      continue;
    }
    if (text.indexOf(step.find, first + 1) !== -1) {
      console.error(`✗ ${file}：「${step.label}」在文件里出现不止一次，不敢乱改`);
      failed = true;
      continue;
    }
    text = text.slice(0, first) + step.replace + text.slice(first + step.find.length);
  }
  planned.set(file, { original, text });
}

if (failed) {
  console.error('\n没改任何文件。把上面这几处贴给我，我按你本地的写法重给。');
  process.exit(1);
}

for (const [file, { original, text }] of planned) {
  if (original === text) {
    console.log(`· ${file} 没有变化`);
    continue;
  }
  fs.writeFileSync(`${file}.bak`, original);
  fs.writeFileSync(file, text);
  console.log(`✓ ${file} 改好了（原文件备份成 ${file}.bak）`);
}

let broken = false;
for (const file of planned.keys()) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    console.log(`  ${file} 语法 OK`);
  } catch (e) {
    broken = true;
    console.error(`  ${file} 语法有问题：${e.stderr?.toString() || e.message}`);
  }
}

if (broken) {
  console.error('\n语法没过，把 .bak 换回去吧：cp src/xxx.js.bak src/xxx.js');
  process.exit(1);
}

console.log('\n下一步：');
console.log('  pm2 restart vesper vesper-gateway phosphor --update-env');
console.log('（state.js 改了，三个进程都要重启）');