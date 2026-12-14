import 'dotenv/config';
import express from 'express';
import { Readable, Transform } from 'stream';
import { StringDecoder } from 'string_decoder';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { addConversationMessage, getRecentConversation } from './state.js';

const app = express();
app.use(express.json({ limit: '10mb' }));

const PORT = process.env.GATEWAY_PORT || 3002;
const GATEWAY_API_KEY = process.env.GATEWAY_API_KEY;

const routingTable = {
  'aru-chat': {
    source: 'aru',
    baseURL: process.env.ARU_UPSTREAM_BASE_URL || 'https://api.deepseek.com',
    apiKey: process.env.ARU_UPSTREAM_API_KEY || process.env.DEEPSEEK_API_KEY,
    upstreamModel: process.env.ARU_UPSTREAM_MODEL || 'deepseek-flash',
  },
  'vesper-decide': {
    source: 'decide.js',
    baseURL: process.env.DECIDE_UPSTREAM_BASE_URL || 'https://api.deepseek.com',
    apiKey: process.env.DECIDE_UPSTREAM_API_KEY || process.env.DEEPSEEK_API_KEY,
    upstreamModel: process.env.DECIDE_UPSTREAM_MODEL || 'deepseek-flash',
  },
  // 桌面上那个窗口（ATI）用的线：和 aru-chat 同一条上游，但不在这里记对话。
  // 它自己发来的是程序拼的上下文、回的是动作 JSON，记进 conversation_log 全是机器话；
  // 真正的两句话由它调 POST /v1/conversation 单独交上来（见下面）。
  'ati-chat': {
    source: 'ati',
    baseURL: process.env.ARU_UPSTREAM_BASE_URL || 'https://api.deepseek.com',
    apiKey: process.env.ARU_UPSTREAM_API_KEY || process.env.DEEPSEEK_API_KEY,
    upstreamModel: process.env.ARU_UPSTREAM_MODEL || 'deepseek-flash',
  },
};

function requireGatewayAuth(req, res, next) {
  const auth = req.headers['authorization'];
  const key = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!GATEWAY_API_KEY || key !== GATEWAY_API_KEY) {
    return res.status(401).json({ error: { message: 'invalid api key' } });
  }
  next();
}

// Aru 会把 <environment> 环境块和 <sent_at> 时间戳拼进用户消息里。
// 这些是给对话侧看的上下文，不是小满本人说的话；原样记进 conversation_log 的话，
// decide.js 拿到的"最近对话"会全是环境噪音，真正说了什么反而被挤掉。
function stripInjectedBlocks(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/<environment>[\s\S]*?<\/environment>/g, '')
    .replace(/<sent_at[^>]*>/g, '')
    .trim();
}

// 只记 Aru 那条线路的对话，方向按上游协议来：
// messages 里 role=user 是小满说的，role=assistant 是允朔说的。
// assistant 那条不在这里记——由响应侧统一补，免得同一句话落两遍。
function recordUserMessage(messages) {
  if (!Array.isArray(messages) || !messages.length) return;
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'user') return;
  const cleaned = stripInjectedBlocks(last.content);
  if (!cleaned) return;
  try {
    addConversationMessage('小满', cleaned, 'aru');
  } catch (err) {
    console.error('gateway: addConversationMessage(user) failed:', err.message);
  }
}

