// 给 heartbeat 的 wake_up.js 加一段：唤醒时读 conversation_log 最近 40 条。
// 用法：node scripts/hb_log_context_patch.mjs
//
// 为什么：heartbeat 现在只听自己的 enhanced_messages.json，里面他自己发的话被包成
// 「（时间 刚刚给用户发了Bark推送：…）」的事件行，读起来不像「我说的」。
// 2026-11-29 21:38 他问「你那边窗户关了没」，21:46 却说「你说降温我就伸手去推窗」
// ——把自己那句当成她说的了。conversation_log 每行带 speaker 和 source，ts 也是真时间。
import fs from 'fs';

const F = '/root/dylan-heartbeat/wake_up.js';
let s = fs.readFileSync(F, 'utf8');

if (s.includes('loadConversationLogText')) {
  console.log('已经改过了，什么都没做');
  process.exit(0);
}

const CALL = '  const wakePrompt = buildWakePrompt(getChinaTimeString(), diffMinutes, weatherContext);';
const LAST = '  const lastUserTime = getLastUserTime(messages);';
const BUILD = 'function buildWakePrompt(currentTime, diffMinutes, weatherContext = "") {';

for (const [k, a] of [['call', CALL], ['last', LAST], ['build', BUILD]]) {
  const n = s.split(a).length - 1;
  if (n !== 1) {
    console.error(`✗ 锚点 ${k}：找到 ${n} 处（指望 1 处），没改任何东西`);
    process.exit(1);
  }
}

const t = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(F, `${F}.bak-logctx-${t}`);

const helper = `// 2026-11-29：唤醒时读 conversation_log，而不是只听 enhanced_messages.json 那一份。
// 那个文件里他自己发的话被包成「（时间 刚刚给用户发了 Bark 推送：…）」的事件行，
// 读起来不像「我说的」，于是把自己那句问话当成她说的，回了句「关了」。
// conversation_log 每行带 speaker 和 source，ts 也是真时间。
const VESPER_API = (process.env.VESPER_API_BASE || 'http://127.0.0.1:3001').replace(/\\/$/, '');
const LOG_USER = process.env.USER_DISPLAY_NAME || '小满';
const LOG_AI = process.env.AI_DISPLAY_NAME || '允朔';

async function loadConversationLog(limit) {
  const key = String(process.env.REPORT_STATUS_API_KEY ?? '').trim();
  if (!key) {
    console.log('没配 REPORT_STATUS_API_KEY，读不到 conversation_log');
    return [];
  }
  try {
    const res = await fetch(\`\${VESPER_API}/wake/conversation?limit=\${limit}\`, {
      headers: { 'x-api-key': key },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      console.error(\`读 conversation_log 失败：HTTP \${res.status}\`);
      return [];
    }
    const rows = await res.json();
    return Array.isArray(rows) ? rows : [];
  } catch (err) {
    console.error(\`读 conversation_log 失败：\${err.message}\`);
    return [];
  }
}

function logTime(ts) {
  try {
    return new Date(ts).toLocaleString('zh-CN', {
      hour12: false,
      timeZone: 'Asia/Shanghai',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '?';
  }
}

async function loadConversationLogText(limit = 40) {
  const rows = await loadConversationLog(limit);
  if (!rows.length) return '';
  return rows
    .map((r) => {
      const who = String(r.speaker ?? '?');
      const src = r.source ? \`[\${r.source}]\` : '';
      const body = String(r.content ?? '').replace(/\\s+/g, ' ').slice(0, 200);
      return \`[\${logTime(r.ts)}] \${who}\${src}: \${body}\`;
    })
    .join('\\n');
}

async function lastUserTimeFromLog() {
  const rows = await loadConversationLog(60);
  const mine = rows.filter((r) => r && r.ts && String(r.speaker ?? '') === LOG_USER);
  return mine.length ? mine[mine.length - 1].ts : null;
}

// 把最近对话插在「## 输出格式」之前；不管它走哪个模板都吃得住。
function withRecentChat(prompt, recentChat) {
  if (!recentChat) return prompt;
  const block = [
    '',
    '## 最近的对话（来自 conversation_log，说话人写在最前面）',
    recentChat,
    '',
    \`注意：标着「\${LOG_AI}」的是你自己说过的话，不要当成她在问你；标着「\${LOG_USER}」的才是她说的。\`,
    '别把她没说过的话算到她头上。',
    '',
  ].join('\\n');
  const at = prompt.indexOf('## 输出格式');
  return at >= 0 ? prompt.slice(0, at) + block + '\\n' + prompt.slice(at) : prompt + '\\n\\n' + block;
}

`;

s = s.replace(BUILD, helper + BUILD);

s = s.replace(
  CALL,
  `  const recentChat = await loadConversationLogText(40);
  const wakePrompt = withRecentChat(
    buildWakePrompt(getChinaTimeString(), diffMinutes, weatherContext),
    recentChat
  );`
);

s = s.replace(LAST, '  const lastUserTime = (await lastUserTimeFromLog()) || getLastUserTime(messages);');

fs.writeFileSync(F, s);
console.log('改好了。备份在 wake_up.js.bak-logctx-*');
console.log('下一步：node --check wake_up.js && pm2 restart wake-up --update-env');
