// Leto 说话的来源标签改成接着工具分，并认 private。
// 用法：node scripts/leto_source_labels_patch.mjs
//
// 2026-11-30 09:30 小满：「消息其实都在 private，不知道为什么记在 public」。
// 根在于 leto-steps.js 那张 LETO_SOURCE_OF 表：所有工具都写死成 leto/public，
// 只有 leto_dm 例外，而且完全没看 args.private。
//
// 顺便把 leto-comment-guard.js 里那个 logSpoken 调用删掉，
// 让 conversation_log 只有一个写入点（leto-steps.js），不然同一条话记两行。
import fs from 'fs';

const STEPS = '/root/vesper-phosphor/src/leto-steps.js';
const GUARD = '/root/vesper-phosphor/src/leto-comment-guard.js';

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

// ---------- 1) leto-steps.js ----------
let s = fs.readFileSync(STEPS, 'utf8');

if (s.includes("'leto/moment-post'")) {
  console.log('leto-steps.js 已经改过了');
} else {
  const OLD = [
    "const LETO_SOURCE_OF = new Map([",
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
  ].join('\n');

  const NEW = [
    '// 2026-11-30：按工具分标签，不再一律写 leto/public。',
    '// 岛上说话和语音要认 private：带上 private: true 就是只给她看的那条。',
    'const LETO_SOURCE_OF = new Map([',
    "  ['leto_post', 'leto/post'],",
    "  ['leto_reply', 'leto/reply'],",
    "  ['leto_dm', 'leto/dm'],",
    "  ['leto_moment_post', 'leto/moment-post'],",
    "  ['leto_moment_comment', 'leto/moment-comment'],",
    "  ['leto_blind_answer', 'leto/answer'],",
    ']);',
    '',
    'function sourceOfCall(tool, args) {',
    "  const a = args && typeof args === 'object' ? args : {};",
    "  if (tool === 'leto_island_say') return a.private === true ? 'leto/private' : 'leto/public';",
    "  if (tool === 'leto_send_voice') return a.private === true ? 'leto/private' : 'leto/voice';",
    '  if (LETO_SOURCE_OF.has(tool)) return LETO_SOURCE_OF.get(tool);',
    "  return 'leto/other';",
    '}',
  ].join('\n');

  const n = s.split(OLD).length - 1;
  if (n !== 1) {
    console.error(`✗ leto-steps.js 锚点 ${n} 处（指望 1 处），没改`);
    process.exit(1);
  }
  fs.copyFileSync(STEPS, `${STEPS}.bak-src-${stamp()}`);
  s = s.replace(OLD, NEW);
  fs.writeFileSync(STEPS, s);
  console.log('✓ leto-steps.js 标签改好了');
}

// ---------- 2) leto-comment-guard.js：只留一个写入点 ----------
let g = fs.readFileSync(GUARD, 'utf8');
if (!g.includes('logSpoken(')) {
  console.log('leto-comment-guard.js 里本来就没有 logSpoken');
} else {
  const before = g;
  g = g.replace(/\n\s*logSpoken\([^)]*\);/, '');
  if (g === before) {
    console.log('⚠ 没找到 logSpoken 调用（可能只是函数定义，那就没事）');
  } else {
    fs.copyFileSync(GUARD, `${GUARD}.bak-src-${stamp()}`);
    fs.writeFileSync(GUARD, g);
    console.log('✓ leto-comment-guard.js 不再往 conversation_log 写');
  }
}

console.log('下一步：node --check src/leto-steps.js && node --check src/leto-comment-guard.js && pm2 restart phosphor --update-env');
