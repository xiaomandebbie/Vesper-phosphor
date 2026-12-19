import 'dotenv/config';
import express from 'express';
import { Readable, Transform } from 'stream';
import { StringDecoder } from 'string_decoder';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { addConversationMessage, getRecentConversation, logCaptureWarning } from './state.js';
import { getSharedContext, formatContextText } from './context.js';
import { isDrivesEnabled, reportUserMessage, reportAssistantMessage } from './drives.js';
import { applyProof } from './proof-gateway.js';
import { observeUserMessage, doingBlock } from './doing.js';
import { repairMessages } from './message-repair.js';
import { listPending, markPendingRead } from './chat-queue.js';
import { injectElsewhere } from './cross-front.js';
import { augmentMessages } from './memory-inject.js';
// 攒着的话前面要标一个「MM-DD HH:mm」（见 injectPendingChat）
import { formatDateTime } from './wall-time.js';

const app = express();
app.use(express.json({ limit: '10mb' }));

const PORT = process.env.GATEWAY_PORT || 3002;
const GATEWAY_API_KEY = process.env.GATEWAY_API_KEY;

// 记录对话时用的两个称呼。默认是中性的，
// 想显示成自己的叫法，在 .env 里设 USER_DISPLAY_NAME / AI_DISPLAY_NAME。
const USER_NAME = process.env.USER_DISPLAY_NAME || 'user';
const AI_NAME = process.env.AI_DISPLAY_NAME || 'assistant';

// 这一轮该记成哪个来源。
//
// chat / aru-chat 两条线路三个前端都在用：Aru、自建 /app、Aru 桥。
// 光看请求分不出来，所以让前端自己带 X-Vesper-Source 头说清楚；
// 没带就用 CONVERSATION_SOURCE_DEFAULT，默认 aru。
function conversationSourceOf(req) {
  const header = String(req.headers['x-vesper-source'] ?? '').trim();
  if (header) return header.slice(0, 48);
  return String(process.env.CONVERSATION_SOURCE_DEFAULT ?? 'aru').trim() || 'aru';
}

const decideUpstream = {
  baseURL: process.env.DECIDE_UPSTREAM_BASE_URL || 'https://api.deepseek.com',
  apiKey: process.env.DECIDE_UPSTREAM_API_KEY || process.env.DEEPSEEK_API_KEY,
  upstreamModel: process.env.DECIDE_UPSTREAM_MODEL || 'deepseek-flash',
};

const clientUpstream = {
  source: 'client',
  baseURL:
    process.env.CLIENT_UPSTREAM_BASE_URL || process.env.ARU_UPSTREAM_BASE_URL || 'https://api.deepseek.com',
  apiKey:
    process.env.CLIENT_UPSTREAM_API_KEY || process.env.ARU_UPSTREAM_API_KEY || process.env.DEEPSEEK_API_KEY,
  upstreamModel: process.env.CLIENT_UPSTREAM_MODEL || process.env.ARU_UPSTREAM_MODEL || 'deepseek-flash',
};

// 注意：带连字符的 key 必须加引号，不然整个文件解析失败（SyntaxError: Unexpected token '-'），网关起不来。
const routingTable = {
  // 聊天前端走这条，对话会被记录
  chat: clientUpstream,
  'vesper-decide': { source: 'decide.js', ...decideUpstream },
  // 另一个唤醒项目（heartbeat）自己醒来时用这条（它的 .env 里 MODEL_NAME=heartbeat-wake）。
  // 上游和 vesper-decide 一样，区别是会把请求里的"最近记录"换成跳窗口的共享上下文，
  // 这样两边看到的是同一份，换了聊天窗口也不会丢。
  'heartbeat-wake': { source: 'heartbeat', injectSharedContext: true, ...decideUpstream },
};

// 旧名字兼容：以前这个路由叫 aru-chat。已经配好的客户端不用改。
routingTable['aru-chat'] = clientUpstream;
// Uranus 专用（2026-11-11）：上游同 aru-chat，但不记对话。
// 它会把时间天气拼进 user 消息，走 aru-chat 就被记成小满说了话。
routingTable['uranus'] = { ...clientUpstream, source: 'uranus' };

