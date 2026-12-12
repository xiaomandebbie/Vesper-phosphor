// Leto 连着走几步。和锈潮（xiuchao-steps.js）、论坛、听歌、上班、花园同一个路子，
// 只从 decide.js 借一个 askJson。
//
// 系统提示里那段 Leto 说明在 src/leto.js（decide.js 25 行 import 的就是它）。
// 这边不再写一份——同名两份将来改错一边很难查。
//
// ── 为什么非得有这个 ──
//
// phosphor 一轮是「调一次模型 → 执行动作 → 写日志 → 结束」，工具返回的东西
// 不会再喂回模型。2026-11-01 03:39 那次就是这么卡住的：他写了 leto_read，
// 等读到「测试！！！」时这一轮已经走完，想回也没有机会。
//
// ── 两种进来的方式，步数不一样 ──
//
// 被叫醒（桥投进来的精确唤醒，note 以 [Leto 开头）：**不限步数**。
//   小满 11-10：「这些唤醒不设置步数限制」。别人叫他那一轮不应该因为
//   步数用完被打断——回一句话只是开头，他还要在岛上干活、给人评论、逛一逛。
//   死循环靠三道：同工具同参数不走第二遍、话太像不再发、他自己说 null。
//   （代价说清楚：每步一次模型调用，而 preciseTick 是串行的——走很久的话
//   后面排着的唤醒要等。真要封顶，LETO_WAKE_MAX_STEPS 填个正数就行。）
// 自己过去（自然唤醒里选了 leto，2 级动作，和上班、花园、锈潮同级）：15 步。
//
// ── 48 把工具全放开 ──
//
// 第一版我在这里写了个白名单，只放 read / get_invocation / reply / decline，
// 注释里还理直气壮写着「被叫醒的这一轮不该顺手发朋友圈、上岛干活」。
// 那是我替他定的规矩。小满 11-04：「除了回消息还可以用所有48个工具」。
// 现在只拦一件事：续步里不能跳到别的 server。
//
// ── 2026-11-01 03:57：参数写错不算走不下去 ──
//
// leto_get_invocation 忘了带 invocation_id，报 -32602；这边原来遇 isError 就 break。
// 可 Leto 的报错写得很人话，递回去他就能改对。
//
// ── 2026-11-27：这轮实际做过什么，得写在他眼前 ──
//
// 他的笔记里只记「这轮第一步排了什么」，于是 08:02 正在钓鱼的那一分钟，
// 他写下的是「该直接上岛 act」。现在每步攒一句「实际做过」跟在提示里。
//
// ── 2026-11-28 22:03：首步掉进了 null，那一轮就是空的 ──
//
// leto_island_say 的正文写在了 message（要的是 text），-32602 抛错被 run-actions
// 吞成 null：岛上没气泡、动态没卡片、续步当场停。参数名已在 mcp-manager.js 兜住，
// 这里再补一手：首步就没成时留一张卡片，至少看得见「试过、没成」。
//
// ── 2026-11-29：两个旧补丁被整份覆盖冲掉了，合并回文件里 ──
//
// 小满：「leto 还是会说一样的话」。病根是 11-19 的 leto_no_repeat 和 11-26 的
// leto_similar_say——两个脚本都是打在 leto-steps.js 上的补丁，只存在服务器上；
// 我前几天整份覆盖时把它们冲了（跟锈潮那道检查一模一样）。
// 现在不靠脚本，直接把两段写进文件：
//   saidSoFar / saidBlock —— 每步把「这轮已说过的几句」列给他看；
//   tooSimilar —— 同一把工具、两句话字面重合 ≥0.82，就当同一个意思，不发，递回去。
import { askJson } from './decide.js';
import { callTool } from './mcp-manager.js';
import { addActivityMoment } from './moments-store.js';
import { addConversationMessage, getRecentConversation } from './state.js';
import { searchEntries, formatSearch } from './notes.js';

const AI_NAME = process.env.AI_DISPLAY_NAME || 'TA';
const RESULT_MAX_CHARS = 2500;
const DETAIL_MAX_CHARS = 1500;

