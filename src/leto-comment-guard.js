// Leto 说话的两道闸。挂在 mcp-manager.js 的 callTool 上，三条路都过得去
// （第一步走 actions/mcp-action.js，续步走 leto-steps.js，补问走 leto-rescue.js，只在 callTool 汇合）。
//
// 1) 正文参数名（2026-11-27）：leto_moment_comment 要 text，他写 content；
//    leto_island_say 要 text，他写 content / message。JSON-RPC 回 -32602 抛错，
//    run-actions 一吞就是 null。这里把正文挪进 text，**并把原来那个键删掉**。
//    2026-11-29 16:42 那次就是只搬不删：args 里同时有 content 和 text，Leto 不认。
// 2) 同一条评论不重复回（2026-11-27）。
// 3) 同一句话不重复说（2026-11-29）：账本记发成功的那几句，按工具+渠道分；
//    45 分钟内字面重合 0.86 以上就不发，递回去让他换话题。跨轮、跨字段名都管。
//    leto_send_voice 也算说话——同一句先打字再录音，一样拦。
//
// 只认 Leto 的工具，别的 server 原样放行。

import fs from 'fs';
import path from 'path';

const COMMENT_TOOL = 'leto_moment_comment';

const LEDGER_PATH =
  process.env.LETO_COMMENT_LEDGER || path.join(process.cwd(), 'data', 'leto-comment-ledger.json');
const SAID_PATH =
  process.env.LETO_SAID_LEDGER || path.join(process.cwd(), 'data', 'leto-said-ledger.json');

// 回复过的那条评论 7 天内不再回；顶楼评论原来只算 30 分钟——
// 12-10 小满：「leto 唤醒总是会回复同一条动态」。
// 查账本：7 天里他成功的评论只有一条动态（mmt_01M8BP8…），却评论了 6 次，
// 因为每次唤醒都隔了一小时以上，30 分钟这道闸早就过了。
// 顶楼改成 24 小时（.env 的 LETO_TOPLEVEL_TTL_HOURS 可改），同一条动态一天最多留一条新评论；
// 要接别人某条评论的话走 reply_to_comment_id，那条仍然是 7 天。
const REPLY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOPLEVEL_TTL_MS = (() => {
  const n = Number(String(process.env.LETO_TOPLEVEL_TTL_HOURS ?? '').trim());
  return (Number.isFinite(n) && n > 0 ? n : 24) * 60 * 60 * 1000;
})();

// 同一句话多久之内算重复。.env 的 LETO_REPEAT_TTL_MINUTES 可改，不填 45 分钟。
const SAY_TTL_MS = (() => {
  const n = Number(String(process.env.LETO_REPEAT_TTL_MINUTES ?? '').trim());
  return Number.isFinite(n) && n > 0 ? n * 60 * 1000 : 45 * 60 * 1000;
})();

// 字面重合到多少算同一句。0.75 更严，1 或以上关掉这道。
const SAY_SIMILAR = (() => {
  const n = Number(String(process.env.LETO_REPEAT_SIMILAR ?? '').trim());
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : 0.86;
})();

// 太短的不比：「嗯」「在」这种撞上是正常的。
const SAY_MIN_CHARS = 12;

// 哪几把是「真说出口了」。读消息、看岛、干活不算——重复的是话，不是动作。
// 2026-11-29：补上 leto_send_voice（Leto 现在是 56 把，语音那把以前漏在这里）。
const SPEAK_TOOLS = new Set([
  'leto_island_say',
  'leto_reply',
  'leto_post',
  'leto_dm',
  'leto_moment_comment',
  'leto_moment_post',
  'leto_blind_answer',
  'leto_send_voice',
]);

// 正文可能被写错到这几个键上。搬进 text 之后一定要删——
// Leto 那边多一个不认识的键就不收。
const TEXT_ALIASES = ['message', 'content', 'words', 'utterance', 'say'];

function readJson(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function writeJson(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data), 'utf8');
  } catch (err) {
    console.error('leto-comment-guard: 写账本失败', err.message);
  }
}

// ---------- 评论：同一条不重复回 ----------

function commentKey(args) {
  const moment = String(args?.moment_id ?? '').trim();
  if (!moment) return null;
  const reply = String(args?.reply_to_comment_id ?? '').trim();
  return reply ? `${moment}|${reply}` : `${moment}|*`;
}

// ---------- 说话：同一句不重复说 ----------

function normalize(s) {
  return String(s ?? '')
    .replace(/[\s。，、；：！？—…「」『』（）.,;:!?~\-]+/g, '')
    .toLowerCase();
}

function similarity(a, b) {
  const x = new Set(Array.from(a));
  const y = new Set(Array.from(b));
  if (!x.size || !y.size) return 0;
  let hit = 0;
  for (const c of x) if (y.has(c)) hit++;
  return hit / (x.size + y.size - hit);
}

// 不同渠道各自记账：岛上说一句、回头又在群里说一遍，那是两个地方的人。
function speakKey(tool, args) {
  const a = args && typeof args === 'object' ? args : {};
  const conv = String(a.conversation_id ?? '').trim();
  const level = a.private === true ? 'priv' : 'open';
  return `${tool}|${conv || '-'}|${level}`;
}

