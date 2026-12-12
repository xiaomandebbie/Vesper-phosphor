// 把 MCP 的工具接进 /chat（12-09 小满：连接 MCP）。
//
// ── 12-10 修了什么 ──
//
// 12-09 这层写完就部署了，但 vesper.js 只 import 了 refreshMcpTools、
// 一次都没调用过——缓存永远是空的：日志里没有「connected MCP」，
// 提示词里也没有 MCP 那一段，所以 /chat 里一个 MCP 工具都没有。
//
// 12-10 实测（phosphor 连着全部服务的时候，另起一个进程单独连）：
// connectAll 4.9 秒拿到 7 个服务 129 个工具。**不是单连接的问题**，
// 所以不按方案 A 做 bridge，vesper 自己连就好，phosphor 一点不用动。
//
// ── 做法 ──
//
//   · vesper 启动时 startMcpRefresh()：连一次、缓存工具名
//     （toolPrompt 是同步的，不能等网络），之后每 30 分钟刷一次
//   · 工具名写成 mcp__服务器__工具，一眼能看出是哪个服务器
//   · 她在 + 菜单里关掉的服务器：拼提示词时整段不出现，
//     硬要调也在 runMcpTool 这里拒掉（不靠提示词自觉）
import { connectAll, listAllTools, callTool } from './mcp-manager.js';
import { isMcpOff } from './echo-relay.js';

const REFRESH_MS = 30 * 60 * 1000;
const RETRY_MS = 2 * 60 * 1000;
const CONNECT_TIMEOUT_MS = 45 * 1000;
const LIST_TIMEOUT_MS = 30 * 1000;
const CALL_TIMEOUT_MS = 20 * 1000;

// 单个服务工具数超过这个数，提示词里就只列名字（描述也一样占位置）。
const DESC_MAX_TOOLS = 8;
// 但这几个服务不一样：描述里写着「参数怎么填」「什么时候别动」，光看名字不知道。
// 台灯尤其——关灯前的分寸全在描述里，所以它 16 个工具也把描述带上。
const DESC_SERVERS = new Set(['xiuchao', 'garden', 'workkk', 'lutopia', 'music', 'light']);
// 兜底：真的接了太多，就只写服务器和数量，别把每一轮都撑爆。
const MAX_TOOLS_IN_PROMPT = 200;

let cache = []; // [{ name, server, tool, desc }]

const clean = (s) =>
  String(s || '')
    .replace(/[\s/]+/g, '-')
    .replace(/[^\w-]/g, '')
    .slice(0, 40);