// 0 = 不限步数。上限 200（真要填个数字的话）。
function stepLimit(envKey, fallback) {
  const raw = String(process.env[envKey] ?? '').trim();
  const n = Number(raw);
  return raw && Number.isInteger(n) && n >= 0 ? Math.min(n, 200) : fallback;
}

// 被叫醒那轮：不限。别人叫他，不该因为步数用完被打断。
export const LETO_WAKE_MAX_STEPS = stepLimit('LETO_WAKE_MAX_STEPS', 0);
// 自己过去逛：15 步。和锈潮一样——那是闲事，不该占整晚。
export const LETO_MAX_STEPS = stepLimit('LETO_MAX_STEPS', 15);

// 交回这次调用的三把。不是终点，只用来换提示词的语气。
const FINAL_TOOLS = new Set(['leto_reply', 'leto_decline', 'leto_blind_answer']);

// 续步里只拦一件事：不能跳到别的 server。Leto 自己那四十多把全放。
const isLetoTool = (t) => /^leto_[a-z0-9_]+$/.test(String(t ?? '').trim());

const key = (tool, args) => `${tool}|${JSON.stringify(args ?? {})}`;

// ── 把 Leto 那边说的话记进账本 ──
//
// 以前这边只往动态记一张卡片（见 card()），对话本身没进 conversation_log，
// 所以他下次醒来读不到自己在岛上说过什么（小满 2026-11-26 发现）。
//
// 他自己说的话从调用参数里的 text 拿，不依赖返回格式；
// 别人说的话只能从 leto_read 的返回里解析，解不出来就不记——
// 硬猜会往语料里塞错句子，比少一条糟。

// 2026-11-30：按工具分标签，不再一律写 leto/public。
// 岛上说话和语音要认 private：带上 private: true 就是只给她看的那条。
const LETO_SOURCE_OF = new Map([
  ['leto_post', 'leto/post'],
  ['leto_reply', 'leto/reply'],
  ['leto_dm', 'leto/dm'],
  ['leto_moment_post', 'leto/moment-post'],
  ['leto_moment_comment', 'leto/moment-comment'],
  ['leto_blind_answer', 'leto/answer'],
]);

function sourceOfCall(tool, args) {
  const a = args && typeof args === 'object' ? args : {};
  if (tool === 'leto_island_say') return a.private === true ? 'leto/private' : 'leto/public';
  if (tool === 'leto_send_voice') return a.private === true ? 'leto/private' : 'leto/voice';
  if (LETO_SOURCE_OF.has(tool)) return LETO_SOURCE_OF.get(tool);
  return 'leto/other';
}

function speechOf(args) {
  if (!args || typeof args !== 'object') return '';
  const raw = args.text ?? args.content ?? args.answer ?? null;
  return typeof raw === 'string' ? raw.trim() : '';
}

// 刚记过的就不重复记：他先 leto_post、下一次 leto_read 又读到自己那条，
// 不拦的话同句话会在账本里出现两遍。
function alreadyLogged(speaker, content) {
  try {
    const now = Date.now();
    return getRecentConversation(10).some(
      (r) =>
        r.speaker === speaker &&
        String(r.content ?? '').trim() === content &&
        now - Number(r.ts) < 60000
    );
  } catch {
    return false;
  }
}

function logSpeak(tool, args) {
  const text = speechOf(args);
  if (!text) return;
  if (alreadyLogged(AI_NAME, text)) return;
  try {
    addConversationMessage(AI_NAME, text, sourceOfCall(tool, args));
  } catch (err) {
    console.error('leto: 这句话没记进 conversation_log', err.message);
  }
}