// 把正文从别名键搬到 text，并把别名删干净。blind_answer 的正文就叫 answer，不动。
function fixText(tool, args) {
  const a = { ...(args && typeof args === 'object' && !Array.isArray(args) ? args : {}) };
  if (tool === 'leto_blind_answer') return a;

  const hasText = typeof a.text === 'string' && a.text.trim();
  if (!hasText) {
    const hit = TEXT_ALIASES.find((k) => typeof a[k] === 'string' && a[k].trim());
    if (hit) {
      console.warn(`leto-comment-guard: ${tool} 的正文写在了 ${hit}，已改填 text`);
      a.text = a[hit];
    }
  }
  // 无论 text 是不是本来就有，这些多出来的键都要删：Leto 不收不认识的字段。
  for (const k of TEXT_ALIASES) delete a[k];
  return a;
}

function speakText(tool, args) {
  const a = args && typeof args === 'object' ? args : {};
  if (tool === 'leto_blind_answer') {
    return typeof a.answer === 'string' ? a.answer.trim() : '';
  }
  return typeof a.text === 'string' ? a.text.trim() : '';
}

function when(ts) {
  try {
    return new Date(ts).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  } catch {
    return '刚才';
  }
}

function recentSimilar(tool, args, text) {
  if (!SAY_SIMILAR || SAY_SIMILAR >= 1) return null;
  if (!SPEAK_TOOLS.has(tool)) return null;
  const norm = normalize(text);
  if (Array.from(norm).length < SAY_MIN_CHARS) return null;

  const key = speakKey(tool, args);
  const ledger = readJson(SAID_PATH);
  const rows = Array.isArray(ledger[key]) ? ledger[key] : [];
  const since = Date.now() - SAY_TTL_MS;
  for (const row of rows) {
    if (!row || typeof row.ts !== 'number' || row.ts < since) continue;
    if (typeof row.n !== 'string' || !row.n) continue;
    if (similarity(row.n, norm) >= SAY_SIMILAR) return { ts: row.ts, text: row.t ?? '' };
  }
  return null;
}

function rememberSaid(tool, args, text) {
  if (!SPEAK_TOOLS.has(tool)) return;
  const norm = normalize(text);
  if (!norm) return;
  const key = speakKey(tool, args);
  const ledger = readJson(SAID_PATH);
  const rows = Array.isArray(ledger[key]) ? ledger[key] : [];
  const cutoff = Date.now() - Math.max(SAY_TTL_MS, 24 * 60 * 60 * 1000);
  const kept = rows.filter((r) => r && typeof r.ts === 'number' && r.ts >= cutoff);
  kept.push({ ts: Date.now(), n: norm.slice(0, 240), t: text.slice(0, 80) });
  ledger[key] = kept.slice(-20);
  writeJson(SAID_PATH, ledger);
}

// ---------- 对外 ----------

// 返回 { args: 整理后的参数, blocked: 要不要拦, reason: 拦下时给他看的话 }
export function prepareLetoComment(tool, args) {
  const name = String(tool ?? '').trim();
  let fixed = args && typeof args === 'object' && !Array.isArray(args) ? { ...args } : {};

  // 1) 正文参数名。
  if (name === COMMENT_TOOL || SPEAK_TOOLS.has(name)) {
    fixed = fixText(name, fixed);
  }

  // 2) 同一条评论不重复回。
  if (name === COMMENT_TOOL) {
    const isReply = Boolean(String(fixed.reply_to_comment_id ?? '').trim());
    const key = commentKey(fixed);
    if (key) {
      const ts = readJson(LEDGER_PATH)[key];
      const ttl = isReply ? REPLY_TTL_MS : TOPLEVEL_TTL_MS;
      if (typeof ts === 'number' && Date.now() - ts < ttl) {
        const reason = isReply
          ? `这条评论 ${when(ts)} 你已经回过了（${fixed.reply_to_comment_id}），这次没发出去。`
          : `这条动态 ${when(ts)} 你已经评论过一条了，这次没发出去。` +
            '朋友圈里还有别的动态，去看别人发的、或者回别人的评论（reply_to_comment_id 填他那条评论的编号）；' +
            '同一条动态一天留一条就够了。';
        console.log(`leto-comment-guard: 拦下重复评论 ${key}（上次 ${when(ts)}）`);
        return { args: fixed, blocked: true, reason };
      }
    }
  }

  // 3) 同一句话不重复说。
  const text = speakText(name, fixed);
  if (text) {
    const near = recentSimilar(name, fixed, text);
    if (near) {
      const snip = near.text ? `：「${near.text}…」` : '';
      console.log(`leto-comment-guard: 这句和 ${when(near.ts)} 说过的那句几乎一样，没发`);
      return {
        args: fixed,
        blocked: true,
        reason: `这句没发出去——和你 ${when(near.ts)} 在这儿说的那句几乎一模一样${snip}。
同一件事说过就够了，换个话题、换个人、或者去做点什么；没新的要说就给 null。`,
      };
    }
  }

  return { args: fixed, blocked: false };
}

// 发成功了才记账。失败了不记，下次还能重来。
export function recordLetoComment(tool, args, result) {
  if (!result || result.isError) return;
  const name = String(tool ?? '').trim();

  if (name === COMMENT_TOOL) {
    const key = commentKey(args);
    if (key) {
      const ledger = readJson(LEDGER_PATH);
      const now = Date.now();
      const kept = {};
      for (const [k, ts] of Object.entries(ledger)) {
        if (typeof ts === 'number' && now - ts < REPLY_TTL_MS) kept[k] = ts;
      }
      kept[key] = now;
      writeJson(LEDGER_PATH, kept);
      // 记一行：下次说「又回同一条」时，日志里能直接看出是哪条动态
      console.log(`leto-comment-guard: 记下评论 ${key}`);
    }
  }

  const text = speakText(name, args);
  if (text) rememberSaid(name, args, text);
}
