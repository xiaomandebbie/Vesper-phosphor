import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import {
  saveDeviceReport,
  getWakeState,
  updateWakeState,
  addPendingWake,
  getRecentWakeLog,
  addConversationMessage,
  getRecentConversation,
  listConversationForExport,
} from './state.js';
import { formatConversationLines } from './conversation-source.js';
import { registerHomeRoutes } from './home-page.js';
import { registerMomentRoutes } from './moments-page.js';
import { registerFavoriteRoutes } from './favorites.js';
import { registerStarJarRoutes } from './star-jar.js';
import { registerDrivesRoutes } from './drives-page.js';
import { registerLogRoutes } from './logs-page.js';
import { registerDiaryRoutes } from './diary-page.js';
import { registerDreamRoutes } from './dreams-page.js';
import { registerBarRoutes } from './bar-page.js';
import { registerBookRoutes } from './books-page.js';
import { registerBooksMcp } from './books-mcp.js';
import { registerBarMcp } from './bar-mcp.js';
import { registerMemoryProxy } from './memory-proxy.js';
import { registerMusicProxy } from './music-proxy.js';
import { registerLightProxy } from './light-proxy.js';
import { registerUranusProxy } from './uranus-proxy.js';
import { registerShellRoutes } from './shell.js';
import { registerSparkles } from './sparkles.js';
import { registerAppIconRoutes } from './app-icon.js';
import { renderLoginPage } from './login-page.js';
import { registerSessionLogin } from './session-login.js';
import { registerWalletRoutes } from './wallet.js';
import { registerWalletMcp } from './wallet-mcp.js';
import { registerWakeMcp } from './wake-mcp.js';
import { registerNoteRoutes } from './notes-page.js';
import { registerNotesMcp } from './notes-mcp.js';
import { registerGameRoutes } from './game-page.js';
import { registerMemoriesRoutes } from './memories-page.js';
import { registerNotesBookRoutes } from './notes-books.js';
import { registerMemoryUI } from './memory-ui.js';
import { registerImportRoutes } from './memory-import.js';
import { registerMemoryUI2 } from './memory-ui2.js';
import { registerChatImportRoutes } from './memory-chat-import.js';
import { registerChatsRoutes } from './memory-chats.js';
import { registerDiscoverRoutes } from './discover-page.js';
import { registerMeRoutes } from './me-page.js';
import { registerMcpPage } from './mcp-page.js';
import { registerEnvRoutes } from './env-ui.js';
import { registerPushRoutes } from './push-ui.js';
// 12-10：MCP 接进聊天。原来只 import 了 refreshMcpTools 却没调，缓存一直是空的。
import { startMcpRefresh } from './mcp-tools.js';
import { registerEchoRelay } from './echo-relay.js';
import { registerChatRoutes } from './chat-page.js';

const app = express();
// 点击星星（见 sparkles.js）：最先挂，转发来的记忆库、音乐页面和我们自己的页面都能加上
registerSparkles(app);
// 项目自带的静态文件（public/）：加载页和转场的动效在 public/motion 下。
// 不走 requireBasicAuth —— 登录页自己也要用这些素材。
app.use(express.static(path.join(process.cwd(), 'public'), { maxAge: '7d' }));
// Cookie 会话登录（见 session-login.js）：把浏览器那个密码弹窗换成网页表单。
// 要挂在记忆库、音乐转发和所有页面路由前面——它认到 cookie 就替请求补上
// Authorization 头，下游 requireBasicAuth 一行不用改。
registerSessionLogin(app);
// 记忆库 /memory/ 是把 Ombre Brain 的管理页转发过来（见 memory-proxy.js），要原样拿到请求体，
// 所以必须挂在下面的 body 解析之前。音乐 /music/ 同理（见 music-proxy.js）
const memoryProxy = registerMemoryProxy(app, { requireBasicAuth });
const musicProxy = registerMusicProxy(app, { requireBasicAuth });
// 台灯页 /lamp（见 light-proxy.js）：把本机 3003 那个台灯服务的页面转发过来。
// 和记忆库、音乐同一类，所以挂在同一位置：要拿到原始请求体，
// 必须在下面的 express.json() 之前。
//
// 2026-10-30：这行被 git pull 的合并冲掉过一次，表现是 /lamp 返回 404。
// 发现页、个人页当时也是同一个原因丢的。
const lightProxy = registerLightProxy(app, { requireBasicAuth });
// 私域页 /uranus（见 uranus-proxy.js）：本机 8787 那个 Uranus。
// 和上面几个同理要拿原始请求体（它带图片上传和 SSE），
// 所以必须在下面的 express.json() 之前。
const uranusProxy = registerUranusProxy(app, { requireBasicAuth });
// 书架 API 要收整份正文，比这儿的上限大得多，由 books-page.js 自己挂解析器。
// 这里先跳过，否则请求体被这个 100kb/1mb 的解析器先吃掉 → 413。
// 标记：books:skip-global-json
// 上限 2mb：默认只有 100 KB，而它在所有路由之前跑——
// 路由自己写 limit 没用，请求在这儿就被打回 413 了（导入备份踩过）。
const _globalJson = express.json({ limit: '2mb' });
app.use((req, res, next) => {
  if (req.path.startsWith('/books/api')) return next();
  return _globalJson(req, res, next);
});
// 动态页的留言、头像表单是普通 form 提交。
// 头像在浏览器里裁好后以 base64 一起提交，一般几十 KB，上限放到 1mb（默认 100kb 偶尔不够）
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
// 主屏幕图标（见 app-icon.js）：要挂在各个页面路由之前，它会往页面 <head> 里加图标信息、往「自定义」页加图标卡片
registerAppIconRoutes(app, { requireBasicAuth });
// 外壳页 /app（见 shell.js）：配了音乐才开。要挂在动态、日记、心绪页之前，直接打开它们时先带回外壳
if (musicProxy) registerShellRoutes(app, { requireBasicAuth });