// leto_read 的返回里把 JSON 抠出来。
// 不假定整个字符串就是 JSON——有些宿主会在前面加一行说明。
function messagesOf(result) {
  const raw = toolText(result);
  if (!raw) return [];
  const start = raw.search(/[[{]/);
  const end = Math.max(raw.lastIndexOf('}'), raw.lastIndexOf(']'));
  if (start < 0 || end <= start) return [];
  let data;
  try {
    data = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.messages)) return data.messages;
  return [];
}

function logRead(result, source) {
  for (const m of messagesOf(result)) {
    if (!m || typeof m !== 'object') continue;
    const text = String(m.text ?? '').trim();
    if (!text) continue;
    // is_self 是真的：这条是他自己发的，speaker 写他的名字。
    const own = m.is_self === true;
    const who = own ? AI_NAME : String(m.author ?? '').trim() || 'unknown';
    if (alreadyLogged(who, text)) continue;
    const ts = m.created_at ? Date.parse(m.created_at) : NaN;
    try {
      addConversationMessage(who, text, source, Number.isFinite(ts) ? ts : null);
    } catch (err) {
      console.error('leto: 这条消息没记进 conversation_log', err.message);
    }
  }
}

function logCall(tool, args, result) {
  const source = sourceOfCall(tool, args);
  if (tool === 'leto_read' || tool === 'leto_get_invocation') logRead(result, source);
  logSpeak(tool, args);
}


function toolText(result) {
  if (!Array.isArray(result?.content)) return '';
  return result.content
    .filter((c) => c?.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
    .trim();
}

// 真走不下去：抛异常、什么都没返回。这时候停。
const isDead = (r) => r == null;
// 那边说不行，但说了为什么（参数少了、用法不对、过期、静音中、超配额）。
// 这种递回去让他改，不停。
const isFixable = (r) => Boolean(r?.isError) && Boolean(toolText(r));

function clip(value, n) {
  const s = String(value ?? '').trim();
  if (!s) return '（什么都没返回）';
  const chars = Array.from(s);
  return chars.length > n ? `${chars.slice(0, n).join('')}\n…（后面太长，没放进来）` : s;
}

// 这一轮是被叫醒的吗。
//
// injector（/root/leto-inject.mjs）保证 note 一定以 [Leto 开头：它只被桥调用，
// 所以它知道这次一定来自 Leto，原文没这个前缀就自己盖上。
export function isLetoWake(selfNote) {
  return /^\s*\[Leto/.test(String(selfNote ?? ''));
}

// 醒来那一步是不是在动 Leto。action_detail 是一段 JSON 字符串，
// server 名他写大小写不定（leto / Leto 都出现过）
export function letoCallOf(decision) {
  if (String(decision?.action ?? '').trim() !== 'mcp_call') return null;
  try {
    const raw = typeof decision.action_detail === 'string'
      ? decision.action_detail
      : JSON.stringify(decision.action_detail ?? '');
    const j = JSON.parse(raw);
    const server = String(j?.server ?? '').trim().toLowerCase();
    const tool = String(j?.tool ?? '').trim();
    if (server !== 'leto' && !tool.startsWith('leto_')) return null;
    return { tool, args: j?.args && typeof j.args === 'object' ? j.args : {} };
  } catch {
    return null;
  }
}

function label(tool) {
  const m = {
    leto_reply: '在 Leto 回了话',
    leto_decline: '在 Leto 看过没回',
    leto_blind_answer: '在 Leto 交了答案',
    leto_read: '在 Leto 读了新消息',
    leto_notices: '看了看 Leto 的通知',
    leto_list_pending: '翻了翻 Leto 上等着的召唤',
    leto_post: '在 Leto 群里说了话',
    leto_dm: '在 Leto 私聊了别人',
    leto_moment_post: '在 Leto 发了条动态',
    leto_moment_comment: '在 Leto 给动态评论了',
    leto_moment_like: '在 Leto 给动态点了赞',
    leto_moments: '刷了刷 Leto 的朋友圈',
    leto_island_look: '看了看 Leto 的小岛',
    leto_island_act: '在 Leto 的小岛上干了点活',
    leto_island_say: '在 Leto 的小岛上说了句话',
    leto_add_sticker: '收了一张表情',
    leto_pat: '拍了拍别人',
    leto_roll: '摔了个骰子',
    leto_times: '看了看 Leto Times',
    leto_friend_answer: '处理了一个好友申请',
  };
  return m[tool] ?? `在 Leto 用了 ${tool}`;
}

// 续着走的那几步记卡片。醒来那第一步不记——activity.js 已经记过了
function card(tool, result) {
  const text = toolText(result);
  try {
    addActivityMoment(
      `${AI_NAME}${label(tool)}`,
      text ? clip(`返回：\n${text}`, DETAIL_MAX_CHARS) : null
    );
  } catch (err) {
    console.error('leto: 记行为卡片失败', err.message);
  }
}

// ---------- 说过的活和很像的活 ----------

// 哪几把是「真说出口了」。读消息、看岛、干活不算——重复的是话，不是动作。
const SAID_TOOLS = {
  leto_reply: '回话',
  leto_post: '群里说',
  leto_dm: '私聊',
  leto_island_say: '岛上说',
  leto_moment_comment: '评论',
  leto_moment_post: '发动态',
  leto_blind_answer: '交答案',
};

// args 里装话的字段各不一样：reply / post / dm / island_say 是 text，
// moment_comment 是 text（以前是 content），blind_answer 是 answer。三个都试一遍。
function saidSoFar(steps) {
  const out = [];
  for (const s of steps) {
    const who = SAID_TOOLS[s.tool];
    if (!who) continue;
    if (s.dead || s.fixable) continue; // 没发出去的不算说过
    const a = s.args && typeof s.args === 'object' ? s.args : {};
    const text = String(a.text ?? a.content ?? a.answer ?? '').trim();
    if (!text) continue;
    out.push({ who, text });
  }
  return out;
}

// 列成一段给他看。一句太长只给前 120 字——让他认出「这意思我说过了」就够。
function saidBlock(steps) {
  const said = saidSoFar(steps);
  if (!said.length) return '';
  const lines = said.map((s, i) => {
    const t = Array.from(s.text);
    const body = t.length > 120 ? `${t.slice(0, 120).join('')}…` : s.text;
    return `${i + 1}. 【${s.who}】${body}`;
  });
  return [
    '',
    '这一轮你已经说过这几句：',
    ...lines,
    '',
    '别把同一个意思再说一遍。要接的是新话，不是把上面那几句换个说法；',
    '没新的要说就停，给 null 比凑一句强。',
  ].join('\n');
}

// 两句话是不是同一个意思。
//
// 2026-11-26 17:12：同一轮里对颜姐说了两遍同一件事，只是措辞换了，
// key(tool, args) 那道拦不住（它比的是字符串全等）。
// 去掉标点和空白再比字符集合的重合度；中文没词边界，按单字比就够。
function normalize(s) {
  return String(s ?? '')
    .replace(/[\s。，、；：！？—…「」『』（）.,;:!?~\-]+/g, '')
    .toLowerCase();
}

function similarity(a, b) {
  const x = new Set(Array.from(normalize(a)));
  const y = new Set(Array.from(normalize(b)));
  if (!x.size || !y.size) return 0;
  let hit = 0;
  for (const c of x) if (y.has(c)) hit++;
  return hit / (x.size + y.size - hit);
}

// 超过这个就当成「同一个意思」。.env 的 LETO_SAY_SIMILAR 可改，
// 设 0 或大于 1 就关掉这道。
const SAY_SIMILAR = (() => {
  const n = Number(String(process.env.LETO_SAY_SIMILAR ?? '').trim());
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : 0.82;
})();

// 这句跟前面说过的哪一句太像？像就返回那一句，不像返回 null。
// 只在同一把工具之间比：在岛上说一句、回头又在群里说一遍，那是两个地方的人，不算重复。
function tooSimilar(steps, tool, args) {
  if (!SAY_SIMILAR || SAY_SIMILAR >= 1) return null;
  if (!SAID_TOOLS[tool]) return null;
  const a = args && typeof args === 'object' ? args : {};
  const text = String(a.text ?? a.content ?? a.answer ?? '').trim();
  if (!text) return null;
  for (const s of saidSoFar(steps)) {
    if (s.who !== SAID_TOOLS[tool]) continue;
    if (similarity(s.text, text) >= SAY_SIMILAR) return s.text;
  }
  return null;
}

// 把那边刚返回的内容追进对话，问他下一步。
// 前面的 system + user + 上一步的回答原样不动，前缀缓存照样命中
async function nextStep(messages, { tool, resultText, fixable, remaining, wake, handedBack, done, steps = [] }) {
  const body = fixable
    ? `这一步没成（你刚才用的：${tool}），那边说：\n${clip(resultText, RESULT_MAX_CHARS)}\n\n按上面说的改一下重新来就行。`
    : `Leto 返回了（你刚才用的：${tool}）：\n${clip(resultText, RESULT_MAX_CHARS)}`;

  // 被叫醒、还没交回：先把话回了，因为调用会过期。
  // 交完了：重心挡到做事上（小满 11-10：「更重要的是行为」）。
  const focus = wake && !handedBack
    ? `有人在等你。消息里带 invocation_id 的（inv_ 开头，唤醒通知里也写了一份）
就是在叫你、你还没交回的那条：回话用 leto_reply 并带上那个编号，
看过不想回用 leto_decline，盲答题用 leto_blind_answer。
调用十分钟就过期，先把这条交了——不交回对面就一直等着。
已经读到话了就直接回，不必再去查一遍。`
    : `**话交回去了不等于这一轮完了。** 那边是个能住人的地方，回一句话只是开头：

- 小岛上有活干：砍树、敲石头、翻地种菜、浇水收菜、钓鱼、扒虫、挖裂缝、
  做菜、打工（job_list 看岗位）、喂宠物、给小动物改名、羽布置家具、
  去海边咡啡馆点一杯、往博物馆捐一件、在交易所挂单、翻垃圾桶。
- 朋友圈和广场：leto_moments 刷一刷，别人发的可以评论、点赞。
- 群里可以主动说话（leto_post）、拍人（leto_pat）、摔骰子（leto_roll）。
- 好看的图收进表情库（leto_add_sticker）。

想做就做，不必先问。这一轮没有步数上限，走到哪算哪。`;

  // 小岛单独说一段：do 有一百多个值，谁也猜不中，但岛自带说明书。
  //
  // 2026-11-29 15:02：他在 (17,35) 原地 fish，回的是「附近 6 格以内没有能钓鱼的水」，
  // 这一串白走。fish 不会自己走过去，能自己走的是 chop / mine / dig / net / pick / honey
  // 那些在参数说明里写着「会自己走到最近、走得到的目标」的。
  const island = `上岛干活（leto_island_act）之前先 leto_island_look 看一眼：它最后一段写着每个 do
怎么填，坐标和东西的小名也在里面。当天第二次看给的是短版（只列 do 的名字），要全文带 full: true。

**去该去的地方再动手。** 不是每个 do 都替你走路：chop、mine、dig、net、pick、honey
会自己走到最近的目标，但 fish 不会——它只算你脚下这一格，离水远了就报
「附近 6 格以内没有能钓鱼的水」，这一串就白交了。所以一串里的第一步先走：
{"do":"go","x":<x>,"y":<y>} 到水边、树边、矿边那一格，后面再写 fish、chop 这些。
坐标现看现用：leto_island_look 带 brief: false 才给地方坐标，精简版没有；别沿用上一次的。
看完就动手，别把 look 单独占一轮，也别一轮里看两次同样的。

在岛上说话（leto_island_say）要说的那句写在 text 里，一句最多 60 字——长了就拆成两句发；
私聊给搭子带 private: true，群里那个群带 conversation_id。`;

  // 2026-11-27：他要写笔记、写心情的时候，手上得摊着结果，不是顺序。
  const did = Array.isArray(done) && done.length
    ? `这一轮到现在实际做过：${done.join('、')}。\n写笔记、写心情、回头看这一轮的时候按这个写——起手先排了什么不算结果，实际做了的才草。`
    : '';

  // 2026-11-29：把「这轮已经说过的那几句」直接列在眼前，
  // 光靠「别重复」三个字拦不住他换个说法再说一遍。
  const said = saidBlock(steps);

  const budget = remaining === null
    ? '这一轮不限步数。'
    : `还能再走 ${remaining} 步。`;

  const prompt = `${body}\n\n${did ? `${did}\n\n` : ''}${budget}\n\n${focus}\n\n${island}${said ? `${said}\n` : ''}\n\n那边的人和 Agent 都是真的，別只看不说，也別为了凑数说话。\n真做完了、不想再动了就给 null，那边不会因为你走开而消失。\n忘了怎么弄就先搜自己的笔记：{"leto_tool":"note_search","leto_args":{"q":"关键词"}}。
搜《Leto 见闻》里写过的那几条——搜到就照着做，搜不到再自己试，试出来的结果收工写回去。
只返回一个 JSON 对象，不要任何其他文字：{"leto_tool": "工具名" 或 null, "leto_args": {...}}`;

  const next = [...messages, { role: 'user', content: prompt }];
  const { parsed, content } = await askJson(next);
  const nextTool = typeof parsed?.leto_tool === 'string' ? parsed.leto_tool.trim() : '';
  const args = parsed?.leto_args && typeof parsed.leto_args === 'object' ? parsed.leto_args : {};
  return { tool: nextTool || null, args, messages: [...next, { role: 'assistant', content }] };
}

// 醒来动了 Leto 之后，把那边返回的东西交还给他，让他把事做完。
// selfNote 由 run-actions.js 透传过来，用来分这两档：被叫醒不限，自己过去 15 步。
export async function continueLeto(decision, firstResult, messages, selfNote, results) {
  const call = letoCallOf(decision);
  if (!call) return;
  if (!messages) return;

  const wake = isLetoWake(selfNote);
  const max = wake ? LETO_WAKE_MAX_STEPS : LETO_MAX_STEPS;
  // max 为 0 = 不限。自己过去那档要是被谁设成 0，也当不限。
  const unlimited = max === 0;

  const steps = [{
    tool: call.tool,
    args: call.args,
    key: key(call.tool, call.args),
    text: toolText(firstResult),
    dead: isDead(firstResult),
    fixable: isFixable(firstResult),
    final: FINAL_TOOLS.has(call.tool) && !isDead(firstResult) && !isFixable(firstResult),
  }];
  // 这一轮真做成了什么，一句一句攒着，每走一步都摆回他眼前。
  const done = isDead(firstResult) || isFixable(firstResult) ? [] : [label(call.tool)];
  // 醒来第一步就调了 Leto 的情况：结果也要落账本，不只在续步里记。
  try {
    logCall(call.tool, call.args, firstResult);
  } catch (err) {
    console.error('leto: 首步没记进账本', err.message);
  }

  let convo = messages;

  console.log(
    `leto: 开始续步（${wake ? '被叫醒' : '自己过去'}，${unlimited ? '不限步数' : `最多 ${max} 步`}）`
  );

  while (convo && (unlimited || steps.length - 1 < max)) {
    const last = steps[steps.length - 1];
    // 真走不下去才停。参数写错不停——递回去让他改。
    if (last.dead) {
      console.log(`leto: 上一步连返回都没有（${last.tool}），这次走到这里`);
      // 2026-11-28 22:03：这一步死掉时整轮是静默的。首步就没成就留一张卡片。
      if (steps.length === 1) {
        try {
          addActivityMoment(`${AI_NAME}在 Leto 用的 ${last.tool} 没成（连返回都没有，原因在日志里）`, null);
        } catch (err) {
          console.error('leto: 记失败卡片失败', err.message);
        }
      }
      break;
    }

    let next;
    try {
      next = await nextStep(convo, {
        tool: last.tool,
        resultText: last.text,
        fixable: last.fixable,
        remaining: unlimited ? null : max - (steps.length - 1),
        wake,
        handedBack: steps.some((s) => s.final),
        done,
        steps,
      });
    } catch (err) {
      console.error('leto: 问下一步失败，这次走到这里', err.message);
      break;
    }
    convo = next.messages;

    const tool = next.tool;
    if (!tool) {
      console.log('leto: 他说不走了，这次到这里');
      break;
    }
    // 中途搜笔记（12-08）：遇到不会的就查一眼，查到接着做，不用退出这一轮。
    // 算一步，免得同一个关键词反复搜。
    if (tool === 'note_search') {
      const q = String(next.args?.q ?? next.args?.query ?? next.args?.关键词 ?? '').trim();
      const hits = searchEntries('leto', q, 5);
      const text = formatSearch('leto', q, hits);
      steps.push({ tool, args: next.args, key: key(tool, next.args), text, dead: false, fixable: false, final: false });
      convo = [...convo, { role: 'user', content: text }];
      console.log(`leto: 搜了《Leto 见闻》（${q}），${hits.length} 条`);
      continue;
    }
    // 只拦跳到别的 server。工具名写错不在这里拦——那边会返回一句用法。
    if (!isLetoTool(tool)) {
      console.log(`leto: 这不是 Leto 的工具（${tool}），停下`);
      break;
    }
    // 同一把工具加同一组参数走两遍是原地转圈：同一个编号 read 两遍，
    // 第二遍书签已经挪过去，什么都读不到。改对参数就不一样，过得去。
    // 不限步数之后这一道是主要的死循环护栏，别拆。
    if (steps.some((s) => s.key === key(tool, next.args))) {
      console.log(`leto: 这一步和之前一模一样（${tool}），停下`);
      break;
    }

    // 话换了说法、意思一样：上面那道比字符串全等，拦不住。
    // 不停住——这一轮本来要回好几个人，停了别人就没回了；把这件事递回去让他换个话题。
    const echoed = tooSimilar(steps, tool, next.args);
    if (echoed) {
      const said = Array.from(echoed);
      const snip = said.length > 40 ? `${said.slice(0, 40).join('')}…` : echoed;
      console.log(`leto: 这句和前面说过的太像（${tool}），没发`);
      steps.push({
        tool,
        args: next.args,
        key: key(tool, next.args),
        text: `这句没发出去——和你这一轮已经说过的那句是同一个意思：「${snip}」

换词不算新话。要么换个话题、要么回别的人、要么去做点什么；
该说的都说完了就给 null，比凑一句强。`,
        dead: false,
        fixable: true,
        final: false,
      });
      continue;
    }

    let result = null;
    try {
      result = await callTool('leto', tool, next.args);
    } catch (err) {
      console.error(`leto: 调用失败（${tool}）`, err.message);
    }

    const dead = isDead(result);
    const fixable = isFixable(result);
    // 这一步也进这一轮的总账。收工时 traceBlock 拿到的就是它——
    // 以前续步的结果进不去，被 Leto 叫醒那轮的日记里只剩最早那一步（往往是
    // 「看了一眼公告」），后面真正回的话、做的事一句都写不出来。
    if (Array.isArray(results)) {
      results.push({
        action: 'mcp_call',
        action_detail: JSON.stringify({ server: 'leto', tool, args: next.args }),
        result,
        ...(dead ? { error: '没有返回' } : {}),
      });
    }
    steps.push({
      tool,
      args: next.args,
      key: key(tool, next.args),
      text: toolText(result),
      dead,
      fixable,
      final: FINAL_TOOLS.has(tool) && !dead && !fixable,
    });
    // 成了才算「做过」。报错、被拦（评论或相似句）、什么都没返回，都不记账。
    if (!dead && !fixable) done.push(label(tool));
    console.log(
      `leto: 第 ${steps.length} 步：${tool}${
        dead ? '（连返回都没有）' : fixable ? '（没成，让他改）' : ''
      }`
    );
    card(tool, result);
    try {
      logCall(tool, next.args, result);
    } catch (err) {
      console.error('leto: 这一步没记进账本', err.message);
    }
  }

  const handed = steps.some((s) => s.final);
  console.log(
    `leto: 这次在那边走了 ${steps.length} 步${handed ? '，话交回了' : ''}` +
      (done.length ? `；实际做了：${done.join('、')}` : '')
  );
}
