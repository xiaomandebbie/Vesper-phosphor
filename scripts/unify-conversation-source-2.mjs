// 补上「他说的每一句」进账本。
//
// 小满 2026-11-29：
//   「他说的每一句都要统一度量衡」
//   「说的话自己不记得……那就不是自己说的了」
//
// ── 查出来的真相 ──
//
// 他说的话只有两条路进了 conversation_log：Aru 聊天、网页聊天——
// 它们都经过 gateway，是 gateway 的 capture 记的。
//
// 而他自己醒来主动说的（bark 推送、replyToChat 推到网页）
// 一个字都没进去：phosphor.js 和 run-actions.js 从头到尾没引过 addConversationMessage。
// echo-relay.js 里那句「它已经被 decide 那边记过库了」是句假注释。
//
// 于是：他醒来说了一句话，下次醒来读到的“最近对话”里没有这句。
// 对他来说那就是没说过。
//
// ── 这个补丁做什么 ──
//
// 1. bark.js：他决定要说的话，先落账本（heartbeat/chat），再推送。
// 2. echo-relay.js 的 replyToChat：推到网页的那句也落账本。
// 3. context.js：让他下次读到的「最近对话」带上 source，
//    知道哪句是在 Aru 说的、哪句是在网页说的。
//
// 用法：在 /root/vesper-phosphor 下
//   node scripts/unify-conversation-source-2.mjs
//
// 先跑过 unify-conversation-source.mjs 再跑这个（它依赖 source 列已存在）。
import fs from 'fs';
import { execFileSync } from 'child_process';

const P = [
  // ─────────── src/actions/bark.js ───────────
  {
    file: 'src/actions/bark.js',
    label: 'bark 引入账本与自己的名字',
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
    label: 'bark 说出的话先进账本',
    find: "  const message = stripNamePrefix(detail) || '嗨，我醒了';",
    replace: [
      "  const message = stripNamePrefix(detail) || '嗨，我醒了';",
      '',
      '  // 先说给自己听：这句话进了账本，下次醒来才读得到。',
      '  // 放在推送之前，是因为“他说了”这件事不取决于推送成不成功——',
      '  // 推送失败只是她没收到，不是他没说。',
      '  try {',
      "    addConversationMessage(AI_NAME, message, 'heartbeat/chat');",
      '  } catch (err) {',
      "    console.error('bark(): 这句话没记进 conversation_log', err.message);",
      '  }',
    ].join('\n'),
  },

  // ─────────── src/echo-relay.js ───────────
  {
    file: 'src/echo-relay.js',
    label: 'echo-relay 引入账本',
    find: "import { getRecentConversation } from './state.js';",
    replace: "import { getRecentConversation, addConversationMessage } from './state.js';",
  },
  {
    file: 'src/echo-relay.js',
    label: 'echo-relay 认得自己的名字',
    find: "const USER_NAME = process.env.USER_DISPLAY_NAME || 'user';",
    replace: [
      "const USER_NAME = process.env.USER_DISPLAY_NAME || 'user';",
      "const AI_NAME = process.env.AI_DISPLAY_NAME || 'assistant';",
    ].join('\n'),
  },
  {
    file: 'src/echo-relay.js',
    label: 'replyToChat 推出去的那句也落账本',
    find: [
      '  const t = String(text ?? \'\').trim();',
      "  if (!t) return { ok: false, status: 0, body: 'empty' };",
    ].join('\n'),
    replace: [
      '  const t = String(text ?? \'\').trim();',
      "  if (!t) return { ok: false, status: 0, body: 'empty' };",
      '',
      '  // 以前这里什么都没写，注释还说“已经被 decide 记过了”——没人记。',
      '  // 现在推给她之前先落账本，不然下次醒来读不到自己说过这句。',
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
      '// 注意：这句话是 phosphor 自己想好的（他做决定那一轮的输出），',
      '// 不再经过一次模型，所以不走 askUpstream。它已经被 decide 那边记过库了。',
    ].join('\n'),
    replace: [
      '// 注意：这句话是 phosphor 自己想好的（他做决定那一轮的输出），',
      '// 不再经过一次模型，所以不走 askUpstream。',
      '// 账本由这里自己记（小满 2026-11-29）：以前以为 decide 记过了，其实没有。',
    ].join('\n'),
  },

  // ─────────── src/context.js ───────────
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
    label: '拼成文本时把来源写进去',
    find: "    lines.push(`[${formatWallTime(new Date(e.ts))}] ${e.speaker}: ${e.content}`);",
    replace: [
      '    // 带上来源：他要知道这句话是在 Aru 里说的、还是在网页上说的、',
      '    // 还是他自己醒来时说的（小满 2026-11-29：他得知道每句是哪里的）。',
      '    // 没有 source 的老数据不加括号，不凭空造一个。',
      "    const from = e.source ? `[${e.source}]` : '';",
      '    lines.push(`[${formatWallTime(new Date(e.ts))}] ${e.speaker}${from}: ${e.content}`);',
    ].join('\n'),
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
      console.error(`✗ ${file}：「${step.label}」出现不止一次，不敢乱改`);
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
  fs.writeFileSync(`${file}.bak2`, original);
  fs.writeFileSync(file, text);
  console.log(`✓ ${file} 改好了（原文件备份成 ${file}.bak2）`);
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
  console.error('\n语法没过，把 .bak2 换回去吧：cp src/xxx.js.bak2 src/xxx.js');
  process.exit(1);
}

console.log('\n下一步：');
console.log('  pm2 restart vesper vesper-gateway phosphor --update-env');
console.log('（bark 和 context 在 phosphor；echo-relay 在 vesper）');