const PORT = process.env.VESPER_PORT || 3001;
const API_KEY = process.env.REPORT_STATUS_API_KEY;
const BASIC_USER = process.env.VESPER_BASIC_USER;
const BASIC_PASS = process.env.VESPER_BASIC_PASS;
const MEDIA_DIR = process.env.MEDIA_DIR || '/opt/vesper/media';
const MEDIA_MAX_AGE_DAYS = Number(process.env.MEDIA_MAX_AGE_DAYS || 30);

fs.mkdirSync(path.join(MEDIA_DIR, 'images'), { recursive: true });
fs.mkdirSync(path.join(MEDIA_DIR, 'audio'), { recursive: true });
fs.mkdirSync(path.join(MEDIA_DIR, 'avatars'), { recursive: true });

// decision / result 存的是模型返回的原始文本，坏的就当 null，不让路由 500。
function safeParse(s) {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

// 只清动态的图片和语音。头像（avatars）和主屏幕图标（app-icon）不在这里，不会过期被删
function pruneOldMedia() {
  // 0（或负数）= 永久保留，一个都不删。
  // 不加这道闸的话填 0 等于 cutoff 就是此刻，会把所有图和语音立刻删光，
  // 正好跟「不要过期」相反。
  if (!(MEDIA_MAX_AGE_DAYS > 0)) return;
  const cutoff = Date.now() - MEDIA_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  for (const sub of ['images', 'audio']) {
    const dir = path.join(MEDIA_DIR, sub);
    for (const file of fs.readdirSync(dir)) {
      const fp = path.join(dir, file);
      try {
        if (fs.statSync(fp).mtimeMs < cutoff) fs.unlinkSync(fp);
      } catch (err) {
        console.error('pruneOldMedia() failed for', fp, err.message);
      }
    }
  }
}
pruneOldMedia();
setInterval(pruneOldMedia, 24 * 60 * 60 * 1000);

// 给网页浏览的路由（/home、/moments、/drives、/diary、/dreams、/bar、/wallet、/shopping、/memory、/music、/app、/health、/media）加 Basic Auth。
// 函数声明会提升，上面挂记忆库、音乐时就能用；它读的那几个常量要到请求进来时才用到，那时已经有值了。
// 没登录时返回的那一页见 login-page.js：跟着早晚两张脸走，不带菜单、不引要认证的资源。
// 图片、语音这些非页面请求就不必返回整页 HTML 了，给一行纯文字。
// MCP 端点（/wallet/mcp、/bar/mcp、/shopping/mcp）不走这道：它们自己有 token，而且客户端不会带 Basic Auth。
function requireBasicAuth(req, res, next) {
  if (!BASIC_USER || !BASIC_PASS) return next();
  const auth = req.headers.authorization;
  if (auth) {
    const [scheme, encoded] = auth.split(' ');
    if (scheme === 'Basic' && encoded) {
      const decoded = Buffer.from(encoded, 'base64').toString();
      const idx = decoded.indexOf(':');
      if (idx > 0 && decoded.slice(0, idx) === BASIC_USER && decoded.slice(idx + 1) === BASIC_PASS) {
        return next();
      }
    }
  }
  res.set('WWW-Authenticate', 'Basic realm="vesper"');
  const wantsHtml = String(req.headers.accept ?? '').includes('text/html');
  if (!wantsHtml) return res.status(401).send('需要登录');
  return res.status(401).send(renderLoginPage());
}

// 给程序化访问（手机快捷指令、以后的前端）用的 x-api-key 校验。
function requireApiKey(req, res, next) {
  if (API_KEY && req.headers['x-api-key'] !== API_KEY) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  next();
}

app.use('/media', requireBasicAuth, express.static(MEDIA_DIR));

app.post('/report-status', requireApiKey, (req, res) => {
  const { battery, location, screen_time_min } = req.body;
  saveDeviceReport({
    ts: new Date().toISOString(),
    battery: battery ?? null,
    location: location ?? null,
    screen_time_min: screen_time_min ?? null,
  });
  res.json({ ok: true });
});

app.get('/wake/state', requireApiKey, (req, res) => {
  const state = getWakeState();
  const [lastLog] = getRecentWakeLog(1);
  res.json({
    mode: state.mode,
    next_wake_at: state.next_wake_at,
    mood: state.mood,
    last_wake_at: lastLog?.fired_at ?? null,
    last_action: safeParse(lastLog?.decision)?.action ?? null,
    last_result: safeParse(lastLog?.result),
  });
});

app.get('/wake/log', requireApiKey, (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 20, 200);
  const rows = getRecentWakeLog(limit).map((r) => ({
    at: r.fired_at,
    kind: r.kind,
    mode: r.mode,
    gap_minutes: r.gap_minutes,
    decision: safeParse(r.decision),
    result: safeParse(r.result),
    error: r.error,
  }));
  res.json(rows);
});