// DSH 专用：上游和 aru-chat 完全一样，只把记进 log 的来源固定成 dsh。
// 这样 conversation_log 里能分出「这句是在 DSH 说的」，注入到别的端时也带 [dsh]。
// source 仍然是 client，所以照常记录、照常走 cross-front 补差。
// 12-09：记忆注入只给「自己不带记忆」的线路。
// Aru 那边调用模型时自己有和晨暮星同一套记忆逻辑，这边再注入一遍就是双份；
// DSH 不会，所以 dsh 这条线路要注入。
routingTable['dsh'] = { ...clientUpstream, conversationSource: 'dsh', memory: 'inject' };

// 桌面上的那个文字窗口（ATI，Augustine — Text Interface）专用。
// 和 dsh 一样是「自己不带记忆」的线路，所以记忆照样注入；
// 但它每轮发的是程序拼的上下文、回的是动作 JSON，那些不是人话——
// 所以 source 不写 client，自动记录那一步就不做了（见 recordConversation），
// 真正说出口的两句由它自己调 POST /v1/conversation 交上来，带上 source=desktop。
// 记忆不在这里注入：它自己会去 Ombre Brain 拿（/v1/memory），再注入一遍就是两份。
routingTable['ati-chat'] = { ...clientUpstream, source: 'ati', conversationSource: 'desktop' };

function requireGatewayAuth(req, res, next) {
  const auth = req.headers['authorization'];
  const key = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!GATEWAY_API_KEY || key !== GATEWAY_API_KEY) {
    return res.status(401).json({ error: { message: 'invalid api key' } });
  }
  next();
}

// OpenAI 格式里 content 有两种写法：纯字符串，或者带图片时的数组
// [{type:'text', text:'...'}, {type:'image_url', ...}]。数组只取文字部分。
function contentToText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((p) => p && p.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('\n');
  }
  return '';
}

// OpenClaw 会在用户消息后追加一条独立的“运行时上下文” user 消息（日期、系统事件等），
// 它不是对方本人说的话；微信等渠道还会在消息前包一层 [WeChat ... 时间] 信封。
// 记 conversation_log 时要跳过运行时上下文，并退回它前面那条真正的用户消息。
const OPENCLAW_RUNTIME_CONTEXT_BLOCK =
  /(?:^|\n)\s*OpenClaw runtime context:[\s\S]*?End OpenClaw runtime context\.\s*(?=\n|$)/g;
const OPENCLAW_INTERNAL_CONTEXT_BLOCK =
  /<<<BEGIN_OPENCLAW_INTERNAL_CONTEXT>>>[\s\S]*?<<<END_OPENCLAW_INTERNAL_CONTEXT>>>\s*/g;
const OPENCLAW_ENVELOPE_PREFIX =
  /^\[(?:[^\]\n]*?\s)?(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s+[A-Za-z0-9+:-]+\]\s*/;

function stripOpenClawContextBlocks(text) {
  return String(text ?? '')
    .replace(OPENCLAW_RUNTIME_CONTEXT_BLOCK, '\n')
    .replace(OPENCLAW_INTERNAL_CONTEXT_BLOCK, '');
}

function isOpenClawRuntimeContextOnly(content) {
  const raw = contentToText(content);
  if (!/OpenClaw runtime context:|<<<BEGIN_OPENCLAW_INTERNAL_CONTEXT>>>/.test(raw)) return false;
  return !stripOpenClawContextBlocks(raw).replace(OPENCLAW_ENVELOPE_PREFIX, '').trim();
}

// 聊天前端会把 <environment> 环境块和 <sent_at> 时间戳拼进用户消息里。
// 这些是给对话侧看的上下文，不是对方本人说的话；原样记进 conversation_log 的话，
// decide.js 拿到的"最近对话"会全是环境噪音，真正说了什么反而被挤掉。
function stripInjectedBlocks(content) {
  return stripOpenClawContextBlocks(contentToText(content))
    .replace(/<environment>[\s\S]*?<\/environment>/g, '')
    .replace(/<sent_at[^>]*>/g, '')
    .replace(OPENCLAW_ENVELOPE_PREFIX, '')
    .trim();
}

