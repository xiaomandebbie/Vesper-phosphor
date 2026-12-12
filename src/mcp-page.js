// 他手上连着哪几个 MCP。
//
// 12-10 小满：版式照记忆页来——不要方框，横线分割，只留名字和一行小字；
// 右上角加号自己连新的，已有的点进去能改地址/Token、能拉工具。
//
// 配置还是 .env（<前缀>_MCP_URL / <前缀>_MCP_TOKEN），这一页只是它的入口：
// 保存时写 .env + 立刻重连，不重启进程。phosphor 读的是同一份 .env。
//
// 内置那十个的名字不能改（connectAll、actions/activity.js 都按它认）；
// 自己加的名字随便起，字母数字下划线连字符。
import { isConnected, listToolsOf, connectOne, disconnectMcp } from './mcp-manager.js';
import { mcpServers, refreshMcpTools, mcpEnabledServers } from './mcp-tools.js';
import { listServers, getServer, saveServer, removeServer, prefixOf } from './mcp-env.js';
import { isMcpOff, setMcpOff } from './echo-relay.js';
import { renderMenu, HEAD_SCRIPT, CHROME_CSS, CHROME_SCRIPT } from './page-chrome.js';
import { renderTabs, TABS_CSS } from './tabs.js';

const P = '/me/mcp';

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function counts() {
  const m = new Map();
  for (const s of mcpServers()) m.set(s.name, s.tools);
  return m;
}

// 一行一个服务。标题名字，下面一行小字：真名 · 几个工具 · 连没连。
function row(s, n) {
  const off = isMcpOff(s.name);
  const on = isConnected(s.name);
  const state = on ? '连上' : '没连';
  const tail = off ? ` · 聊天里关着` : '';
  return `<a class="srv${on ? '' : ' off'}" href="${P}/${encodeURIComponent(s.name)}">
  <div class="srv-in">
    <span class="srv-n">${esc(s.label || s.name)}</span>
    <span class="srv-s">${esc(s.name)} · ${n ? `${n} 个工具` : '没有工具'} · ${state}${tail}</span>
  </div>
  <span class="go" aria-hidden="true">›</span>
</a>`;
}

function note(done, err) {
  if (err) return `<p class="note bad">${esc(err)}</p>`;
  if (done) return `<p class="note">${esc(done)}</p>`;
  return '';
}

function pageList(done, err) {
  const n = counts();
  const all = listServers()
    .slice()
    .sort((a, b) => {
      const d = Number(isConnected(b.name)) - Number(isConnected(a.name));
      return d || a.name.localeCompare(b.name);
    });
  const tools = mcpEnabledServers().reduce((sum, s) => sum + s.tools, 0);
  const body = all.length
    ? all.map((s) => row(s, n.get(s.name) || 0)).join('\n')
    : '<p class="empty">一个都没配。</p>';

  return `<header class="hero">
  <h1 class="title">MCP</h1>
  <p class="subtitle">Tools <span aria-hidden="true">✦</span> 晨暮星</p>
</header>
<a class="plus" href="${P}/new" aria-label="连接新的 MCP"><span>+</span></a>
${note(done, err)}
${body}
<p class="foot">聊天里 ${tools} 个工具 · ${all.length} 个服务</p>`;
}

function pageForm({ s = null, done = '', err = '' } = {}) {
  const isNew = !s;
  const name = s ? s.name : '';
  const on = s ? isConnected(s.name) : false;
  const off = s ? isMcpOff(s.name) : false;
  const tools = s ? counts().get(s.name) || 0 : 0;

  const fields = isNew
    ? `<div class="f">
      <label>名字</label>
      <input name="name" value="" placeholder="字母、数字、下划线" autocomplete="off" autocapitalize="off" spellcheck="false" required>
    </div>`
    : '';

  return `<header class="hero">
  <h1 class="title">${s ? esc(s.label || s.name) : '新的 MCP'}</h1>
  <p class="subtitle">${s ? esc(s.name) : 'Connect'}</p>
</header>
${note(done, err)}
${
  s
    ? `<p class="meta">${on ? '连上' : '没连'} · ${tools} 个工具 · 聊天里${off ? '关着' : '开着'}</p>`
    : ''
}
<form method="post" action="${isNew ? `${P}/new` : `${P}/${encodeURIComponent(name)}`}">
  ${fields}
  <div class="f">
    <label>地址</label>
    <input name="url" value="${esc(s?.url || '')}" placeholder="https://…/mcp" autocomplete="off" autocapitalize="off" spellcheck="false" required>
  </div>
  <div class="f">
    <label>Token</label>
    <input name="token" value="" placeholder="${s?.hasToken ? '已设置，留空不改' : '没有就留空'}" autocomplete="off" spellcheck="false">
  </div>
  <button class="act" type="submit">保存</button>
</form>
${
  s
    ? `<a class="act ghost" href="${P}/${encodeURIComponent(name)}/tools">拉取工具${tools ? `（${tools}）` : ''}</a>
<form method="post" action="${P}/${encodeURIComponent(name)}/toggle">
  <button class="act ghost" type="submit">在聊天里${off ? '打开' : '关掉'}</button>
</form>`
    : ''
}
${
  s && !s.builtin
    ? `<form method="post" action="${P}/${encodeURIComponent(name)}/delete" onsubmit="return confirm('删掉这个服务？')">
  <button class="act danger" type="submit">断开并删除</button>
</form>`
    : ''
}
<p class="foot"><a href="${P}">‹ 回 MCP</a></p>`;
}