app.post('/wake/mode', requireApiKey, (req, res) => {
  const { mode } = req.body;
  // 人工/前端侧的开关，silent 也放行。
  if (!['normal', 'low-frequency', 'silent'].includes(mode)) {
    return res.status(400).json({ error: 'invalid mode' });
  }
  updateWakeState({ mode });
  res.json({ ok: true, mode });
});

app.post('/wake/self-wake', requireApiKey, (req, res) => {
  const { after_minutes, note } = req.body;
  if (!after_minutes || after_minutes <= 0) {
    return res.status(400).json({ error: 'after_minutes must be a positive number' });
  }
  const wakeAt = Date.now() + after_minutes * 60000;
  const id = addPendingWake(wakeAt, note ?? null);
  res.json({ ok: true, id, wake_at: wakeAt });
});

app.post('/wake/conversation', requireApiKey, (req, res) => {
  const { speaker, content, messages, ts } = req.body;
  // source 由调用方说了算：heartbeat 填 heartbeat/chat、heartbeat/diary，
  // Leto 填 leto/private、leto/public（公聊里其他人也当 speaker 传）。
  // 没填就记成 null，导出时会落成 unknown —— 不猜。
  const source = req.body.source ?? null;
  if (Array.isArray(messages)) {
    for (const m of messages) addConversationMessage(m.speaker, m.content, m.source ?? source, m.ts ?? ts ?? null);
    return res.json({ ok: true, count: messages.length });
  }
  if (!content) return res.status(400).json({ error: 'content required' });
  addConversationMessage(speaker, content, source, ts ?? null);
  res.json({ ok: true });
});

// 按统一格式导出语料：一行一条 [YYYY-MM-DD HH:mm] speaker[source]内容
//   /wake/conversation/export?from=2026-10-09&to=2026-11-29
// 不传就是全部。连归档一起吐。给 Latent 啃语料用。
app.get('/wake/conversation/export', requireApiKey, (req, res) => {
  const from = req.query.from ? Date.parse(req.query.from) : 0;
  const to = req.query.to
    ? Date.parse(req.query.to) + 24 * 60 * 60 * 1000 - 1
    : Number.MAX_SAFE_INTEGER;
  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    return res.status(400).json({ error: 'from/to 要写成 2026-10-09 这样' });
  }
  const rows = listConversationForExport({ from, to });
  res.type('text/plain; charset=utf-8').send(formatConversationLines(rows));
});

app.get('/wake/conversation', requireApiKey, (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 500);
  res.json(getRecentConversation(limit));
});