// Drivesoid 给消息分类时会参考前面几句。按它自带 hook 的做法，取最近约 600 字。
// 要在把这一条记进 conversation_log 之前取，不然"前文"里会包含这条自己。
const DRIVES_CONTEXT_CHARS = 600;
function drivesContext() {
  try {
    const rows = getRecentConversation(10);
    const out = [];
    let used = 0;
    for (let i = rows.length - 1; i >= 0 && used <= DRIVES_CONTEXT_CHARS; i--) {
      const content = String(rows[i].content ?? '').slice(0, DRIVES_CONTEXT_CHARS);
      out.unshift({ role: rows[i].speaker === USER_NAME ? 'user' : 'assistant', content });
      used += content.length;
    }
    return out;
  } catch (err) {
    console.error('gateway: 取 Drivesoid 前文失败:', err.message);
    return [];
  }
}

// 只记聊天那条线路的对话，方向按上游协议来：
// messages 里 role=user 是对方说的，role=assistant 是这一侧说的。
// assistant 那条不在这里记——由响应侧统一补，免得同一句话落两遍。
// 工具循环里最后一条是 role=tool，这里会直接跳过，不会把工具结果当成对方说的话。
function recordUserMessage(messages, source) {
  if (!Array.isArray(messages) || !messages.length) return;
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'user') return;
  // OpenClaw 的运行时上下文会作为最后一条 user 消息出现。只在这段连续 user 消息里
  // 往前找真正的用户消息；如果前面已经是 tool/assistant，就保持原来的“不重复记”行为。
  let target = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== 'user') break;
    if (isOpenClawRuntimeContextOnly(m.content)) continue;
    target = m;
    break;
  }
  if (!target) return;
  // 攒着的几句话合递上来时，前面带「【12-09 21:53】」这种时间戳（见 chat-bus 的 joinPending）。
  // 模型要看到时间，但**存进库的应当是原文**——不然刷新后气泡里会顶着一串时间戳。
  // 她发的图现在是数组型 content（文字 + image_url 片段），存库只留文字
  const rawText = Array.isArray(target.content)
    ? target.content.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n')
    : target.content;
  const cleaned = stripInjectedBlocks(rawText)
    .replace(/^【\\d{2}-\\d{2} \\d{2}:\\d{2}】\\s*/gm, '')
    .replace(/【\\d{2}-\\d{2} \\d{2}:\\d{2}】\\s*/g, ' ')
    .trim();
  if (!cleaned) return;
  const context = isDrivesEnabled() ? drivesContext() : [];
  try {
    addConversationMessage(USER_NAME, cleaned, source);
  } catch (err) {
    console.error('gateway: addConversationMessage(user) failed:', err.message);
  }
  // 这句话里有没有在说"我现在去做某件事"或者"那件事完了"。
  // 纯正则，不调模型、不碰网络（见 doing-detect.js）。它自己包了 try，出错不影响这轮。
  observeUserMessage(cleaned);
  reportUserMessage(cleaned, context);
}

// heartbeat 醒来时发的 user 消息里有一段"最近记录："，后面是它从自己时间线文件里拼的聊天。
// 那个文件只有当前窗口的内容，换窗口就丢。这里把标记后面的内容换成跳窗口的共享上下文，
// 和 phosphor 做决定时读的是同一份。找不到标记或共享上下文是空的，就原样转发。
const HISTORY_MARKER = '最近记录：';
const HEARTBEAT_CONTEXT_LIMIT = Number(process.env.HEARTBEAT_CONTEXT_LIMIT) || 30;

function injectSharedContext(messages) {
  if (!Array.isArray(messages)) return messages;
  let entries;
  try {
    entries = getSharedContext(HEARTBEAT_CONTEXT_LIMIT);
  } catch (err) {
    console.error('gateway: 读取共享上下文失败，原样转发:', err.message);
    return messages;
  }
  if (!entries.length) {
    console.warn('gateway: heartbeat-wake 共享上下文是空的，原样转发');
    return messages;
  }
  const text = formatContextText(entries);
  let replaced = false;
  const out = messages.map((m) => {
    if (replaced || m.role !== 'user' || typeof m.content !== 'string') return m;
    const idx = m.content.indexOf(HISTORY_MARKER);
    if (idx === -1) return m;
    replaced = true;
    return {
      ...m,
      content:
        `${m.content.slice(0, idx + HISTORY_MARKER.length)}\n\n` +
        `（以下是所有聊天窗口里最近的记录，以及自动唤醒事件，按时间先后排列）\n\n${text}`,
    };
  });
  if (replaced) {
    console.log(`gateway: heartbeat-wake 已注入共享上下文 ${entries.length} 条`);
  } else {
    console.warn('gateway: heartbeat-wake 没找到"最近记录："，原样转发');
  }
  return out;
}

