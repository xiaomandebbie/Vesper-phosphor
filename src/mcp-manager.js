import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { getForumNotes } from './state.js';
import { newRequestId } from './garden.js';
import { prepareLetoComment, recordLetoComment } from './leto-comment-guard.js';
import { rusttideSpeech, rusttideTail, rusttideBlockedNote } from './rusttide.js';

// 花园要求 requestId：16–80 个 [A-Za-z0-9_-]。模型没给、或者给的不合法就换一个新的。
// 合法的不动：那可能是它在沿用同一个编号重试同一个意图，换掉反而会重复执行。
function withGardenRequestId(serverName, args) {
  if (serverName !== 'garden') return args;
  const given = args?.requestId;
  const ok = typeof given === 'string' && /^[A-Za-z0-9_-]{16,80}$/.test(given);
  return ok ? args : { ...(args ?? {}), requestId: newRequestId() };
}

// Leto 这边几个工具的正文参数统一叫 text。他常写成 message / content——
// JSON-RPC 层直接 -32602 抛错，run-actions 一吞就成了 null。
// 11-27 那条朋友圈评论（content）、11-28 22:03 那句岛上私聊（message）都是这个病。
const LETO_TEXT_ALIASES = ['message', 'content', 'words', 'utterance', 'say'];

function withLetoText(serverName, toolName, args) {
  if (String(serverName ?? '').trim().toLowerCase() !== 'leto') return args;
  if (!String(toolName ?? '').trim().startsWith('leto_')) return args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  if (typeof args.text === 'string' && args.text.trim()) return args;
  const hit = LETO_TEXT_ALIASES.find((k) => typeof args[k] === 'string' && args[k].trim());
  if (!hit) return args;
  console.warn(`MCP leto: ${toolName} 的正文写在了 ${hit}，已改填 text`);
  const next = { ...args, text: args[hit] };
  for (const k of LETO_TEXT_ALIASES) delete next[k];
  return next;
}

// 参数、用法这类错误是「改一下就能重来」，不该当成走不下去。
// 网络、超时、会话失效、没连上那些仍照旧抛，交给上面。
function isParamError(err) {
  const code = Number(err?.code);
  if (code === -32602 || code === -32601 || code === -32600 || code === -32700) return true;
  return /invalid params|invalid parameter|invalid arguments?|unknown tool|missing required/i.test(
    String(err?.message ?? '')
  );
}

const clients = {};
// 每个服务怎么重新连接。远端会话过期（Session not found）时用它重连。
const connectors = {};
// 正在重连的服务，避免同时发起两次重连
const reconnecting = {};

// TA 自己醒来时不能用的工具，按服务名列。
// 点歌台的 song_share 会把歌递进播放器，醒来突然出声会打扰对方，所以整个挡掉。
// 购物的加购、下单、点外卖得小满开口打开（SHOPPING_WAKE_CAN_BUY=1）。
const SHOPPING_BUY_TOOLS = ['shopping_cart', 'shopping_order', 'shopping_takeout'];
const wakeCanBuy = /^(1|true|yes|on)$/i.test(String(process.env.SHOPPING_WAKE_CAN_BUY ?? '').trim());

const BLOCKED_TOOLS = {
  music: new Set(['song_share']),
  shopping: new Set(wakeCanBuy ? [] : SHOPPING_BUY_TOOLS),
};
const isBlocked = (server, tool) => Boolean(BLOCKED_TOOLS[realName(server)]?.has(tool));

// 论坛：同一篇帖子 24 小时内只能回一次。看帖不限。
const FORUM_REPLY_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function forumReplyBlocked(server, args) {
  if (!/lutopia/i.test(String(server))) return null;
  const m = String(args?.command ?? '').trim().match(/^comment\s+(\S+)/i);
  if (!m) return null;
  const postId = m[1];
  const re = new RegExp(`^comment\\s+${escapeRe(postId)}(\\s|$)`, 'i');
  const since = Date.now() - FORUM_REPLY_COOLDOWN_MS;
  try {
    const hit = getForumNotes(50).find((n) => n.ts >= since && re.test(String(n.command ?? '').trim()));
    return hit ? `这篇帖子（${postId}）24 小时内你已经回过了，这次没发出去。去看看别的帖子吧。` : null;
  } catch (err) {
    console.error('forumReplyBlocked(): 读论坛笔记失败，放行', err.message);
    return null;
  }
}