// 主页 /home（见 home-page.js）：导览里「回到主页」就是这里，内容先空着
registerHomeRoutes(app, { requireBasicAuth });
// 日记页 /diary（heartbeat 写的日记），见 diary-page.js。
// 要挂在动态页之前：动态页里留着一个 /diary → /moments 的旧跳转，日记页没配时才轮到它
const diaryPage = registerDiaryRoutes(app, { requireBasicAuth });
// 梦境页 /dreams（夜里做的那些梦，正文永远留在这边），见 dreams-page.js
registerDreamRoutes(app, { requireBasicAuth });
// 小酒馆的 MCP 端点 /bar/mcp（见 bar-mcp.js）：聊天里他自己点酒、喝或拒你递的杯子。
// 要挂在 /bar 页面之前：别让 /bar 那边的路由先接走这个子路径。
// 它自己校 BAR_MCP_TOKEN，不走 Basic Auth——聊天客户端不会带那个
const barMcp = registerBarMcp(app);
// 小酒馆 /bar（递一杯给他、看他喝过什么），见 bar-page.js。
// 没配 PROOF_AGENT_TOKEN_FILE 时整页不挂，菜单里那一项显示灰色「没配置」
const barPage = registerBarRoutes(app, { requireBasicAuth });
// 收藏（见 favorites.js）和星星罐（见 star-jar.js）：要挂在动态页之前。
// /moments/favorites、/moments/star-jar 得比 /moments/:id 先匹配到，不然会被当成一个 id。
// 这两页还在，只是不在菜单里了，从动态页进去
registerFavoriteRoutes(app, { requireBasicAuth });
registerStarJarRoutes(app, { requireBasicAuth });
// 动态页 /moments（标题、日历、按天看动态、留言、自定义）以及对应接口，见 moments-page.js
registerMomentRoutes(app, { requireBasicAuth, requireApiKey });
// 心绪页 /drives（Drivesoid 的情绪状态），见 drives-page.js
registerDrivesRoutes(app, { requireBasicAuth });
registerLogRoutes(app, { requireBasicAuth });
// 电子小钱包 /wallet：余额、按日历分组的账单、每笔的批注，见 wallet.js
const wallet = registerWalletRoutes(app, { requireBasicAuth, requireApiKey });
// 钱包的 MCP 端点 /wallet/mcp：让 Aru 这边也能读账、写批注，见 wallet-mcp.js
registerWalletMcp(app);
// 精确唤醒的 MCP 端点 /wake/mcp：让他自己约时间、看还有什么约、撒约、改时间（见 wake-mcp.js）。
// 到点触发一次正常唤醒，不强制开口 —— 醒过来做什么是他那一刻自己决定的
const wakeMcp = registerWakeMcp(app);
// 笔记本的 MCP 端点 /notes/mcp（见 notes-mcp.js）：小满在 Aru 里读写那四本。
// 要挂在下面 /notes 页面之前：那边有 /notes/:slug，按坐标匹配会把 /notes/mcp 接走。
// 它自己校 NOTES_MCP_TOKEN，不走 Basic Auth——MCP 客户端不带那个
const notesMcp = registerNotesMcp(app);
// 笔记本 /notes（见 notes-page.js）：四本固定，读得到也改得了
const notes = registerNoteRoutes(app, { requireBasicAuth });
// 小游戏 /games（见 game-page.js）：一页列出所有小游戏，点进去直接玩。
// 第一个是 WORKKK——不是我们写的（谢之舟 / zhizhou-xiee，AGPL），页面是转发过来的，
// 署名照它的许可条款留在页面里。没配 WORKKK_PAGE_URL 时列表页会说明怎么装。
const games = registerGameRoutes(app, { requireBasicAuth });
// 记忆页 /memories（见 memories-page.js）：他的几个记忆库摆在一起。
// 小满：「记忆我可能会装很多个库所以先把 ombre brain 作为其中的一条」。
// 这一页是列表，不是把 Ombre 开在这儿——那个是 /memory/ 转发。
registerMemoriesRoutes(app, { requireBasicAuth });
// 笔记本开关（/memories 上那张卡）：四本逐本开关，保存后立刻写进 data/notes-books.json。
registerNotesBookRoutes(app, { requireBasicAuth });
// 记忆的编辑入口（见 memory-ui.js）：指令、条目、资料、信息卡、世界书、日记
registerMemoryUI(app, { requireBasicAuth });
// 一键导入 Aru 备份（见 memory-import.js）
registerImportRoutes(app, { requireBasicAuth });
// 语义索引和聊天导入页（见 memory-ui2.js）
registerMemoryUI2(app, { requireBasicAuth });
// 只导入一位协作者的聊天记录（见 memory-chat-import.js）
registerChatImportRoutes(app, { requireBasicAuth });
// 导进来的聊天按窗看，挂在聊天那一栈（见 memory-chats.js）
registerChatsRoutes(app, { requireBasicAuth });
// 导进来的聊天按窗看（见 memory-chats.js）
// 发现页 /discover（见 discover-page.js）：动态、音乐、梦境、共读、台灯这些入口。
// 没配好的不藏起来，置灰并写明要填哪个变量。
registerDiscoverRoutes(app, { requireBasicAuth });
// 个人页 /me（见 me-page.js）：后台日志、自定义、收藏、唤醒节律、退出登录。
// 里面那个 POST /logout 表单由 session-login.js 接（cookie 会话）。
registerMeRoutes(app, { requireBasicAuth });
// 他手上连着哪几个 MCP（见 mcp-page.js），只看不改
registerMcpPage(app, { requireBasicAuth });
// 模型 · 连接 · 通知 那一页（见 env-ui.js）：改 aru-chat 的底层、生图、语音、线路预设
registerEnvRoutes(app, { requireBasicAuth });
// PWA 通知的三条接口（见 push-ui.js）：订阅 / 取消 / 试一条
registerPushRoutes(app, { requireBasicAuth });
// 聊天接 relay（见 echo-relay.js）：/chat/api/history | stream | send。
// 要挂在 /chat 页面路由之前：那边有 /chat/:id 和 /chat，得先把 api 那三条接走。
const echo = registerEchoRelay(app, { requireBasicAuth });
// 聊天两层 /chat（见 chat-page.js）。以前这行没挂上，所以那一页进不去。
registerChatRoutes(app, { requireBasicAuth });