// 她正在做的事，跟在最后一条 user 消息末尾。
//
// 为什么是末尾而不是 system：末尾后面没有需要复用的前缀，所以哪怕这段每轮都变，
// 也不影响前面所有东西的缓存命中。和小酒馆那段（proof-gateway.js 的 injectState）同一个做法。
// 而且里面存的是 started_at 不是 elapsed，字节本身也只在开工/收工时变。
//
// 没有在做的事时整段不出现，不留占位文字。
function injectDoing(messages) {
  let block;
  try {
    block = doingBlock();
  } catch (err) {
    console.error('gateway: 读不到在做的事，这轮不注入:', err.message);
    return messages;
  }
  if (!block) return messages;

  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== 'user') continue;
    if (typeof m.content === 'string') {
      const out = [...messages];
      out[i] = { ...m, content: `${m.content}\n\n${block}` };
      return out;
    }
    if (Array.isArray(m.content)) {
      const out = [...messages];
      out[i] = { ...m, content: [...m.content, { type: 'text', text: block }] };
      return out;
    }
  }
  return messages;
}

// 她在网页上攒着、没点「让你读」的话。
//
// 小满 10-30：「他醒来要看到我预存的消息」。那「醒来」就是这条
// heartbeat-wake 线路。和 injectDoing 一样跟在末尾：后面没有需要复用的前缀，
// 所以哪怕这段每轮都变，也不影响前面所有东西的缓存命中。
//
// 读到就算读过（和动态里 markUserMomentsSeen 一个道理）：没回也不重复递。
// 这意味着这一轮若上游报错，那几句话不会再出现在下一轮——
// 但数据还在 chat_pending 表里，查得到。
function injectPendingChat(messages) {
  let rows;
  try {
    rows = listPending(20);
  } catch (err) {
    console.error('gateway: 读不到攒着的话，这轮不注入:', err.message);
    return messages;
  }
  if (!rows.length) return messages;

  const lines = rows
    .map((r) => `【${formatDateTime(r.created_at).slice(5, 16)}】${r.text}`)
    .join('\n');
  const block = '<pending_chat>\n' +
    '她在网页的聊天里留了这几句，你还没读过（她没点「让你读」，所以留到你醒来）：\n' +
    lines + '\n</pending_chat>';

  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== 'user') continue;
    const out = [...messages];
    if (typeof m.content === 'string') {
      out[i] = { ...m, content: `${m.content}\n\n${block}` };
    } else if (Array.isArray(m.content)) {
      out[i] = { ...m, content: [...m.content, { type: 'text', text: block }] };
    } else {
      return messages;
    }
    try {
      markPendingRead(rows.map((r) => r.id));
      console.log(`gateway: 递了 ${rows.length} 条攒着的话给唤醒这轮`);
    } catch (err) {
      console.error('gateway: 攒着的话标记已读失败:', err.message);
    }
    return out;
  }
  return messages;
}

// 非流式响应最多缓存这么大，防止异常大的 body 撑爆内存
const MAX_RAW_BYTES = 2 * 1024 * 1024;

