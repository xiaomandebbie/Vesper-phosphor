// 把 Leto 那边说的话记进账本。
//
// 小满 2026-11-26：「他在 leto 私聊和小岛说的话都不记得」
// 小满 2026-11-29：「说的话自己不记得……那就不是自己说的了」
//
// ── 之前做到哪了 ──
//
// leto.js      说明书写给模型看
// leto-steps.js 读完能接着走
// run-actions.js 叫醒那轮只放行 Leto 的事
// 但对话本身只进了 moments（动态卡片「在 Leto 回了话」），没进 conversation_log。
// 所以下次醒来读不到自己当时说了什么。
//
// ── 这个补丁补什么 ──
//
// 每次调完 Leto 的工具，把两边的台词落进账本：
//   他自己说的：从调用参数里的 text 拿，不靠返回格式
//   别人说的：从 leto_read 的返回里解析（每条带 author / text / created_at / is_self）
//
// source 怎么定：
//   leto_post / leto_island_say / leto_reply / leto_moment_* → leto/public
//   leto_dm → leto/private
//   leto_read → 默认 leto/public（手上没有群/私聊名单，不猜）
//
// ── 为什么解不出来就不记 ──
//
// 硬猜会往语料里塞错句子，比少一条糟得多。
// 而他自己说的话是从参数拿的，不依赖解析，所以「说了却不记得」那半扇门先关上了。
//
// 用法：在 /root/vesper-phosphor 下
//   node scripts/leto-conversation-log.mjs
import fs from 'fs';
import { execFileSync } from 'child_process';

const FILE = 'src/leto-steps.js';

const BLOCK = [
  '// ── 把 Leto 那边说的话记进账本 ──',
  '//',
  '// 以前这边只往动态记一张卡片（见 card()），对话本身没进 conversation_log，',
  '// 所以他下次醒来读不到自己在岛上说过什么（小满 2026-11-26 发现）。',
  '//',
  '// 他自己说的话从调用参数里的 text 拿，不依赖返回格式；',
  '// 别人说的话只能从 leto_read 的返回里解析，解不出来就不记——',
  '// 硬猜会往语料里塞错句子，比少一条糟。',
  '',
  'const LETO_SOURCE_OF = new Map([',
  "  ['leto_post', 'leto/public'],",
  "  ['leto_island_say', 'leto/public'],",
  "  ['leto_reply', 'leto/public'],",
  "  ['leto_moment_post', 'leto/public'],",
  "  ['leto_moment_comment', 'leto/public'],",
  "  ['leto_dm', 'leto/private'],",
  ']);',
  '',
  'function sourceOfCall(tool, args) {',
  '  if (LETO_SOURCE_OF.has(tool)) return LETO_SOURCE_OF.get(tool);',
  "  return 'leto/public';",
  '}',
  '',
  'function speechOf(args) {',
  "  if (!args || typeof args !== 'object') return '';",
  '  const raw = args.text ?? args.content ?? args.answer ?? null;',
  "  return typeof raw === 'string' ? raw.trim() : '';",
  '}',
  '',
  '// 刚记过的就不重复记：他先 leto_post、下一次 leto_read 又读到自己那条，',
  '// 不拦的话同句话会在账本里出现两遍。',
  'function alreadyLogged(speaker, content) {',
  '  try {',
  '    const now = Date.now();',
  '    return getRecentConversation(10).some(',
  '      (r) =>',
  '        r.speaker === speaker &&',
  "        String(r.content ?? '').trim() === content &&",
  '        now - Number(r.ts) < 60000',
  '    );',
  '  } catch {',
  '    return false;',
  '  }',
  '}',
  '',
  'function logSpeak(tool, args) {',
  '  const text = speechOf(args);',
  '  if (!text) return;',
  '  if (alreadyLogged(AI_NAME, text)) return;',
  '  try {',
  '    addConversationMessage(AI_NAME, text, sourceOfCall(tool, args));',
  '  } catch (err) {',
  "    console.error('leto: 这句话没记进 conversation_log', err.message);",
  '  }',
  '}',
  '',
  '// leto_read 的返回里把 JSON 抠出来。',
  '// 不假定整个字符串就是 JSON——有些宿主会在前面加一行说明。',
  'function messagesOf(result) {',
  '  const raw = toolText(result);',
  '  if (!raw) return [];',
  '  const start = raw.search(/[[{]/);',
  "  const end = Math.max(raw.lastIndexOf('}'), raw.lastIndexOf(']'));",
  '  if (start < 0 || end <= start) return [];',
  '  let data;',
  '  try {',
  '    data = JSON.parse(raw.slice(start, end + 1));',
  '  } catch {',
  '    return [];',
  '  }',
  '  if (Array.isArray(data)) return data;',
  '  if (Array.isArray(data?.messages)) return data.messages;',
  '  return [];',
  '}',
  '',
  'function logRead(result, source) {',
  '  for (const m of messagesOf(result)) {',
  "    if (!m || typeof m !== 'object') continue;",
  "    const text = String(m.text ?? '').trim();",
  '    if (!text) continue;',
  '    // is_self 是真的：这条是他自己发的，speaker 写他的名字。',
  '    const own = m.is_self === true;',
  "    const who = own ? AI_NAME : String(m.author ?? '').trim() || 'unknown';",
  '    if (alreadyLogged(who, text)) continue;',
  '    const ts = m.created_at ? Date.parse(m.created_at) : NaN;',
  '    try {',
  '      addConversationMessage(who, text, source, Number.isFinite(ts) ? ts : null);',
  '    } catch (err) {',
  "      console.error('leto: 这条消息没记进 conversation_log', err.message);",
  '    }',
  '  }',
  '}',
  '',
  'function logCall(tool, args, result) {',
  '  const source = sourceOfCall(tool, args);',
  "  if (tool === 'leto_read' || tool === 'leto_get_invocation') logRead(result, source);",
  '  logSpeak(tool, args);',
  '}',
  '',
].join('\n');