function pageTools(s, tools, err) {
  const list = tools.length
    ? tools
        .map(
          (t) => `<div class="tool">
  <span class="tool-n">${esc(t.name)}</span>
  ${t.description ? `<span class="tool-w">${esc(String(t.description).replace(/\s+/g, ' ').slice(0, 160))}</span>` : ''}
</div>`
        )
        .join('\n')
    : '';
  return `<header class="hero">
  <h1 class="title">${esc(s.label || s.name)}</h1>
  <p class="subtitle">Tools <span aria-hidden="true">✦</span> ${esc(s.name)}</p>
</header>
${err ? note('', err) : list}
<p class="foot">${err ? '' : `共 ${tools.length} 个工具<br>`}<a href="${P}/${encodeURIComponent(s.name)}">‹ 回设置</a></p>`;
}

const STYLE = `
  :root { --ink:#252525; --muted:#6f6f6f; --sub:#a0a0a0; --line:#efefef; --accent:#4d4d4d; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; color: var(--ink); font-size: 14px;
    font-family: -apple-system, "PingFang SC", "Helvetica Neue", sans-serif; }
  main { position: relative; max-width: 600px; margin: 0 auto; padding: 18px 16px 48px; }
  .hero { text-align: center; margin: 6px 0 18px; }
  .title { margin: 0; font-size: 26px; font-weight: 200; letter-spacing: .3em; padding-left: .3em;
    color: #3a3a3a; }
  .subtitle { margin: 5px 0 0; font-family: Georgia, "Cormorant Garamond", serif; font-style: italic;
    font-size: 12px; letter-spacing: .18em; color: var(--muted); }

  /* 右上角加号：摆在三条杠左边，两个别叠上。玻璃那层由 liquid-glass.js 铺，
     这里只给它一个能看出来的边和影子——纯白底上不然就没了。 */
  .plus { position: absolute; top: 14px; right: 64px; display: flex; align-items: center;
    justify-content: center; width: 44px; height: 44px; border-radius: 14px;
    color: #4d4d4d; font-size: 24px; font-weight: 300; line-height: 1; text-decoration: none;
    border: 1px solid rgba(255, 255, 255, 0.5);
    box-shadow: 0 6px 18px rgba(35, 45, 75, 0.1), 0 1px 2px rgba(35, 45, 75, 0.06); }
  .plus:active { background: rgba(77,77,77,.08); }

  /* 列表：没有框，行与行之间一条两头内缩的细线 */
  .srv { display: flex; align-items: center; gap: 12px; padding: 14px 12px; position: relative;
    color: inherit; text-decoration: none; }
  .srv + .srv::before { content: ''; position: absolute; top: 0; left: 12px; right: 12px;
    height: 1px; background: var(--line); }
  .srv:active { background: #f6f6f6; }
  .srv-in { flex: 1; min-width: 0; }
  .srv-n { display: block; font-size: 15px; font-weight: 500; color: var(--ink); }
  .srv-s { display: block; margin-top: 3px; overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; font-size: 11.5px; color: var(--sub); }
  .srv.off .srv-n { color: #9a9a9a; }
  .go { flex: none; color: #c4c4c4; font-size: 16px; }

  .meta { margin: 0 0 18px; text-align: center; font-size: 12.5px; color: var(--muted); }
  .note { margin: 0 0 14px; text-align: center; font-size: 12px; color: #6f6f6f; }
  .note.bad { color: #a4564e; }

  .f { margin: 0 0 16px; }
  .f label { display: block; margin: 0 0 7px; font-size: 11.5px; color: var(--sub); }
  .f input { width: 100%; min-height: 46px; padding: 0 14px; border: 1px solid #e8e8e8;
    border-radius: 12px; background: #fafafa; color: var(--ink); font-size: 14px; }
  .f input:focus { outline: 0; border-color: #cfcfcf; background: #fff; }
  .act { display: block; width: 100%; min-height: 46px; margin: 0 0 10px; border: 0;
    border-radius: 12px; background: var(--accent); color: #fff; font-size: 14px;
    text-align: center; line-height: 46px; text-decoration: none; cursor: pointer; }
  .act.ghost { background: #f2f2f2; color: #5f5f5f; }
  .act.danger { background: #f6eceb; color: #a4564e; }

  .tool { padding: 12px 12px; position: relative; }
  .tool + .tool::before { content: ''; position: absolute; top: 0; left: 12px; right: 12px;
    height: 1px; background: var(--line); }
  .tool-n { display: block; font-size: 13px; font-weight: 500;
    font-family: ui-monospace, Menlo, monospace; }
  .tool-w { display: block; margin-top: 3px; font-size: 11.5px; line-height: 1.65; color: var(--sub); }

  .empty { margin: 28px 0; text-align: center; font-size: 13px; color: #9a9a9a; }
  .foot { margin: 22px 2px 0; font-size: 11.5px; line-height: 1.8; color: var(--sub); }
  .foot a { color: var(--muted); text-decoration: none; }
`;