// 上游回的是 SSE，回复文本散在 delta 里。
// 这个 Transform 一边把数据放行给前端，一边把文本捡出来，流结束时交回去。
function makeAssistantCapture(onComplete) {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let text = '';
  let raw = ''; // 非流式时的完整 body
  let sawSSE = false;
  let sawToolCalls = false;
  let sawReasoning = false;
  // 思考内容也攒着：正文为空时拿它兜底，见下面的 flush。
  let reasoning = '';
  let finishReason = null;

  const inspectMessage = (m) => {
    if (!m) return;
    if (typeof m.content === 'string') text += m.content;
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) sawToolCalls = true;
    // reasoning_content 以前只用来打一行警告，内容本身丢掉了。
    // DeepSeek 这类的思考是普通文本，不带签名、不需要原样回传给上游，存下来是安全的。
    if (typeof m.reasoning_content === 'string') reasoning += m.reasoning_content;
    if (m.reasoning_content) sawReasoning = true;
  };

  const feedLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    sawSSE = true;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    const choice = parsed?.choices?.[0];
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    inspectMessage(choice?.delta);
  };

  return new Transform({
    transform(chunk, enc, cb) {
      const str = decoder.write(chunk);
      if (!sawSSE && raw.length < MAX_RAW_BYTES) raw += str;
      buffer += str;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) feedLine(line);
      cb(null, chunk);
    },
    flush(cb) {
      const rest = decoder.end();
      if (!sawSSE && raw.length < MAX_RAW_BYTES) raw += rest;
      buffer += rest;
      if (buffer) feedLine(buffer);

      // 不是流式：整段 body 就是一个 JSON（可能跳多行，所以用 raw 而不是最后一行）
      if (!sawSSE) {
        try {
          const message = JSON.parse(raw || '{}')?.choices?.[0]?.message;
          const fr = JSON.parse(raw || '{}')?.choices?.[0]?.finish_reason;
          if (fr) finishReason = fr;
          inspectMessage(message);
        } catch {
          // 不是 JSON 就算了，不记
        }
      }

      // 断片的根就在这里：原来正文为空就 onComplete('')，下游那句 if (!trimmed) return
      // 直接跳过，这一轮说过的话压根没进 conversation_log —— 下次组装上下文时断一截，
      // 表现出来就是"中间像读别人的字"（2026-09-28【10-05 的日志里有这几次）。
      // 现在有思考就拿思考兜底：至少读得到自己上次在想什么，不再凭空消失。
      // 工具调用轮本来就没有正文，是正常情况，不兜底也不出声。
      let out = text;
      if (!text.trim() && !sawToolCalls) {
        if (reasoning.trim()) {
          out = `（这一轮只留下了思考，没说出口）\n${reasoning.trim()}`;
          console.warn('gateway: 正文为空，已用思考内容兜底记录');
        } else if (sawReasoning) {
          console.warn('gateway: 有思考但取不到正文，这轮没记');
          // 兜底都兜不住，这一轮就是空档。落一笔，以后能查"哪几次断的、断在什么原因"。
          warnCapture('reasoning_without_text', finishReason);
        } else {
          console.warn('gateway: assistant capture got empty text — upstream may not be standard SSE');
          warnCapture('empty_capture', finishReason);
        }
      }
      onComplete(out);
      cb();
    },
  });
}

// 记一笔断片。写库失败不能连累这一轮的回复，所以单独包一层。
function warnCapture(reason, finishReason) {
  try {
    logCaptureWarning({ reason, note: finishReason ? `finish_reason=${finishReason}` : null });
  } catch (err) {
    console.error('gateway: 记录断片失败:', err.message);
  }
}

app.get('/v1/models', requireGatewayAuth, (req, res) => {
  res.json({
    object: 'list',
    data: Object.keys(routingTable).map((id) => ({
      id,
      object: 'model',
      owned_by: 'vesper-gateway',
    })),
  });
});