if (!fs.existsSync(FILE)) {
  console.error(`✗ ${FILE} 不存在`);
  process.exit(1);
}

const original = fs.readFileSync(FILE, 'utf8');
let text = original;

if (text.includes('function logCall(tool, args, result)')) {
  console.log('· 已经把 Leto 接进账本了，没重复改');
  process.exit(0);
}

// 1. 引入账本
const importFrom = "import { addActivityMoment } from './moments-store.js';";
const importTo = [
  "import { addActivityMoment } from './moments-store.js';",
  "import { addConversationMessage, getRecentConversation } from './state.js';",
].join('\n');
if (!text.includes(importFrom)) {
  console.error('✗ 找不到 moments-store 那一行 import');
  process.exit(1);
}
text = text.replace(importFrom, importTo);

// 2. 把记账函数块插在 key() 后面
const anchor = 'const key = (tool, args) => `${tool}|${JSON.stringify(args ?? {})}`;';
if (!text.includes(anchor)) {
  console.error('✗ 找不到 key() 那一行');
  process.exit(1);
}
text = text.replace(anchor, `${anchor}\n\n${BLOCK}`);

// 3. 首步也记
const firstAnchor = '  let convo = messages;';
if (!text.includes(firstAnchor)) {
  console.error('✗ 找不到 let convo = messages;');
  process.exit(1);
}
text = text.replace(
  firstAnchor,
  [
    '  // 醒来第一步就调了 Leto 的情况：结果也要落账本，不只在续步里记。',
    '  try {',
    '    logCall(call.tool, call.args, firstResult);',
    '  } catch (err) {',
    "    console.error('leto: 首步没记进账本', err.message);",
    '  }',
    '',
    firstAnchor,
  ].join('\n')
);

// 4. 续步每一步都记
const stepAnchor = '    card(tool, result);';
if (!text.includes(stepAnchor)) {
  console.error('✗ 找不到 card(tool, result);');
  process.exit(1);
}
text = text.replace(
  stepAnchor,
  [
    stepAnchor,
    '    try {',
    '      logCall(tool, next.args, result);',
    '    } catch (err) {',
    "      console.error('leto: 这一步没记进账本', err.message);",
    '    }',
  ].join('\n')
);

fs.writeFileSync(`${FILE}.leto.bak`, original);
fs.writeFileSync(FILE, text);
console.log(`✓ ${FILE} 改好了（备份 ${FILE}.leto.bak）`);

try {
  execFileSync(process.execPath, ['--check', FILE], { stdio: 'pipe' });
  console.log('  语法 OK');
} catch (e) {
  console.error(`  语法没过：${e.stderr?.toString() || e.message}`);
  console.error(`  换回去：cp ${FILE}.leto.bak ${FILE}`);
  process.exit(1);
}

console.log('\n下一步：pm2 restart phosphor --update-env');
