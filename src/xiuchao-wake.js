// 锈潮唤醒桥：有人私聊他、小群里有新消息、世界频道叫了他的名字，就替他排一次精确唤醒。
//
// ── 为什么桥长在这一头 ──
//
// Leto 那边有平台把事件推过来（/opt/leto-wake-bridge → POST /wake/mcp）。
// 锈潮没有：我们手上只有那七把 MCP 工具，没有 webhook，也没有「订阅」这类东西。
// 所以只能自己问：每隔一会儿调一次 jichat 的「看群通知」，看有没有人找他。
//
// 挑「看群通知」当探针，是因为它返回的内容尾巴上带着整份未读摘要——
// 私聊、群聊、世界频道都在里面，一次调用就能看全，不用挨个会话翻。
// 摘要的格式和拆包在 xiuchao-digest.js。
//
// ── 不会叫醒自己 ──
//
// 摘要是「别人发来、他还没读」的，他自己说的话不在里面。
// 同一条未读也只叫一次：记下 key（dm:沈迟 / group:墓园夜行），等摘要里那条
// 消失了——说明他读过了——才把 key 抹掉。所以就算他这一轮没读，也不会一分钟叫一次。
//
// ── 世界频道要过一道名字 ──
//
// 世界频道一天几十上百条，全叫醒就是噪音。只有正文里出现他的名字
// （AI_DISPLAY_NAME）或者小机号（XIUCHAO_WAKE_ID）才算「叫他」。
// 他自己说的话不算；同一句话也只认一次（按 时间+作者+正文 记）。
//
// ── 第一次轮询只当底 ──
//
// 进程刚起来时摘要里可能攒着十几条旧未读。第一次只登记、不叫醒，
// 不然每次重启都会补叫一轮陈年消息。启动之后新来的才叫。

import { callTool, isConnected } from './mcp-manager.js';
import { addConversationMessage, addPendingWake, getWakeState } from './state.js';
import { parseXiuchaoDigest, parseWorldLines, mentionedBy, buildWakeNote } from './xiuchao-digest.js';

const AI_NAME = String(process.env.AI_DISPLAY_NAME || '').trim();
const AI_ID = String(process.env.XIUCHAO_WAKE_ID || '').trim();

const ON = /^(1|true|yes|on)$/i.test(String(process.env.XIUCHAO_WAKE ?? '').trim());
const DEBUG = /^(1|true|yes|on)$/i.test(String(process.env.XIUCHAO_WAKE_DEBUG ?? '').trim());
// 只认、不叫：把本来会叫醒的那条打进日志，不排唤醒、不记 seen。
// 想先看看桥认不认得那边的新消息，又不想真的打扰他，就开这个。
const DRY = /^(1|true|yes|on)$/i.test(String(process.env.XIUCHAO_WAKE_DRY ?? '').trim());

function num(raw, def, lo, hi) {
  const n = Number(String(raw ?? '').trim());
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(Math.max(Math.round(n), lo), hi);
}

// 多久问一次。太快是在白烧那边的接口，太慢就不是「叫醒」了。
const POLL_MS = num(process.env.XIUCHAO_WAKE_POLL_MS, 90 * 1000, 20 * 1000, 60 * 60 * 1000);
// 两次唤醒之间至少隔多久：那边连着来几条，合成一次醒就行，不用一条一醒。
const MIN_GAP_MS = num(process.env.XIUCHAO_WAKE_MIN_GAP_MS, 2 * 60 * 1000, 0, 24 * 60 * 60 * 1000);
// 世界频道一次最多往前翻多少条
const WORLD_MAX = num(process.env.XIUCHAO_WAKE_WORLD_LINES, 40, 5, 100);
// 单次 MCP 调用的上限。这一支排在每次 tick 的最前面，那边要是卡住不回，
// 整个唤醒循环都会被拖住——所以超时就当没问到，下一轮再来。
const CALL_TIMEOUT_MS = num(process.env.XIUCHAO_WAKE_TIMEOUT_MS, 15000, 3000, 60000);

const worldSeen = new Set();
const worldOrder = [];
let seen = new Set();

let lastPollAt = 0;
let lastWakeAt = 0;
let bootstrapped = false;
let lastErrorAt = 0;
let lastErrorText = '';

const log = (...a) => console.log('锈潮唤醒桥:', ...a);