app.post('/v1/chat/completions', requireGatewayAuth, async (req, res) => {
  const start = Date.now();
  const { model } = req.body;
  const route = routingTable[model];

  if (!route) {
    console.error(`gateway: unknown model "${model}", not in routing table`);
    return res.status(400).json({ error: { message: `Unknown model "${model}"` } });
  }

  // Uranus 问「隔几小时开口」的那一句不是聊天，不记（小满 2026-11-11）。
  // 否则模型回的 1 / 0.5 会记成允朔说的话，挡住晨暮星的分享。
  const _isUranusJudge = (() => {
    const ms = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const last = [...ms].reverse().find((m) => m && m.role === 'user');
    const c = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? '');
    return /只回一个数字（小时数）/.test(c);
  })();
  if (_isUranusJudge) console.log('gateway: Uranus 问小时数，这轮不记进 conversation_log');
  const recordConversation = route.source === 'client' && !_isUranusJudge;
  const conversationSource = route.conversationSource ?? conversationSourceOf(req);
  if (recordConversation) recordUserMessage(req.body.messages, conversationSource);

  let messages = route.injectSharedContext
    ? injectSharedContext(req.body.messages)
    : req.body.messages;

  // 把「上游一定会报 400」的形状修掉（见 message-repair.js）。
  // 放在所有注入之前、对所有线路生效：孤立的 tool 消息和聊天还是唤醒无关，
  // 哪条路带着它上去都会被上游拒，而且坏序列一旦进了历史就每轮都带着。
  messages = repairMessages(messages);

  // 记忆（条目 + 世界书 + 目录 + 召回 + 最近日记）：只给 route.memory === 'inject' 的线路。
  // Aru 自己带记忆，从这边再注入就重复了；DSH 不带，所以要注入。
  if (route.memory === 'inject') {
    try {
      messages = await augmentMessages(messages);
    } catch (err) {
      console.error('gateway: 记忆注入失败，这一轮不加（不影响对话）:', err.message);
    }
  }
  if (recordConversation) messages = injectElsewhere(messages, { excludeSource: conversationSource });

  // 小酒馆（见 proof-gateway.js）：只管聊天这条线路。
  // 每轮读一次 Proof 状态追在输入末尾；断片期间把那段从模型可见输入里捡掉。
  // 读不到 Proof 就原样转发，只打一行警告——不能把「读不到状态」假装成「没喝酒」。
  // uranus 线路也要小酒馆和「她正在做的事」（小满 2026-11-11）；问小时数那句不要
  const _injectForUranus = route.source === 'uranus' &&
    !(typeof _isUranusJudge !== 'undefined' && _isUranusJudge);
  if (recordConversation || _injectForUranus) {
    try {
      messages = await applyProof(messages);
    } catch (err) {
      console.error('gateway: 小酒馆这轮没生效，原样转发:', err.message);
    }
    // 她正在做的事跟在最后：这段比小酒馆那段变得还少，放最末尾最安全
    messages = injectDoing(messages);
  }

  const upstreamBody = { ...req.body, messages, model: route.upstreamModel };

  try {
    const upstreamRes = await fetch(`${route.baseURL}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${route.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(upstreamBody),
    });

    const ms = Date.now() - start;
    console.log(
      `gateway: source=${route.source} model=${model}->${route.upstreamModel} target=${route.baseURL} status=${upstreamRes.status} ${ms}ms`
    );

    res.status(upstreamRes.status);
    const contentType = upstreamRes.headers.get('content-type');
    if (contentType) res.setHeader('content-type', contentType);

    if (!upstreamRes.body) {
      res.end();
      return;
    }

    const source = Readable.fromWeb(upstreamRes.body);

    // 上游报错（非 2xx）时原样透传，不当成正常回复记录
    // uranus 线路：他发给她的话要进共享记忆，但 user 那条是 Uranus 拼的，上面没记
    const recordAssistant = recordConversation ||
      (route.source === 'uranus' && !(typeof _isUranusJudge !== 'undefined' && _isUranusJudge));
    if (!recordAssistant || !upstreamRes.ok) {
      source.pipe(res);
      return;
    }

    source
      .pipe(
        makeAssistantCapture((text) => {
          // 12-09：自建前端调工具时，第一跳的「正文」就是 <aru-tool …> 那一坨。
          // 那不是给人看的话，写进库会在聊天记录里变成一条 XML 气泡（她 20:54 撞上了）。
          const cleaned = text.replace(/<aru-tool[\s\S]*?<\/aru-tool\s*>/gi, '').trim();
          if (!cleaned) return;
          try {
            addConversationMessage(AI_NAME, cleaned, conversationSource);
          } catch (err) {
            console.error('gateway: addConversationMessage(assistant) failed:', err.message);
          }
          reportAssistantMessage();
        })
      )
      .pipe(res);
  } catch (err) {
    const ms = Date.now() - start;
    console.error(`gateway: source=${route.source} model=${model} failed after ${ms}ms:`, err.message);
    res.status(502).json({ error: { message: 'upstream request failed', detail: err.message } });
  }
});

// ---- 长期记忆（Ombre Brain）的转发口 ----
//
// 桌面那个窗口（ATI）和手机那边共用同一个脑子：记忆只有 Ombre Brain 这一份。
// 用网关转发而不是把 18001 开到公网：网关本来就对外、本来就要 key，
// Ombre Brain 继续只听 localhost。
//
//   POST /v1/memory {"tool":"breath_search","arguments":{"query":"…"}}
//   -> {"ok":true,"tool":"breath_search","text":"…"}
const MEMORY_TOOLS = new Set(
  (
    process.env.MEMORY_API_TOOLS ||
    'breath,breath_search,breath_advanced,feel,hold,grow,trace,plan,pulse,letter_read,I,You,Them'
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);

let ombreClient = null;
let ombreConnecting = null;

async function ombreConnect() {
  if (!process.env.OMBRE_BRAIN_URL) throw new Error('OMBRE_BRAIN_URL 没有配置');
  const token = String(process.env.OMBRE_MCP_TOKEN ?? '').trim();
  const client = new Client({ name: 'ati-bridge', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(process.env.OMBRE_BRAIN_URL),
      token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : undefined
    )
  );
  return client;
}

async function ombre() {
  if (ombreClient) return ombreClient;
  if (!ombreConnecting) {
    ombreConnecting = ombreConnect()
      .then((client) => {
        ombreClient = client;
        return client;
      })
      .finally(() => {
        ombreConnecting = null;
      });
  }
  return ombreConnecting;
}

async function callMemory(tool, args) {
  let client = await ombre();
  try {
    return await client.callTool({ name: tool, arguments: args ?? {} });
  } catch (err) {
    if (!/session not found|session.{0,20}(expired|invalid)|\b404\b/i.test(String(err?.message ?? ''))) throw err;
    console.warn('gateway: ombre session lost, reconnecting');
    try {
      await client.close();
    } catch {
      // 已经坏了，关不掉不算错
    }
    ombreClient = null;
    client = await ombre();
    return client.callTool({ name: tool, arguments: args ?? {} });
  }
}

app.get('/v1/memory/tools', requireGatewayAuth, (req, res) => {
  res.json({ object: 'list', tools: [...MEMORY_TOOLS] });
});

app.post('/v1/memory', requireGatewayAuth, async (req, res) => {
  const start = Date.now();
  const tool = String(req.body?.tool ?? '').trim();
  if (!MEMORY_TOOLS.has(tool)) {
    return res.status(400).json({ error: { message: `不认识的记忆工具 "${tool}"` } });
  }
  try {
    const result = await callMemory(tool, req.body?.arguments ?? {});
    const text = (result?.content ?? [])
      .map((item) => (item?.type === 'text' ? item.text : ''))
      .filter(Boolean)
      .join('\n');
    console.log(
      `gateway: source=ati memory=${tool} ${Date.now() - start}ms isError=${Boolean(result?.isError)} chars=${text.length}`
    );
    res.json({ ok: !result?.isError, tool, text, isError: Boolean(result?.isError) });
  } catch (err) {
    console.error(`gateway: memory=${tool} failed:`, err.message);
    res.status(502).json({ error: { message: 'memory call failed', detail: err.message } });
  }
});

// ---- 两个窗口共用的一份对话记录 ----
//
// 手机那边（aru-chat / chat）由上面自动记；桌面那个窗口（ati-chat）不自动记，
// 由它把两个人真正说出口的话按同样的格式交上来：
//
//   POST /v1/conversation {"speaker":"小满","content":"…","source":"desktop"}
//
// 格式和手机那边完全一样（speaker / content / ts），多的只有 source：
// aru = 手机那边的 Aru，desktop = 桌面上那个窗口。分得清，又是同一份。
const MAX_SPEAKER_CHARS = 20;
const MAX_CONVERSATION_CHARS = 4000;

app.get('/v1/conversation', requireGatewayAuth, (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 20));
  const since = Number(req.query.since) || 0;
  const rows = getRecentConversation(limit)
    .filter((row) => row.ts >= since)
    .map((row) => ({ ts: row.ts, speaker: row.speaker, content: row.content, source: row.source ?? null }));
  res.json({ object: 'list', messages: rows });
});

app.post('/v1/conversation', requireGatewayAuth, (req, res) => {
  const speaker = String(req.body?.speaker ?? '').trim();
  const content = String(req.body?.content ?? '').trim();
  const source = String(req.body?.source ?? 'desktop').trim() || 'desktop';
  if (!speaker || speaker.length > MAX_SPEAKER_CHARS) {
    return res.status(400).json({ error: { message: 'speaker 不能是空的，也不能超过 20 个字' } });
  }
  if (!content) {
    return res.status(400).json({ error: { message: 'content 不能是空的' } });
  }
  try {
    addConversationMessage(speaker, content.slice(0, MAX_CONVERSATION_CHARS), source);
    console.log(`gateway: conversation speaker=${speaker} source=${source} chars=${content.length}`);
    res.json({ ok: true });
  } catch (err) {
    console.error('gateway: addConversationMessage failed:', err.message);
    res.status(500).json({ error: { message: 'write failed', detail: err.message } });
  }
});

app.listen(PORT, () => console.log(`vesper-gateway listening on ${PORT}`));
