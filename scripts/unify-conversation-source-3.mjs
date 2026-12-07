// 补丁三：对齐最终效果。
//
//   [11-29 15:46] 小满[aru]: 我今天去医院了
//   [11-29 16:47] 豆枝南[leto/public]: “一句话…”
//
// 两件事：
//   1. 上下文里他读到的时间去掉年份，和导出口一致
//   2. 录入接口支持传 ts——Leto 那边是补录历史，不能都写成「现在」
//
// 在 /root/vesper-phosphor 下跑：
//   node scripts/unify-conversation-source-3.mjs
//
// 前提：先跑过 1 和 2。
import fs from 'fs';
import { execFileSync } from 'child_process';

const P = [
  // ─────────── src/state.js：addConversationMessage 收 ts ───────────
  {
    file: 'src/state.js',
    label: 'addConversationMessage 允许指定时间',
    find: [
      'export function addConversationMessage(speaker, content, source = null) {',
      "  stmt('INSERT INTO conversation_log (ts, speaker, content, source) VALUES (?, ?, ?, ?)').run(",
      '    Date.now(),',
    ].join('\n'),
    replace: [
      '// ts 可选：Leto 那边补录历史消息时要传当时的时间，',
      '// 不传就是现在（聊天实时发生的情况）。',
      'export function addConversationMessage(speaker, content, source = null, ts = null) {',
      '  const when = Number.isFinite(Number(ts)) && Number(ts) > 0 ? Number(ts) : Date.now();',
      "  stmt('INSERT INTO conversation_log (ts, speaker, content, source) VALUES (?, ?, ?, ?)').run(",
      '    when,',
    ].join('\n'),
  },

  // ─────────── src/vesper.js：/wake/conversation 收 ts ───────────
  {
    file: 'src/vesper.js',
    label: '单条录入收 ts',
    find: [
      "  if (!content) return res.status(400).json({ error: 'content required' });",
      '  addConversationMessage(speaker, content, source);',
    ].join('\n'),
    replace: [
      "  if (!content) return res.status(400).json({ error: 'content required' });",
      '  addConversationMessage(speaker, content, source, req.body.ts ?? null);',
    ].join('\n'),
  },
  {
    file: 'src/vesper.js',
    label: '批量录入每条可各带自己的时间',
    find: '    for (const m of messages) addConversationMessage(m.speaker, m.content, m.source ?? source);',
    replace: '    for (const m of messages) addConversationMessage(m.speaker, m.content, m.source ?? source, m.ts ?? null);',
  },
];

let failed = false;
const planned = new Map();

for (const step of P) {
  if (!fs.existsSync(step.file)) {
    console.error(`✗ ${step.file} 不存在`);
    failed = true;
    continue;
  }
  const original = planned.get(step.file)?.original ?? fs.readFileSync(step.file, 'utf8');
  const text = planned.get(step.file)?.text ?? original;
  const first = text.indexOf(step.find);
  if (first === -1) {
    if (text.includes(step.replace)) {
      console.log(`· ${step.file}：${step.label} —— 已经是新的，跳过`);
      planned.set(step.file, { original, text });
      continue;
    }
    console.error(`✗ ${step.file}：找不到「${step.label}」`);
    failed = true;
    continue;
  }
  const next = text.slice(0, first) + step.replace + text.slice(first + step.find.length);
  planned.set(step.file, { original, text: next });
}

// context.js 的那一行：两种当前形态都可能（补丁二跑了或没跑），用正则统一
{
  const file = 'src/context.js';
  const original = planned.get(file)?.original ?? fs.readFileSync(file, 'utf8');
  let text = planned.get(file)?.text ?? original;
  const before = text;
  text = text.replace(
    /lines\.push\(`\[\$\{formatWallTime\(new Date\(e\.ts\)\)\}\] \$\{e\.speaker\}(.*?): \$\{e\.content\}`\);/,
    'lines.push(`[${formatWallTime(new Date(e.ts)).slice(5)}] ${e.speaker}$1: ${e.content}`);'
  );
  if (text === before) {
    if (text.includes('.slice(5)}]')) console.log('· src/context.js：时间已经截短，跳过');
    else {
      console.error('✗ src/context.js：找不到那行 lines.push');
      failed = true;
    }
  }
  planned.set(file, { original, text });
}

if (failed) {
  console.error('\n没改任何文件。');
  process.exit(1);
}

for (const [file, { original, text }] of planned) {
  if (original === text) {
    console.log(`· ${file} 没有变化`);
    continue;
  }
  fs.writeFileSync(`${file}.bak3`, original);
  fs.writeFileSync(file, text);
  console.log(`✓ ${file} 改好了（备份 ${file}.bak3）`);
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

if (broken) process.exit(1);

console.log('\n下一步：pm2 restart vesper vesper-gateway phosphor --update-env');