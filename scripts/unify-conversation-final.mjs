// 收尾：把最后四段补齐。
//
// 前面的合并脚本报了 4 处「找不到」，但同一次跑里大部分写的是「已是新的，跳过」——
// 说明补丁一、二已经真的改上了，只剩补丁三那几段还没到位。
// 当时用的是“原文精确匹配”，而这几处已经停在中途形态（三参数、没 ts、没 slice）。
//
// 所以这里换成宽容匹配：
//   不管你是两参数还是三参数，都把 addConversationMessage 整段换成最终形态；
//   不管有没有 source 那截，都把上下文那行时间换成去年份的。
//
// 已经是最终形态的就跳过，不重复改。
//
// 用法：在 /root/vesper-phosphor 下
//   node scripts/unify-conversation-final.mjs
import fs from 'fs';
import { execFileSync } from 'child_process';

const steps = [
  {
    file: 'src/state.js',
    label: 'addConversationMessage 换成最终形态',
    done: (t) => /addConversationMessage\(speaker, content, source = null, ts = null\)/.test(t),
    apply: (t) =>
      t.replace(
        /export function addConversationMessage\(speaker, content[^)]*\) \{[\s\S]*?\n\}/,
        [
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
        ].join('\n')
      ),
  },
  {
    file: 'src/vesper.js',
    label: '录入接口收 ts（声明）',
    done: (t) => /const \{ speaker, content, messages, ts \}/.test(t),
    apply: (t) =>
      t.replace(
        '  const { speaker, content, messages } = req.body;',
        '  const { speaker, content, messages, ts } = req.body;'
      ),
  },
  {
    file: 'src/vesper.js',
    label: '批量每条可带自己的 ts',
    done: (t) => /m\.ts \?\? ts \?\? null/.test(t),
    apply: (t) =>
      t.replace(
        'for (const m of messages) addConversationMessage(m.speaker, m.content, m.source ?? source);',
        'for (const m of messages) addConversationMessage(m.speaker, m.content, m.source ?? source, m.ts ?? ts ?? null);'
      ),
  },
  {
    file: 'src/vesper.js',
    label: '单条收 ts',
    done: (t) => /addConversationMessage\(speaker, content, source, ts \?\? null\)/.test(t),
    apply: (t) =>
      t.replace(
        '  addConversationMessage(speaker, content, source);',
        '  addConversationMessage(speaker, content, source, ts ?? null);'
      ),
  },
  {
    file: 'src/context.js',
    label: '上下文里的时间去年份',
    done: (t) => /formatWallTime\(new Date\(e\.ts\)\)\.slice\(5\)/.test(t),
    apply: (t) =>
      t.replace(
        'lines.push(`[${formatWallTime(new Date(e.ts))}] ${e.speaker}${from}: ${e.content}`);',
        'lines.push(`[${formatWallTime(new Date(e.ts)).slice(5)}] ${e.speaker}${from}: ${e.content}`);'
      ),
  },
];

let failed = false;
const planned = new Map();

for (const step of steps) {
  if (!fs.existsSync(step.file)) {
    console.error(`✗ ${step.file} 不存在`);
    failed = true;
    continue;
  }
  const original = planned.get(step.file)?.original ?? fs.readFileSync(step.file, 'utf8');
  const text = planned.get(step.file)?.text ?? original;

  if (step.done(text)) {
    console.log(`· ${step.file}：${step.label} —— 已经是最终形态，跳过`);
    planned.set(step.file, { original, text });
    continue;
  }

  const next = step.apply(text);
  if (next === text) {
    console.error(`✗ ${step.file}：${step.label} —— 没匹配上`);
    failed = true;
    continue;
  }
  console.log(`✓ ${step.file}：${step.label}`);
  planned.set(step.file, { original, text: next });
}

if (failed) {
  console.error('\n没改任何文件。');
  process.exit(1);
}

for (const [file, { original, text }] of planned) {
  if (original === text) continue;
  fs.writeFileSync(`${file}.final.bak`, original);
  fs.writeFileSync(file, text);
  console.log(`  ${file} 已写入（备份 ${file}.final.bak）`);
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

console.log('\n下一步：');
console.log('  pm2 restart vesper vesper-gateway phosphor --update-env');
console.log('  curl -s -H "x-api-key: $REPORT_STATUS_API_KEY" http://127.0.0.1:3001/wake/conversation/export | tail -3');