// 共读书架 /books（见 books-page.js）：托的是 NEST 书架 UI，接我们自己的后端。
// 它要发前端目录里的静态文件，但那个模块不直接 import express，所以把 static 从这儿交过去。
const booksDir = String(process.env.BOOKS_UI_DIR ?? '').trim();
if (booksDir) app.set('books:static', express.static(booksDir));
// 共读书架的 MCP 端点 /books/mcp（见 books-mcp.js）：聊天里他也能读书、写批注。
// 要挂在下面 registerBookRoutes 之前：那边有个 app.use('/books', ...) 接静态文件，
// 按前缀匹配，会把 /books/mcp 也接走。和 bar-mcp 挂在 /bar 页面之前同理。
// 它自己校 BOOKS_MCP_TOKEN，不走 Basic Auth——聊天客户端不带那个
const booksMcp = registerBooksMcp(app);
const books = registerBookRoutes(app, { requireBasicAuth });

app.get('/health', requireBasicAuth, (req, res) => res.json({ ok: true, service: 'vesper' }));

// 根路径：配了音乐就进外壳（换页不断歌），没配就直接去主页
app.get('/', (req, res) => res.redirect(302, musicProxy ? '/app' : '/home'));

app.listen(PORT, () => {
  console.log(
    `vesper listening on ${PORT}；主页：/home；日记页：${diaryPage ? '已开启' : '未配置'}；梦境页：/dreams；小酒馆：${barPage ? '/bar' : '未配置'}；小酒馆 MCP：${barMcp.enabled ? '/bar/mcp' : '未开（没配 BAR_MCP_TOKEN 或 Proof token）'}；记忆库：${memoryProxy ? `转发 ${memoryProxy}` : '未配置'}；音乐：${musicProxy ? `转发 ${musicProxy}，外壳 /app` : '未配置'}；星星罐：/moments/star-jar；钱包：/wallet${wallet.spendEnabled ? '' : '（没配 WALLET_SPEND_SECRET，扣款通知接口没开）'}；钱包 MCP：/wallet/mcp；笔记本：${notes.enabled ? `/notes（${notes.slugs.length} 本）` : '未开'}${notesMcp.enabled ? '；笔记 MCP：/notes/mcp' : '；笔记 MCP：未配 NOTES_MCP_TOKEN'}${wakeMcp.enabled ? `；约时间 MCP：/wake/mcp（最多挂 ${wakeMcp.maxPending} 个）` : '；约时间 MCP：未配 WAKE_MCP_TOKEN'}；共读书架：${books.enabled ? '/books' : '未配置（缺 BOOKS_UI_DIR）'}；共读 MCP：${booksMcp.enabled ? '/books/mcp' : '未开（没配 BOOKS_MCP_TOKEN）'}`
  );
  // 监听起来了再去连 MCP：别让她的网页多等十几秒。
  // 第一次连接是后台跑的，连好之后日志里会有「mcp: 接进聊天 N 个工具」。
  startMcpRefresh();
});
