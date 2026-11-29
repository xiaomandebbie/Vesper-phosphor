// Leto 说话的两道闸。挂在 mcp-manager.js 的 callTool 上，两条路都过得去
// （第一步走 actions/mcp-action.js，续步走 leto-steps.js，补问走 leto-rescue.js，只在 callTool 汇合）。
//
// 1) 正文参数名（2026-11-27）：leto_moment_comment 要 text，他写 content；
//    leto_island_say 要 text，他写 message。JSON-RPC 回 -32602 抛错，
//    run-actions 一吞就是 null。这里直接把正文挪进 text。
// 2) 同一条评论不重复回（2026-11-27）：账本记「动态+评论」，7 天内不再回；
//    顶楼评论同一动态 30 分钟内只留一条。
// 3) 同一句话不重复说（2026-11-29）：他 16:30 在岛上私聊把同一句发了两遍。
//    上一版的两道闸（leto-steps 里的 saidBlock 和 tooSimilar）只在同一轮里比，
//    而且他要是把话写在 message/content 里，steps 里取不到 text，两边都空过。
//    所以账本提到这一层：成功发出去的每一句都记下来，按工具+渠道分；
//    45 分钟内再出现字面重合 0.86 以上的一句，直接不发，递回去让他换话题。
//    跨轮、跨写法都管得住。
//
// 只认 Leto 的工具，别的 server 原样放行。

import fs from 'fs';
import path from 'path';

const COMMENT_TOOL = 'leto_moment_comment';

// 账本默认放在项目里的 data/，和 state.db 一个目录。
const LEDGER_PATH =
  process.env.LETO_COMMENT_LEDGER || path.join(process.cwd(), 'data', 'leto-comment-ledger.json');
const SAID_PATH =
  process.env.LETO_SAID_LEDGER || path.join(process.cwd(), 'data', 'leto-said-ledger.json');

// 回复过的那条评论 7 天内不再回；顶楼评论按 30 分钟算。
const REPLY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOPLEVEL_TTL_MS = 30 * 60 * 1000;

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
const SPEAK_TOOLS = new Set([
  'leto_island_say',
  'leto_reply',
  'leto_post',
  'leto_dm',
  'leto_moment_comment',
  'leto_moment_post',
  'leto_blind_answer',
]);

// 正文可能写在哪几个字段里（mcp-manager 的 withLetoText 只认前五个）。
const TEXT_KEYS = ['text', 'message', 'content', 'words', 'utterance', 'say', 'answer'];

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

// 去掉标点和空白再比字符集合的重合度。中文没有词边界，按单字比就够。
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

// 这句话是要说给谁听的。不同渠道各自记账：
// 岛上说一句、回头又在群里说一遍，那是两个地方的人，不算重复。
function speakKey(tool, args) {
  const a = args && typeof args === 'object' ? args : {};
  const conv = String(a.conversation_id ?? '').trim();
  const level = a.private === true ? 'priv' : 'open';
  return `${tool}|${conv || '-'}|${level}`;
}

function speakText(args) {
  const a = args && typeof args === 'object' ? args : {};
  for (const k of TEXT_KEYS) {
    if (typeof a[k] === 'string' && a[k].trim()) return a[k].trim();
  }
  return '';
}

function when(ts) {
  try {
    return new Date(ts).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  } catch {
    return '刚才';
  }
}

// 这句跟最近说过的哪一句太像？像就返回 { ts, text }，不像返回 null。
function recentSimilar(tool, args, text) {
  if (!SAY_SIMILAR || SAY_SIMILAR >= 1) return null;
  if (!SPEAK_TOOLS.has(String(tool ?? '').trim())) return null;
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
  if (!SPEAK_TOOLS.has(String(tool ?? '').trim())) return;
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
  const fixed = { ...(args && typeof args === 'object' && !Array.isArray(args) ? args : {}) };

  // 1) 正文错写在别的字段里：先搬进 text，再往下看。
  if (name === COMMENT_TOOL) {
    if (typeof fixed.text !== 'string' || !fixed.text.trim()) {
      if (typeof fixed.content === 'string' && fixed.content.trim()) {
        console.warn('leto-comment-guard: 正文写在了 content，已改填 text');
        fixed.text = fixed.content;
      }
    }
    delete fixed.content;
  } else if (SPEAK_TOOLS.has(name)) {
    const hit = TEXT_KEYS.find(
      (k) => k !== 'text' && typeof fixed[k] === 'string' && fixed[k].trim()
    );
    if ((typeof fixed.text !== 'string' || !fixed.text.trim()) && hit) {
      console.warn(`leto-comment-guard: ${name} 的正文写在了 ${hit}，已改填 text`);
      fixed.text = fixed[hit];
    }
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
          : `这条动态 ${when(ts)} 你已经评论过一条了，这次没发出去。要接某个人的话，把 reply_to_comment_id 填成他那条评论的编号。`;
        return { args: fixed, blocked: true, reason };
      }
    }
  }

  // 3) 同一句话不重复说。
  const text = speakText(fixed);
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
    }
  }

  const text = speakText(args);
  if (text) rememberSaid(name, args, text);
}