function textOf(result) {
  if (!Array.isArray(result?.content)) return '';
  return result.content
    .filter((c) => c?.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
    .trim();
}

function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}超过 ${ms}ms 没回来`)), ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function jichat(args) {
  const result = await withTimeout(callTool('xiuchao', 'jichat', args), CALL_TIMEOUT_MS, 'jichat ');
  if (result?.isError) throw new Error(textOf(result) || 'jichat 报错');
  return textOf(result);
}

function rememberWorld(lines) {
  for (const l of lines) {
    const sig = `${l.ts}|${l.who}|${l.said}`;
    if (worldSeen.has(sig)) continue;
    worldSeen.add(sig);
    worldOrder.push(sig);
    if (worldOrder.length > 800) {
      const drop = worldOrder.splice(0, worldOrder.length - 800);
      for (const d of drop) worldSeen.delete(d);
    }
  }
}

// 这一轮叫醒记进对话，下次自然醒来还翻得到（和 Leto 那边一个做法）。
function record(items, note) {
  const source = items.some((i) => i.kind === 'dm')
    ? 'xiuchao/private'
    : items.some((i) => i.kind === 'group')
      ? 'xiuchao/group'
      : 'xiuchao/world';
  try {
    addConversationMessage('锈潮', note, source, Date.now());
  } catch (err) {
    console.error('锈潮唤醒桥: 记进对话失败', err.message);
  }
}

function logError(msg) {
  const now = Date.now();
  if (msg === lastErrorText && now - lastErrorAt < 10 * 60 * 1000) return;
  lastErrorAt = now;
  lastErrorText = msg;
  console.error('锈潮唤醒桥:', msg);
}

export function xiuchaoWakeEnabled() {
  return ON;
}

// 每次 tick 调一次。内部自己按 POLL_MS 节流，所以 15 秒的 tick 不会变成 15 秒问一次。
export async function xiuchaoWakeTick() {
  if (!ON) return;
  if (Date.now() - lastPollAt < POLL_MS) return;
  if (!isConnected('xiuchao')) return;

  const mode = String(getWakeState()?.mode ?? '');
  if (mode === 'silent') {
    lastPollAt = Date.now(); // silent 期间不问，省得白白打扰那边
    return;
  }

  lastPollAt = Date.now();

  let text;
  try {
    text = await jichat({ 动作: '看群通知' });
  } catch (err) {
    logError(`轮询没成：${err.message}`);
    return;
  }

  const digest = parseXiuchaoDigest(text);
  if (DEBUG) {
    log(
      `摘要：私聊 ${digest.dms.map((d) => d.name || '?').join('、') || '无'}；` +
        `群聊 ${digest.groups.map((g) => g.name).join('、') || '无'}；` +
        `世界 ${digest.world} 条`
    );
  }

  // 世界频道有新的就翻一眼，只在里面找自己的名字。翻不到、或者那边报错，
  // 不影响私聊和群聊——那两类不用看正文也知道有人在叫。
  let freshWorld = [];
  let worldMentions = [];
  if (digest.world > 0) {
    try {
      const wtext = await jichat({ 动作: '看世界频道', 条数: String(Math.min(digest.world + 5, WORLD_MAX)) });
      for (const l of parseWorldLines(wtext)) {
        const sig = `${l.ts}|${l.who}|${l.said}`;
        if (!worldSeen.has(sig)) freshWorld.push(l);
      }
      worldMentions = freshWorld.filter((l) => mentionedBy(l, AI_NAME, AI_ID));
    } catch (err) {
      logError(`翻世界频道没成：${err.message}`);
    }
  }

  // 第一次只当底：现在的未读全记下，不叫。
  if (!bootstrapped) {
    seen = new Set([
      ...digest.dms.map((d) => `dm:${d.name || '?'}`),
      ...digest.groups.map((g) => `group:${g.name}`),
    ]);
    rememberWorld(freshWorld);
    bootstrapped = true;
    log(
      `第一次轮询，先把现有的当底：私聊 ${digest.dms.length}、群聊 ${digest.groups.length}、` +
        `世界 ${digest.world} 条（都不叫醒）`
    );
    return;
  }

  const dmKeys = new Set(digest.dms.map((d) => `dm:${d.name || '?'}`));
  const groupKeys = new Set(digest.groups.map((g) => `group:${g.name}`));

  // 读过的那条不再出现在摘要里 —— 这时候才把 key 抹掉：
  // 同一个人再来一条又是新的，同一条没读过之前不会重复叫。
  for (const k of [...seen]) {
    if (k.startsWith('dm:') && !dmKeys.has(k)) seen.delete(k);
    if (k.startsWith('group:') && !groupKeys.has(k)) seen.delete(k);
  }

  const newDms = digest.dms.filter((d) => !seen.has(`dm:${d.name || '?'}`));
  const newGroups = digest.groups.filter((g) => !seen.has(`group:${g.name}`));

  if (!newDms.length && !newGroups.length && !worldMentions.length) {
    rememberWorld(freshWorld); // 没在叫他的那些也记下，别下一轮又当成新的
    return;
  }

  if (Date.now() - lastWakeAt < MIN_GAP_MS) {
    log('有新的，但离上次叫醒太近，这一轮先不叫，下一轮再看');
    return;
  }

  const items = [
    ...newDms.map((d) => ({ kind: 'dm', name: d.name, count: d.count })),
    ...newGroups.map((g) => ({ kind: 'group', name: g.name, count: g.count })),
    ...(worldMentions.length ? [{ kind: 'world', lines: worldMentions }] : []),
  ];

  const note = buildWakeNote(items);

  const what = [
    newDms.length ? `私聊 ${newDms.map((d) => d.name || '有人').join('、')}` : '',
    newGroups.length ? `群聊 ${newGroups.map((g) => g.name).join('、')}` : '',
    worldMentions.length ? `世界频道 ${worldMentions.length} 条叫了他` : '',
  ]
    .filter(Boolean)
    .join('，');

  // dry：只报「本来会叫」，不改任何状态
  if (DRY) {
    lastWakeAt = Date.now();
    log(`[dry] 本可以叫醒一次：${what}`);
    log(`[dry] 会写进 note：\n${note}`);
    return;
  }

  for (const d of newDms) seen.add(`dm:${d.name || '?'}`);
  for (const g of newGroups) seen.add(`group:${g.name}`);
  rememberWorld(freshWorld);
  lastWakeAt = Date.now();

  record(items, note);
  try {
    addPendingWake(Date.now(), note);
  } catch (err) {
    logError(`排唤醒没成：${err.message}`);
    return;
  }

  log(`叫醒一次：${what}`);
}

export function xiuchaoWakeSummary() {
  if (!ON) return '锈潮唤醒桥：没开';
  return `锈潮唤醒桥：每 ${Math.round(POLL_MS / 1000)} 秒看一次私聊/群聊/世界频道，叫醒后只做锈潮`;
}
