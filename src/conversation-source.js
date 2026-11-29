// 统一量度：conversation_log 的每一行怎么写成一句话。
//
// 小满 2026-11-29 要的效果：
//
//   [11-29 15:46] 小满[aru]: 我今天去医院了
//   [11-29 15:47] 允朔[heartbeat/chat]: 结果怎么样，别硬扛
//   [11-29 16:20] 小满[app]: 刚回来，医生说没事
//   [11-29 16:46] 小满[leto/public]: 一个笑话
//   [11-29 16:47] 豆枝南[leto/public]: “一句话…”
//
// 四个要素：时间（MM-DD HH:mm）、说话人、来源（方括号）、冒号。
// 日期不带年份——语料是连着看的，年份每行重复一遍只是噪声。
//
// ── 为什么是单独一列 source，不是把前缀写进 content ──
//
// 一开始想直接把「[11-29 15:36] 允朔[aru]: 」存在 content 里，那就是她要的字面样子。
// 但那样会同时坏掉三件事：
//
//   1. 聊天气泡：chat-windows.js 的 listWindowMessages 把 content 原样交给前端画，
//      于是每一句前面都挂一串时间和来源。
//   2. 跨前端去重：cross-front.js 是拿 content 前 20 字去客户端历史里找的，
//      库里带了前缀，客户端带的是纯内容，永远对不上 → 每轮全量重补。
//   3. 上下文：context.js 自己已经拼了时间+说话人，会变成双前缀。
//
// 所以表里存干净的 content，另存一列 source。
// 要「那一行」的时候用 formatConversationLine() 现拼。

import { formatDateTime } from './wall-time.js';

// 已知来源。不在这里的也不拦，只是这几种最常用。
export const KNOWN_SOURCES = [
  'aru', // Aru 聊天
  'aru/bridge', // Aru 桥转过来的
  'app', // 自建前端 /app
  'heartbeat/chat', // 醒来时说的话
  'heartbeat/diary', // 醒来写的日记
  'leto/private', // Leto 岛上私聊
  'leto/public', // Leto 岛上公聊
];

export const SOURCE_UNKNOWN = 'unknown';

// 把外部传来的 source 洗一下：去空白、限长。空值落到 fallback。
export function normalizeSource(value, fallback = SOURCE_UNKNOWN) {
  const s = String(value ?? '').trim().slice(0, 48);
  return s || fallback;
}

// [11-29 15:46] 小满[aru]: 内容
//
// formatDateTime 给的是 2026-11-29 15:46，slice(5) 就是要去掉年份。
export function formatConversationLine(row) {
  const when = formatDateTime(Number(row?.ts) || Date.now()).slice(5);
  const who = String(row?.speaker ?? '').trim() || 'unknown';
  const src = normalizeSource(row?.source);
  const body = String(row?.content ?? '');
  return `[${when}] ${who}[${src}]: ${body}`;
}

// 带年份的版本：跨年语料、或者需要绝对时间的地方用。
// [2026-11-29 15:46] 小满[aru]: 内容
export function formatConversationLineFull(row) {
  const when = formatDateTime(Number(row?.ts) || Date.now());
  const who = String(row?.speaker ?? '').trim() || 'unknown';
  const src = normalizeSource(row?.source);
  const body = String(row?.content ?? '');
  return `[${when}] ${who}[${src}]: ${body}`;
}

// 一整段，一行一条。给导出语料用。
export function formatConversationLines(rows, { full = false } = {}) {
  const fn = full ? formatConversationLineFull : formatConversationLine;
  return (rows ?? []).map(fn).join('\n');
}