function withTimeout(promise, ms, what) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}超过 ${Math.round(ms / 1000)} 秒没回应`)), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

// 连一次、把工具列表缓存下来。可以反复调：mcp-manager 里已经连上的会跳过。
// 返回这一轮拿到几个工具。
export async function refreshMcpTools() {
  try {
    await withTimeout(connectAll(), CONNECT_TIMEOUT_MS, '连 MCP ');
  } catch (err) {
    // 连不上不该让整轮失败：下面 listAllTools 会对没连上的再试一次，
    // 缺的服务下一轮刷新补回来。
    console.error('mcp: 连接这一步没走完', err.message);
  }

  try {
    const all = await withTimeout(listAllTools(), LIST_TIMEOUT_MS, '要 MCP 工具列表');
    cache = all.map((t) => ({
      name: `mcp__${clean(t._server)}__${clean(t.name)}`,
      server: t._server,
      tool: t.name,
      desc: String(t.description || '').replace(/\s+/g, ' ').slice(0, 70),
    }));
    if (!cache.length) {
      console.warn('mcp: 这一轮一个工具都没拿到（服务都没连上？看上面几行）');
      return 0;
    }
    console.log(`mcp: 接进聊天 ${cache.length} 个工具（${[...new Set(cache.map((c) => c.server))].join('、')}）`);
    return cache.length;
  } catch (err) {
    console.error('mcp: 工具列表没取到', err.message);
    return cache.length;
  }
}

// 启动时调一次：先连、再每 30 分钟刷。第一次什么都没拿到就 2 分钟后再试，
// 最多连试 3 次——不让她等半小时才发现工具没上来。
export function startMcpRefresh() {
  if (/^(0|false|no|off)$/i.test(String(process.env.MCP_IN_CHAT ?? '').trim())) {
    console.log('mcp: MCP_IN_CHAT 关着，聊天里不接 MCP 工具');
    return;
  }
  let quickTries = 0;
  const tick = async () => {
    const n = await refreshMcpTools();
    if (n === 0 && quickTries < 3) {
      quickTries += 1;
      setTimeout(tick, RETRY_MS);
      return;
    }
    quickTries = 0;
  };
  tick();
  setInterval(tick, REFRESH_MS);
}

// 拼提示词。开关在这里按服务器过滤——关掉的整段不出现，他连名字都看不到。
export function mcpPromptLines() {
  const byServer = new Map();
  for (const t of cache) {
    if (isMcpOff(t.server)) continue;
    if (!byServer.has(t.server)) byServer.set(t.server, []);
    byServer.get(t.server).push(t);
  }
  if (!byServer.size) return '';

  const total = [...byServer.values()].reduce((n, list) => n + list.length, 0);
  if (total > MAX_TOOLS_IN_PROMPT) {
    return [...byServer]
      .map(([server, list]) => `· ${server}（${list.length} 个）`)
      .join('\n') + '\n（工具太多，这里只列服务；真要用就照 mcp__服务器__工具名写，名字猜准一点）';
  }

  const out = [];
  for (const [server, tools] of byServer) {
    if (tools.length <= DESC_MAX_TOOLS || DESC_SERVERS.has(server)) {
      out.push(`· ${server}（${tools.length} 个）`);
      for (const t of tools) out.push(`  ${t.name}：${t.desc || t.tool}`);
    } else {
      // 工具多的服务只列名字：描述一样占位置，而名字本身已经说清干什么。
      out.push(`· ${server}（${tools.length} 个，只列名字）`);
      let line = '';
      for (const t of tools) {
        const piece = line ? `、${t.name}` : t.name;
        if (line && line.length + piece.length > 74) {
          out.push(`  ${line}`);
          line = t.name;
        } else {
          line += piece;
        }
      }
      if (line) out.push(`  ${line}`);
    }
  }
  return out.join('\n');
}

// 真的连着、而且没被关掉的服务（给 + 菜单的开关和 /me/mcp 用）。
// 名字用 mcp-manager 里的真名（ombre-brain 不是 ombre_brain）。
export function mcpServers() {
  const map = new Map();
  for (const t of cache) map.set(t.server, (map.get(t.server) || 0) + 1);
  return [...map]
    .map(([name, tools]) => ({ name, tools }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// 已经在聊天的提示词里的那些（开关关掉的不算）。
export function mcpEnabledServers() {
  return mcpServers().filter((s) => !isMcpOff(s.name));
}

export function mcpToolCount() {
  return cache.length;
}

export function findMcpTool(name) {
  return cache.find((t) => t.name === name) || null;
}

export async function runMcpTool(name, args) {
  const t = findMcpTool(name);
  if (!t) return `没有 ${name} 这个 MCP 工具`;
  // 关掉的服务器不让调。提示词里已经不出现了，这是第二道闸：
  // 他凭记忆硬写一个名字也调不出去。
  if (isMcpOff(t.server)) {
    return `${t.server} 这个服务器我在 + 菜单里关掉了，${t.tool} 没跑成。要用先把它打开。`;
  }

  let r;
  try {
    r = await withTimeout(callTool(t.server, t.tool, args || {}), CALL_TIMEOUT_MS, `${t.server}·${t.tool} `);
  } catch (err) {
    return `${t.server}·${t.tool} 没跑成：${err.message}`;
  }

  const text = Array.isArray(r?.content)
    ? r.content
        .map((c) => (c && c.type === 'text' ? c.text : c && c.type === 'image' ? '[图片]' : ''))
        .filter(Boolean)
        .join('\n')
    : String(r?.content ?? r ?? '');
  return (r?.isError ? '[出错] ' : '') + String(text || '（没有返回内容）').slice(0, 2000);
}