// 上游回的是 SSE，允朔说的话散在 delta 里。
// 这个 Transform 一边把数据放行给前端，一边把文本捞出来，流结束时交回去。
function makeAssistantCapture(onComplete) {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let text = '';

  const feedLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    const delta = parsed?.choices?.[0]?.delta?.content;
    if (typeof delta === 'string') text += delta;
  };

  return new Transform({
    transform(chunk, enc, cb) {
      buffer += decoder.write(chunk);
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) feedLine(line);
      cb(null, chunk);
    },
    flush(cb) {
      buffer += decoder.end();
      if (buffer) feedLine(buffer);
      // 万一上游不是流式，整段就是一个 JSON
      if (!text) {
        try {
          const parsed = JSON.parse(buffer || '{}');
          const content = parsed?.choices?.[0]?.message?.content;
          if (typeof content === 'string') text = content;
        } catch {
          // 不是 JSON 就算了，不记
        }
      }
      // 流走完还是没捞到文本：要么上游不是标准 SSE，要么这次只吐了推理内容。
      // 不报错，但留一行日志，免得"回复没进 conversation_log"变成无声的丢。
      if (!text.trim()) {
        console.warn('gateway: assistant capture got empty text — upstream may not be standard SSE');
      }
      onComplete(text);
      cb();
    },
  });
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

// ---- 长期记忆（Ombre Brain）的转发口 ----
//
// 给桌面上那个窗口（ATI）用的。它和手机那边共用一个脑子：记忆只有 Ombre Brain 这一份，
// 不能各记各的，所以它读写的不是自己那个 SQLite，而是这里转发出去的 MCP 调用。
//
// 用网关转发而不是直接把 18001 开到公网：网关本来就对外、本来就要 key，
// Ombre Brain 继续只听 localhost。
//
// POST /v1/memory  {"tool":"breath","arguments":{}}
// 返回 {"ok":true,"tool":"breath","text":"<给模型看的正文>"}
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
    // 远端会话过期（Session not found）时重连一次，和 mcp-manager 里同一个理由。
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
  const args = req.body?.arguments ?? {};
  if (!MEMORY_TOOLS.has(tool)) {
    return res.status(400).json({ error: { message: `不认识的记忆工具 "${tool}"` } });
  }
  try {
    const result = await callMemory(tool, args);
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
// 手机那边（aru-chat）由上面自动记；桌面那个窗口（ati-chat）不自动记，
// 由它把「你说了什么、他打了什么」两个人都按同样的格式交上来：
//
//   POST /v1/conversation {"speaker":"小满","content":"……","source":"desktop"}
//
// 格式和手机那边完全一样（speaker / content / ts），多的只有 source：
// aru = 手机那边的 Aru，desktop = 桌面上那个窗口。分得清，又是同一份。
// 说话人不写死：人设换了称呼也照记。只挡掉空的和长得离谱的。
const MAX_SPEAKER_CHARS = 20;
const MAX_CONVERSATION_CHARS = 4000;

function conversationRow(row) {
  return { ts: row.ts, speaker: row.speaker, content: row.content, source: row.source ?? null };
}

app.get('/v1/conversation', requireGatewayAuth, (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 20));
  const since = Number(req.query.since) || 0;
  const rows = getRecentConversation(limit).filter((row) => row.ts >= since).map(conversationRow);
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

app.post('/v1/chat/completions', requireGatewayAuth, async (req, res) => {
  const start = Date.now();
  const { model } = req.body;
  const route = routingTable[model];

  if (!route) {
    console.error(`gateway: unknown model "${model}", not in routing table`);
    return res.status(400).json({ error: { message: `Unknown model "${model}"` } });
  }

  const recordConversation = route.source === 'aru';
  if (recordConversation) recordUserMessage(req.body.messages);

  const upstreamBody = { ...req.body, model: route.upstreamModel };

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

    if (!recordConversation) {
      source.pipe(res);
      return;
    }

    source
      .pipe(
        makeAssistantCapture((text) => {
          const trimmed = text.trim();
          if (!trimmed) return;
          try {
            addConversationMessage('允朔', trimmed, route.source);
          } catch (err) {
            console.error('gateway: addConversationMessage(assistant) failed:', err.message);
          }
        })
      )
      .pipe(res);
  } catch (err) {
    const ms = Date.now() - start;
    console.error(`gateway: source=${route.source} model=${model} failed after ${ms}ms:`, err.message);
    res.status(502).json({ error: { message: 'upstream request failed', detail: err.message } });
  }
});

app.listen(PORT, () => console.log(`vesper-gateway listening on ${PORT}`));
