// 统一量度：conversation_log 的每一行怎么写成一句话。
//
// 小满 2026-11-29：
//   「所有的前端用一个格式录入 conversation_log」
//   格式：[YYYY-MM-DD HH:mm] speaker[source]具体内容
//
// ── 为什么是单独一列 source，不是把前缀写进 content ──
//
// 一开始想直接把「[2026-11-29 15:36] assistant[aru]」存在 content 里，
// 那就是她要的字面样子。但那样会同时坏掉三件事：
//
//   1. 聊天气泡：chat-windows.js 的 listWindowMessages 把 content 原样交给前端画，
//      于是每一句前面都挂一串时间和来源。
//   2. 跨前端去重：cross-front.js 是拿 content 前 20 字去客户端历史里找的，
//      库里带了前缀，客户端带的是纯内容，永远对不上 → 每轮全量重补。
//   3. 上下文：context.js 的 formatContextText 自己已经拼了「[时间] speaker: 」，
//      会变成两败俱伤的双前缀。
//
// 所以表里存干净的 content，另存一列 source。
// 要「那一行」的时候用 formatConversationLine() 现拼 ——
// 导给 Latent 成人格文件、拿去给人看，字面跟小满要的一模一样。

import { formatDateTime } from './wall-time.js';

// 已知来源。不在这里的也不拦，只是这几种最常用。
export const KNOWN_SOURCES = [
  'aru', // Aru 聊天
  'aru/bridge', // Aru 桥转过来的
  'app', // 自建前端 /app
  'heartbeat/chat', // 唤醒时说的话
  'heartbeat/diary', // 唤醒写的日记
  'leto/private', // Leto 岛上私聊
  'leto/public', // Leto 岛上公聊
];

export const SOURCE_UNKNOWN = 'unknown';

// 把外部传来的 source 洗一下：去空白、限长。空值落到 fallback。
export function normalizeSource(value, fallback = SOURCE_UNKNOWN) {
  const s = String(value ?? '').trim().slice(0, 48);
  return s || fallback;
}

// [YYYY-MM-DD HH:mm] speaker[source]具体内容
//
// 时间走 wall-time.js 的 TIME_ZONE（默认 Asia/Shanghai），
// 服务器本身是 UTC 也不会差八小时。
export function formatConversationLine(row) {
  const when = formatDateTime(Number(row?.ts) || Date.now());
  const who = String(row?.speaker ?? '').trim() || 'unknown';
  const src = normalizeSource(row?.source);
  const body = String(row?.content ?? '');
  return `[${when}] ${who}[${src}]${body}`;
}

// 一整段，一行一条。给导出语料用。
export function formatConversationLines(rows) {
  return (rows ?? []).map(formatConversationLine).join('\n');
}
