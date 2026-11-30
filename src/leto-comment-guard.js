// Leto 说话的闸。挂在 mcp-manager.js 的 callTool 上，三条路都汇合在这里：
// 第一步走 actions/mcp-action.js，续步走 leto-steps.js，补问走 leto-rescue.js。
//
// 1) 正文参数名：评论/岛上说话/私聊/群发言的正文都叫 text。他常写成 content / message，
//    JSON-RPC 回 -32602 抛错，run-actions 一吞就是 null。这里搬进 text，并把多余键删干净
//    （只搬不删的话 args 里两个键都在，Leto 不认—— 2026-11-29 16:42 那次就是这么没发出去）。
// 2) 同一条评论不重复回。
// 3) 同一句话不重复说：按「同一个标签」分桶，最近 30 条 / 两小时内重合一半就毙掉。
//    小满 11-30：「在 leto public 就看 leto/public 最近…条有没有相似的」。
//    阈值默认 0.5（.env 的 LETO_REPEAT_SIMILAR 可改，1 或以上关掉）。
// 4) 发成功的话写进 conversation_log，source 用上面那四个标签之一。
//    以前只写在内部账本里，log 里一行没有，"他说过什么"就查不到。

import fs from 'fs';
import path from 'path';
import { addConversationMessage } from './state.js';

const COMMENT_TOOL = 'leto_moment_comment';
const AI_NAME = process.env.AI_DISPLAY_NAME || '允朔';

const LEDGER_PATH =
  process.env.LETO_COMMENT_LEDGER || path.join(process.cwd(), 'data', 'leto-comment-ledger.json');
const SAID_PATH =
  process.env.LETO_SAID_LEDGER || path.join(process.cwd(), 'data', 'leto-said-ledger.json');

const REPLY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOPLEVEL_TTL_MS = 30 * 60 * 1000;

// 同一句话多久之内算重复。
const SAY_TTL_MS = (() => {
  const n = Number(String(process.env.LETO_REPEAT_TTL_MINUTES ?? '').trim());
  return Number.isFinite(n) && n > 0 ? n * 60 * 1000 : 120 * 60 * 1000;
})();

// 字面重合到多少算同一句。默认 0.5（小满 11-30 定的），1 或以上关掉。
const SAY_SIMILAR = (() => {
  const n = Number(String(process.env.LETO_REPEAT_SIMILAR ?? '').trim());
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : 0.5;
})();

// 同一个标签下往回看多少条。
const SAY_LOOKBACK = 30;

// 太短的不比：「嗯」「在」这种撞上是正常的。
const SAY_MIN_CHARS = 8;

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

function commentKey(args) {
  const moment = String(args?.moment_id ?? '').trim();
  if (!moment) return null;
  const reply = String(args?.reply_to_comment_id ?? '').trim();
  return reply ? `${moment}|${reply}` : `${moment}|*`;
}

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

// 这句话是哪个标签下说的。日志里就按这个分，去重也按这个分：
// 在岛上说一句、回头又在群里说一遍，那是两个地方的人，不算重复。
function speakSource(tool, args) {
  const a = args && typeof args === 'object' ? args : {};
  if (tool === 'leto_island_say') return a.private === true ? 'leto/private' : 'leto/public';
  if (tool === 'leto_moment_comment' || tool === 'leto_moment_post') return 'leto/moment';
  if (tool === 'leto_blind_answer') return 'leto/game';
  if (tool === 'leto_send_voice') return a.private === true ? 'leto/private' : 'leto/group';
  return 'leto/group';
}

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

  const tag = speakSource(tool, args);
  const rows = Array.isArray(readJson(SAID_PATH)[tag]) ? readJson(SAID_PATH)[tag] : [];
  const since = Date.now() - SAY_TTL_MS;
  const recent = rows.filter((r) => r && typeof r.ts === 'number' && r.ts >= since).slice(-SAY_LOOKBACK);
  for (const row of recent) {
    if (typeof row.n !== 'string' || !row.n) continue;
    if (similarity(row.n, norm) >= SAY_SIMILAR) return { ts: row.ts, text: row.t ?? '' };
  }
  return null;
}

function rememberSaid(tool, args, text) {
  if (!SPEAK_TOOLS.has(tool)) return;
  const norm = normalize(text);
  if (!norm) return;
  const tag = speakSource(tool, args);
  const ledger = readJson(SAID_PATH);
  const rows = Array.isArray(ledger[tag]) ? ledger[tag] : [];
  const cutoff = Date.now() - Math.max(SAY_TTL_MS, 24 * 60 * 60 * 1000);
  const kept = rows.filter((r) => r && typeof r.ts === 'number' && r.ts >= cutoff);
  kept.push({ ts: Date.now(), n: norm.slice(0, 240), t: text.slice(0, 80) });
  ledger[tag] = kept.slice(-SAY_LOOKBACK * 2);
  writeJson(SAID_PATH, ledger);
}

// 发成功的这句写进 conversation_log，标签用 speakSource。
// 失败被 swallowed 也不报：写日志不该拖住他说话。
function logSpoken(tool, args, text) {
  if (!text) return;
  try {
    addConversationMessage(AI_NAME, text, speakSource(tool, args));
  } catch (err) {
    console.error('leto-comment-guard: 写 conversation_log 失败', err.message);
  }
}

// 返回 { args, blocked, reason }
export function prepareLetoComment(tool, args) {
  const name = String(tool ?? '').trim();
  let fixed = args && typeof args === 'object' && !Array.isArray(args) ? { ...args } : {};

  if (name === COMMENT_TOOL || SPEAK_TOOLS.has(name)) {
    fixed = fixText(name, fixed);
  }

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

  const text = speakText(name, fixed);
  if (text) {
    const near = recentSimilar(name, fixed, text);
    if (near) {
      const snip = near.text ? `：「${near.text}…」` : '';
      console.log(`leto-comment-guard: 「${speakSource(name, fixed)}」里这句和 ${when(near.ts)} 说过的太像，没发`);
      return {
        args: fixed,
        blocked: true,
        reason: `这句没发出去——和你 ${when(near.ts)} 在同一个地方说的那句太像了${snip}。
同一件事说过就够了。换个话题、换个人、或者去做点什么；没新的要说就给 null。`,
      };
    }
  }

  return { args: fixed, blocked: false };
}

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

  const text = speakText(name, args);
  if (text) {
    rememberSaid(name, args, text);
    logSpoken(name, args, text);
  }
}