function layout(body) {
  return `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>MCP · 晨暮星</title>
<script>${HEAD_SCRIPT}</script>
<style>${CHROME_CSS}${TABS_CSS}${STYLE}</style>
</head>
<body><main>${renderMenu('/me')}${body}</main>
${renderTabs('/me')}
<script>${CHROME_SCRIPT}</script></body>
</html>`;
}

function send(res, body, status = 200) {
  res.set('Cache-Control', 'no-store');
  res.status(status).type('html').send(layout(body));
}

function back(res, where, params) {
  const q = new URLSearchParams(params).toString();
  res.redirect(302, `${where}${q ? `?${q}` : ''}`);
}

// 保存之后：按 .env 里现在的值重连这个服务，再把工具列表重读一遍
// （聊天那边的提示词立刻跟着变，不用重启）。
async function afterSave(name) {
  const prefix = prefixOf(name);
  const url = String(process.env[`${prefix}_MCP_URL`] ?? '').trim();
  const token = String(process.env[`${prefix}_MCP_TOKEN`] ?? '').trim();
  try {
    await connectOne(name, url, token);
  } catch (err) {
    await refreshMcpTools();
    return { error: `.env 存好了，但连不上：${err.message}` };
  }
  await refreshMcpTools();
  return { ok: true };
}

export function registerMcpPage(app, { requireBasicAuth }) {
  app.get(P, requireBasicAuth, (req, res) => {
    send(res, pageList(String(req.query.done ?? ''), String(req.query.err ?? '')));
  });

  // 加新的。要排在 /:name 前面，不然 new 会被当成一个服务名。
  app.get(`${P}/new`, requireBasicAuth, (req, res) => {
    send(res, pageForm({ done: String(req.query.done ?? ''), err: String(req.query.err ?? '') }));
  });

  app.post(`${P}/new`, requireBasicAuth, async (req, res) => {
    const name = String(req.body?.name ?? '').trim().toLowerCase();
    if (getServer(name)) return back(res, `${P}/${encodeURIComponent(name)}`, { err: '这个名字已经有了，直接改那个' });
    const r = saveServer({ name, url: req.body?.url, token: req.body?.token, isNew: true });
    if (!r.ok) return back(res, `${P}/new`, { err: r.error });
    const got = await afterSave(r.name);
    return back(res, `${P}/${encodeURIComponent(r.name)}`, got.ok ? { done: '连上了' } : { err: got.error });
  });

  app.get(`${P}/:name/tools`, requireBasicAuth, async (req, res) => {
    const s = getServer(req.params.name);
    if (!s) return send(res, pageList('', '没有这个服务'), 404);
    try {
      const tools = await listToolsOf(s.name);
      send(res, pageTools(s, tools, ''));
    } catch (err) {
      send(res, pageTools(s, [], `拉不到：${err.message}`));
    }
  });

  app.get(`${P}/:name`, requireBasicAuth, (req, res) => {
    const s = getServer(req.params.name);
    if (!s) return send(res, pageList('', '没有这个服务'), 404);
    send(res, pageForm({ s, done: String(req.query.done ?? ''), err: String(req.query.err ?? '') }));
  });

  app.post(`${P}/:name`, requireBasicAuth, async (req, res) => {
    const name = String(req.params.name ?? '').toLowerCase();
    const s = getServer(name);
    if (!s) return send(res, pageList('', '没有这个服务'), 404);
    const r = saveServer({ name, url: req.body?.url, token: req.body?.token, isNew: false });
    if (!r.ok) return back(res, `${P}/${encodeURIComponent(name)}`, { err: r.error });
    const got = await afterSave(name);
    return back(res, `${P}/${encodeURIComponent(name)}`, got.ok ? { done: '保存了' } : { err: got.error });
  });

  // 在聊天里开关（状态记在 meta 里，见 echo-relay.js）。提示词是实时过滤的，不用重连。
  app.post(`${P}/:name/toggle`, requireBasicAuth, (req, res) => {
    const s = getServer(req.params.name);
    if (!s) return send(res, pageList('', '没有这个服务'), 404);
    setMcpOff(s.name, !isMcpOff(s.name));
    back(res, `${P}/${encodeURIComponent(s.name)}`, { done: isMcpOff(s.name) ? '聊天里关掉了' : '聊天里打开了' });
  });

  app.post(`${P}/:name/delete`, requireBasicAuth, async (req, res) => {
    const s = getServer(req.params.name);
    if (!s) return send(res, pageList('', '没有这个服务'), 404);
    const r = removeServer(s.name);
    if (!r.ok) return back(res, `${P}/${encodeURIComponent(s.name)}`, { err: r.error });
    await disconnectMcp(s.name);
    await refreshMcpTools();
    return back(res, P, { done: `${s.name} 已经断开` });
  });

  console.log(`mcp: 服务页 ${P}`);
  return { enabled: true };
}