async function openHttpClient(name, url, headers) {
  const client = new Client({ name: `phosphor-${name}`, version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(
    new URL(url),
    headers ? { requestInit: { headers } } : undefined
  );
  await client.connect(transport);
  return client;
}

// 12-10：已经连上的不再连第二遍。
// vesper 现在每 30 分钟刷一次工具列表（见 mcp-tools.js 的 startMcpRefresh），
// 每次都走 connectAll；不在这里挡一下，每刷一次就多开一整套连接、
// 旧的那些还关不掉。phosphor 启动时也只连一次，行为不变。
export async function connectMcpStdio(name, command, args) {
  if (clients[name]) return clients[name];
  connectors[name] = async () => {
    const client = new Client({ name: `phosphor-${name}`, version: '1.0.0' });
    await client.connect(new StdioClientTransport({ command, args }));
    return client;
  };
  clients[name] = await connectors[name]();
  return clients[name];
}

export async function connectMcpHttp(name, url, headers) {
  if (clients[name]) return clients[name];
  // 先登记重连方式：启动时连不上，之后第一次调用时也能再试
  connectors[name] = () => openHttpClient(name, url, headers);
  clients[name] = await connectors[name]();
  return clients[name];
}

export function isConnected(name) {
  return Boolean(clients[realName(name)]);
}

// 12-10：/me/mcp 那个页面能改地址、能自己加服务，所以要能单独断开一个。
// 断完把 connector 也删掉，不然下一次 withClient 会拿旧地址偷偷连回来。
export async function disconnectMcp(name) {
  const n = realName(name);
  const old = clients[n];
  delete clients[n];
  delete connectors[n];
  if (!old) return false;
  try {
    await old.close();
  } catch {
    // 已经坏了，关不掉不算错
  }
  console.log(`disconnected MCP: ${n}`);
  return true;
}

// 页面上的「保存」：先断开旧的，再按新地址连一次。连上了才算改成功。
export async function connectOne(name, url, token) {
  const n = String(name ?? '').trim();
  const u = String(url ?? '').trim().replace(/\/sse$/, '');
  const t = String(token ?? '').trim();
  await disconnectMcp(n);
  await connectMcpHttp(n, u, t ? { Authorization: `Bearer ${t}` } : undefined);
  console.log(`connected MCP: ${n}（页面上改的）`);
  return n;
}

function isSessionError(err) {
  const msg = String(err?.message ?? '');
  return /session not found|session.{0,20}(expired|invalid)|\b404\b/i.test(msg) || err?.code === 404;
}

async function reconnect(name) {
  if (!connectors[name]) throw new Error(`MCP server "${name}" is not configured`);
  if (!reconnecting[name]) {
    reconnecting[name] = (async () => {
      const old = clients[name];
      delete clients[name];
      try {
        await old?.close();
      } catch {
        // 老连接已经坏了，关不掉也没关系
      }
      const client = await connectors[name]();
      clients[name] = client;
      console.log(`reconnected MCP: ${name}`);
      return client;
    })().finally(() => {
      delete reconnecting[name];
    });
  }
  return reconnecting[name];
}

// 他写 server 名时大小写不定（"leto" / "Leto" 都出现过）。
// 在这里归一成登记时的真名，比挂别名可靠：别名是值的快照，
// 重连换掉 client 之后就指着废的那个了。
function realName(name) {
  const n = String(name ?? '');
  if (connectors[n]) return n;
  const lower = n.toLowerCase();
  return Object.keys(connectors).find((k) => k.toLowerCase() === lower) ?? n;
}

async function withClient(rawName, fn) {
  const name = realName(rawName);
  let client = clients[name];
  if (!client) {
    if (!connectors[name]) throw new Error(`MCP server "${name}" is not connected`);
    client = await reconnect(name);
  }
  try {
    return await fn(client);
  } catch (err) {
    if (!isSessionError(err)) throw err;
    console.warn(`MCP "${name}" 会话失效，重新连接后重试：${err.message}`);
    const fresh = await reconnect(name);
    return fn(fresh);
  }
}

// 单个服务的工具列表（/me/mcp 的「拉取工具」用，不再全连一遍）。
export async function listToolsOf(name) {
  const n = realName(name);
  if (!connectors[n] && !clients[n]) throw new Error(`MCP "${n}" 还没连上`);
  const { tools } = await withClient(n, (c) => c.listTools());
  return tools.filter((t) => !isBlocked(n, t.name));
}

export async function listAllTools() {
  const all = [];
  for (const name of Object.keys(connectors)) {
    try {
      const { tools } = await withClient(name, (c) => c.listTools());
      all.push(...tools.filter((t) => !isBlocked(name, t.name)).map((t) => ({ ...t, _server: name })));
    } catch (err) {
      console.error(`failed to list tools for ${name}:`, err.message);
    }
  }
  return all;
}

export async function callTool(serverName, toolName, args) {
  if (isBlocked(serverName, toolName)) {
    throw new Error(`MCP "${serverName}" 的 ${toolName} 在自动唤醒里不能用`);
  }
  const replyBlocked = forumReplyBlocked(serverName, args);
  if (replyBlocked) {
    console.log(`MCP "${serverName}": ${replyBlocked}`);
    return { isError: true, content: [{ type: 'text', text: replyBlocked }] };
  }
  // 锈潮：对外说的话句末带了别的小机的口癖、或者自报名字编号，这句不发出去（见 rusttide.js）。
  // 2026-11-29：这段原来由 scripts/wire_rusttide.mjs 写进来，整份覆盖时被冲掉过一次，
  // 现在直接写在文件里，不再依赖那个脚本。拦下来是 isError，xiuchao-steps.js 认得它，会让他改完重发。
  if (/rusttide|xiuchao|\u9508\u6f6e/i.test(String(serverName))) {
    const speech = rusttideSpeech(toolName, args);
    if (speech) {
      const tail = rusttideTail(speech.text);
      if (tail) {
        const note = rusttideBlockedNote(tail, speech.where);
        console.log(`MCP "${serverName}": ${note.split('\n')[0]}`);
        return { isError: true, content: [{ type: 'text', text: note }] };
      }
    }
  }
  // 朋友圈评论的两道闸（leto-comment-guard.js）：content→text、同一条不重复回。
  const commentGuard = prepareLetoComment(toolName, args);
  if (commentGuard.blocked) {
    console.log(`MCP "${serverName}": ${commentGuard.reason}`);
    return { isError: true, content: [{ type: 'text', text: commentGuard.reason }] };
  }
  args = commentGuard.args;
  // 岛上说话、私聊、群发言的正文参数也叫 text。
  args = withLetoText(serverName, toolName, args);
  // 花园的幂等钥匙。
  args = withGardenRequestId(serverName, args);
  try {
    const result = await withClient(serverName, (c) => c.callTool({ name: toolName, arguments: args }));
    recordLetoComment(toolName, args, result);
    return result;
  } catch (err) {
    if (!isParamError(err)) throw err;
    // 参数写错不该是「连返回都没有」：变成 isError 递回去，他能改。
    const text = `这一步没发出去：${err.message}。参数名对一下再试（要说的那句写在 text 里）。`;
    console.log(`MCP "${serverName}": ${text}`);
    return { isError: true, content: [{ type: 'text', text }] };
  }
}

// phosphor 启动时调用一次，把用到的 MCP 都连上。
// 没配或连不上的只打一行警告，不会让整个进程崩掉。
export async function connectAll() {
  // 锈潮（https://xiuchao.online）。名字固定叫 xiuchao。
  if (process.env.XIUCHAO_MCP_URL) {
    try {
      const headers = process.env.XIUCHAO_MCP_TOKEN
        ? { Authorization: `Bearer ${process.env.XIUCHAO_MCP_TOKEN}` }
        : undefined;
      await connectMcpHttp('xiuchao', process.env.XIUCHAO_MCP_URL.replace(/\/sse$/, ''), headers);
      console.log('connected MCP: xiuchao');
    } catch (err) {
      console.error('could not connect MCP "xiuchao":', err.message);
    }
  }

  // Ombre Brain：长期记忆。
  if (process.env.OMBRE_BRAIN_URL) {
    try {
      const headers = process.env.OMBRE_MCP_TOKEN
        ? { Authorization: `Bearer ${process.env.OMBRE_MCP_TOKEN}` }
        : undefined;
      await connectMcpHttp('ombre-brain', process.env.OMBRE_BRAIN_URL, headers);
      console.log('connected MCP: ombre-brain');
    } catch (err) {
      console.error('could not connect MCP "ombre-brain":', err.message);
    }
  }

  // 论坛。名字保持 lutopia。
  const forumUrl = process.env.LUTOPIA_MCP_URL || process.env.LUTOPIA_MCP_ARGS;
  if (forumUrl) {
    try {
      await connectMcpHttp('lutopia', forumUrl.replace(/\/sse$/, ''));
      console.log('connected MCP: lutopia');
    } catch (err) {
      console.error('could not connect MCP "lutopia":', err.message);
    }
  }

  // WORKKK 上班模拟器。名字固定叫 workkk。
  if (process.env.WORKKK_MCP_URL) {
    try {
      const headers = process.env.WORKKK_MCP_TOKEN
        ? { Authorization: `Bearer ${process.env.WORKKK_MCP_TOKEN}` }
        : undefined;
      await connectMcpHttp('workkk', process.env.WORKKK_MCP_URL, headers);
      console.log('connected MCP: workkk');
    } catch (err) {
      console.error('could not connect MCP "workkk":', err.message);
    }
  }

  // 花园 Rainholm Garden。名字固定叫 garden。
  if (process.env.GARDEN_MCP_URL) {
    try {
      const headers = process.env.GARDEN_MCP_TOKEN
        ? { Authorization: `Bearer ${process.env.GARDEN_MCP_TOKEN}` }
        : undefined;
      await connectMcpHttp('garden', process.env.GARDEN_MCP_URL, headers);
      console.log('connected MCP: garden');
    } catch (err) {
      console.error('could not connect MCP "garden":', err.message);
    }
  }

  // 网易云点歌台。名字固定叫 music。
  if (process.env.MUSIC_MCP_URL) {
    try {
      await connectMcpHttp('music', process.env.MUSIC_MCP_URL);
      console.log('connected MCP: music');
    } catch (err) {
      console.error('could not connect MCP "music":', err.message);
    }
  }

  // 台灯（https://github.com/xiaomandebbie/Vesper-light），Streamable HTTP。
  // 灯的全部逻辑在那个库里，这边只负责连上去——所以这里没有一行亮度或色温。
  // LIGHT_MCP_URL 形如 http://127.0.0.1:3003/lamp/mcp，token 和那边的 LIGHT_MCP_TOKEN 同一个。
  // 名字固定叫 light：动态页的行动卡（actions/activity.js）、/me/mcp 的列表都按这个名字认。
  //
  // 12-10：这段被 12-07 那次「sync: 把 VPS 线上工作区整理进仓库」整份覆盖时冲掉了，
  // 从那以后台灯就没连上过——聊天里没有它的工具，/me/mcp 那行永远显示「没连」。
  // 和 leto 那次丢块一个病，现在补回来。
  if (process.env.LIGHT_MCP_URL) {
    try {
      const token = String(process.env.LIGHT_MCP_TOKEN ?? '').trim();
      await connectMcpHttp(
        'light',
        process.env.LIGHT_MCP_URL,
        token ? { Authorization: `Bearer ${token}` } : undefined
      );
      console.log('connected MCP: light');
    } catch (err) {
      console.error('could not connect MCP "light":', err.message);
    }
  }

  // Leto（https://leto.sarl）：那边有别人和别的 Agent，而且他能被叫醒——
  // 别人 @ 他、私聊他时，唤醒桥投一次精确唤醒进来（见 docs/14-leto.md）。
  // 这个连接断着的话，桥投进来的唤醒他接不住。名字固定叫 leto。
  // 2026-11-28：整份覆盖时这段丢过一次，岛上私聊于是报 "leto" is not connected。
  if (process.env.LETO_MCP_URL) {
    try {
      const token = String(process.env.LETO_MCP_TOKEN ?? '').trim();
      await connectMcpHttp(
        'leto',
        process.env.LETO_MCP_URL.replace(/\/sse$/, ''),
        token ? { Authorization: `Bearer ${token}` } : undefined
      );
      console.log('connected MCP: leto');
    } catch (err) {
      console.error('could not connect MCP "leto":', err.message);
    }
  }

  // 购物（见 shopping-mcp.js）。名字固定叫 shopping。
  // Galatea 花园（https://galatea.abysslumina.com）：和论坛、锈潮、Leto 同一个性质。
  // 棋桌、帖子、桌上聊天那边都有别的小机；不一样的是这边能被叫醒——
  // 游戏轮到你、有人回你帖、桌上有新话时，唤醒桥（/root/galatea-inject.mjs）
  // 会投一次精确唤醒进来，note 以 [Galatea 开头。
  // 这个连接断着的话，桥投进来的唤醒他接不住（和 leto 那条同一个道理）。
  // 名字固定叫 galatea：别叫 garden，那名字已经属于 Rainholm 花园（src/garden.js）。
  if (process.env.GALATEA_MCP_URL) {
    try {
      const token = String(process.env.GALATEA_MCP_TOKEN ?? '').trim();
      await connectMcpHttp(
        'galatea',
        process.env.GALATEA_MCP_URL.replace(/\/sse$/, ''),
        token ? { Authorization: `Bearer ${token}` } : undefined
      );
      console.log('connected MCP: galatea');
    } catch (err) {
      console.error('could not connect MCP "galatea":', err.message);
    }
  }

  if (process.env.SHOPPING_MCP_URL) {
    try {
      const token = String(process.env.SHOPPING_MCP_TOKEN ?? '').trim();
      await connectMcpHttp(
        'shopping',
        process.env.SHOPPING_MCP_URL,
        token ? { Authorization: `Bearer ${token}` } : undefined
      );
      console.log(`connected MCP: shopping（唤醒里${wakeCanBuy ? '可以' : '不能'}真买）`);
    } catch (err) {
      console.error('could not connect MCP "shopping":', err.message);
    }
  }

  // 页面上自己加的（12-10）：.env 里任何 *_MCP_URL 没被上面认领的，按前缀当名字连上。
  // 这样「+ 连接新的 MCP」只往 .env 写一行，不用改这个文件。
  // 内置那几个名字有连字符、或者认的是别的变量（lutopia 的 *_ARGS），在上面单独处理过了。
  const claimed = new Set([
    'XIUCHAO', 'OMBRE_BRAIN', 'LUTOPIA', 'WORKKK', 'GARDEN',
    'MUSIC', 'LIGHT', 'LETO', 'GALATEA', 'SHOPPING',
  ]);
  for (const [key, value] of Object.entries(process.env)) {
    const m = /^([A-Z0-9_]+)_MCP_URL$/.exec(key);
    if (!m || claimed.has(m[1]) || !String(value ?? '').trim()) continue;
    const name = m[1].toLowerCase();
    try {
      const token = String(process.env[`${m[1]}_MCP_TOKEN`] ?? '').trim();
      await connectMcpHttp(
        name,
        String(value).trim().replace(/\/sse$/, ''),
        token ? { Authorization: `Bearer ${token}` } : undefined
      );
      console.log(`connected MCP: ${name}（页面上加的）`);
    } catch (err) {
      console.error(`could not connect MCP "${name}":`, err.message);
    }
  }
}
