// 聊天的后端：现在是晨暮星自己。
//
// 小满 2026-11-05：「把 relay 什么的去掉，不用人家那一套了」
// 「我可以把这个线路直接接到聊天模型吗 之前的聊天其他全部不要，
// 只要他们共用上游」
//
// ── 换成了什么 ──
//
// 以前：浏览器 → 晨暮星 → Tidal_Echo 的 relay → api_loop（他的身体在那边）
// 现在：浏览器 → 晨暮星 → 自己的网关 aru-chat 线路 → 供应商
//
// 所以网页聊天和 Aru 里那个 aru-chat 走的是同一条线路：她在
// 「模型 · 连接 · 通知」里改「聊天」那一组，两边一起换。
// 回话怎么问上游见 chat-bus.js。
//
// ── 历史从哪里来 ──
//
// 不再问别人的库，读 conversation_log——网关每轮追写的那本账。
// Aru 里说的话和网页上说的话都在里面，所以两边看到的是同一段关系。
// 这也是她要的「让他们读取的上下文一样」。
//
// ── 按窗取（2026-11-05）──
//
// 小满：「开了新窗相当于一次分割，之前的内容包括聊天和动作都在之前的窗，
// 新的动作和新的聊天记录就在新的窗」。
//
// 所以 history 收一个 ?window=<id>：按那个窗的时间段取（见 chat-windows.js）。
// 不带这个参数就还是全部——旧的存档和别处调用不会因为这次改动坏掉。
//
// 攒着的话同理：它们还没递出去，所以只属于最新那个窗。
// 翻老窗时不该看到那几条半透的泡泡，那是「现在」的事。
//
// 前端一个字没改路由名和帧形状：沿用原来那套
// （chat-page.js 的 onFrame 认 reply_delta / typing，msgTs 认 ts）。
//
// ── 路由 ──
//   GET  /chat/api/history?window=   ← conversation_log（+ 归档）
//   GET  /chat/api/stream (SSE)      ← 本进程自己推
//   POST /chat/api/send              → 落本地队列（不立刻惊动他）
//   POST /chat/api/flush             → 合成一条递给网关（点「让他读」）
//   GET  /chat/api/pending?window=   → 还攒着几条
//   POST /chat/api/pending/:id/edit | drop
//
// 读不到 GATEWAY_API_KEY 就整个不挂，/chat 页退回原来的样子（输入框发不出去）。
// 不装作能用：那把 key 就在本机 .env 里，和网关读的是同一个。
import db, { getRecentConversation, addConversationMessage } from './state.js';
import express from 'express';
import { execFileSync } from 'node:child_process';
import { describeUpload } from './upload-desc.js';
import fs from 'node:fs';
import path from 'node:path';
import { recordFeedback } from './memory-vectors.js';
import { setToolOmitted } from './memory-tools.js';
// 12-10：+ 菜单那份 MCP 名单用真名字（见下面 /chat/api/mcp 的注释）。
import { mcpServers } from './mcp-tools.js';
import { listWindows, listWindowMessages } from './chat-windows.js';
import { attachTraces } from './chat-trace.js';
import {
  gatewayKey,
  addClient,
  clientCount,
  emit,
} from './chat-bus.js';
import {
  addPending,
  listPending,
  pendingCount,
  flushPending,
  dropPending,
  editPending,
} from './chat-queue.js';

const USER_NAME = process.env.USER_DISPLAY_NAME || 'user';
const AI_NAME = process.env.AI_DISPLAY_NAME || 'assistant';

// 往回给前端多少条。前端自己只画最后 80 条，
// 但 seen 要标全部，所以这边给得比 80 多。
const HISTORY_LIMIT = 200;

// conversation_log 的一行 → 前端认的消息形状。
//
// from: 'human' 是她说的，其余算他说的（见 chat-page.js 的 paint）。
// id 只用于前端去重，所以用 ts 加下标拼一个稳定的——
// 不依赖 conversation_log 有没有自增主键。
function toMessage(row, i) {
  return {
    id: `log-${row.ts}-${i}`,
    from: row.speaker === USER_NAME ? 'human' : 'ai',
    text: String(row.content ?? '').trim(),
    ts: row.ts,
    kind: 'reply',
  };
}

// 这个窗是最新的那个吗。攒着的话只属于最新的窗。
function isNewest(wid) {
  if (!Number.isInteger(wid) || wid <= 0) return true;
  try {
    const list = listWindows();
    return !list.length || list[0].id === wid;
  } catch {
    return true;
  }
}

function askedWindow(req) {
  const n = Number(req.query?.window);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// MCP 开关：记在 meta 里（关掉的服务器，接工具时跳过）
// 用 ffmpeg 压图：长边 1280、jpeg 质量 4。压不动就返回 false，调用方存原图。
function compressImage(src, out) {
  try {
    execFileSync(
      process.env.FFMPEG_BIN || '/usr/bin/ffmpeg',
      ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-vf', "scale='min(1280,iw)':-2", '-frames:v', '1', '-update', '1', '-q:v', '4', out],
      { timeout: 20000 }
    );
    return fs.existsSync(out) && fs.statSync(out).size > 0;
  } catch (err) {
    console.error('chat: 压图失败', err.message);
    return false;
  }
}
export function isMcpOff(name) {
  try {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(`mcp_off_${name}`);
    return row?.value === '1';
  } catch {
    return false;
  }
}

export function setMcpOff(name, off) {
  try {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
      .run(`mcp_off_${String(name)}`, off ? '1' : '0');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
export function registerEchoRelay(app, { requireBasicAuth }) {
  if (!gatewayKey()) {
    console.log('chat: 读不到 GATEWAY_API_KEY，聊天没接上');
    return { enabled: false };
  }

  // 历史：从早到晚，和前端的期待一致（它自己截最后几条）。
  // 带 ?window= 就只给那个窗那段时间的；不带就是全部。
  app.get('/chat/api/history', requireBasicAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      // 带 ?at=<ts>：从「打开来源对话」跳进来，要那条附近的，不是最后八十条。
      const at = Number(String(req.query.at || '').trim());
      if (Number.isFinite(at) && at > 0) {
        const pick = (sql, args) => {
          try {
            return db.prepare(sql).all(...args);
          } catch {
            return [];
          }
        };
        const cols = 'ts, speaker, content, source';
        const before = [
          ...pick(`SELECT ${cols} FROM conversation_log WHERE ts < ? ORDER BY ts DESC LIMIT 20`, [at]),
          ...pick(`SELECT ${cols} FROM conversation_archive WHERE ts < ? ORDER BY ts DESC LIMIT 20`, [at]),
        ]
          .sort((a, b) => b.ts - a.ts)
          .slice(0, 20)
          .reverse();
        const selfRow =
          pick(`SELECT ${cols} FROM conversation_log WHERE ts = ? LIMIT 1`, [at])[0] ||
          pick(`SELECT ${cols} FROM conversation_archive WHERE ts = ? LIMIT 1`, [at])[0];
        const after = [
          ...pick(`SELECT ${cols} FROM conversation_log WHERE ts > ? ORDER BY ts ASC LIMIT 20`, [at]),
          ...pick(`SELECT ${cols} FROM conversation_archive WHERE ts > ? ORDER BY ts ASC LIMIT 20`, [at]),
        ]
          .sort((a, b) => a.ts - b.ts)
          .slice(0, 20);
        const rows = [...before, ...(selfRow ? [selfRow] : []), ...after]
          .map(toMessage)
          .filter((m) => m.text);
        return res.json({ messages: attachTraces(rows) });
      }

      const wid = askedWindow(req);
      // 往上翻：带 before=<ts> 就只取这个窗里更早的那一段（见 listWindowMessages）
      const beforeTs = Number(String(req.query.before || '').trim()) || 0;
      if (wid) {
        const scoped = listWindowMessages(wid, HISTORY_LIMIT, beforeTs);
        // null = 没这个窗（比如刚被删了），那就退回全部，不给一个空页
        if (scoped) return res.json({ messages: attachTraces(scoped) });
      }
      const rows = getRecentConversation(HISTORY_LIMIT);
      res.json({ messages: attachTraces(rows.map(toMessage).filter((m) => m.text)) });
    } catch (err) {
      console.error('chat: 取历史失败', err.message);
      res.status(500).json({ error: 'history failed' });
    }
  });

  // 发出去的话先落本地队列，不立刻惊动他（见 chat-queue.js）。
  // 小满要的是「可以逐条发，发完再点一次让允朔读；也可以不点，
  // 等他下次醒来读」。
  // 召回反馈：面板上点「有用/不相关/少提/已过时」，记下来，下次召回按它筛。
  // 认的是正文前 60 字，不用传 id（见 memory-vectors.recordFeedback）。
  app.post('/chat/api/memory-feedback', requireBasicAuth, (req, res) => {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const out = recordFeedback(body.text, body.action);
      res.json(out);
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  // 前端报错上报：她那边白屏/不刷新时，日志里能看到具体的异常。
  // 「下轮不发给模型」：把某个工具的返回从上下文里摘掉（面板上那个开关）
  // 删一条消息：库里、归档里、这一轮的痕迹里都清掉（12-09 小满：要删干净）
  // ── 聊天里发图片 / 文件 ──
  // 直接收二进制（octet-stream），文件名放 query。存在 data/uploads，靠 /chat/uploads 读。
  app.post(
    '/chat/api/upload',
    requireBasicAuth,
    express.raw({ type: 'application/octet-stream', limit: '40mb' }),
    (req, res) => {
      try {
        const buf = Buffer.isBuffer(req.body) ? req.body : null;
        if (!buf || !buf.length) return res.status(400).json({ ok: false, error: '没收到文件' });
        const raw = String(req.query.name || 'file');
        const isImg = /\.(jpe?g|png|webp|gif)$/i.test(raw) || /^image\//.test(String(req.headers['x-file-type'] || ''));
        const dir = path.join(process.cwd(), 'data', 'uploads');
        fs.mkdirSync(dir, { recursive: true });
        const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        // 图片一律转成 jpg 并压到长边 1280：原图动辄一两兆，压完一两百 K
        // （12-09 小满：自动压缩 + 定时清理）
        if (isImg) {
          const tmp = path.join(dir, `${stamp}.src`);
          const out = path.join(dir, `${stamp}.jpg`);
          fs.writeFileSync(tmp, buf);
          const ok = compressImage(tmp, out);
          try { fs.unlinkSync(tmp); } catch {}
          if (ok) {
            const size = fs.statSync(out).size;
            console.log(`chat: 上传 ${raw} → /chat/uploads/${stamp}.jpg（${Math.round(buf.length / 1024)} KB → ${Math.round(size / 1024)} KB）`);
            // 顺手让模型看一眼，存一句画面说明（清理时用它换掉图片）
            describeUpload(`${stamp}.jpg`).catch(() => {});
            return res.json({ ok: true, url: `/chat/uploads/${stamp}.jpg`, bytes: size, original: buf.length });
          }
          fs.writeFileSync(out, buf);
          return res.json({ ok: true, url: `/chat/uploads/${stamp}.jpg`, bytes: buf.length });
        }
        const ext = (raw.match(/\.[a-z0-9]{1,8}$/i) || [''])[0].toLowerCase();
        const name = `${stamp}${ext}`;
        fs.writeFileSync(path.join(dir, name), buf);
        const url = `/chat/uploads/${name}`;
        console.log(`chat: 上传 ${raw} → ${url}（${Math.round(buf.length / 1024)} KB）`);
        res.json({ ok: true, url, bytes: buf.length });
      } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
      }
    }
  );

  app.get('/chat/uploads/:name', requireBasicAuth, (req, res) => {
    const name = String(req.params.name || '').replace(/[^\w.-]/g, '');
    const file = path.join(process.cwd(), 'data', 'uploads', name);
    if (!fs.existsSync(file)) return res.status(404).end();
    res.sendFile(file);
  });

  // ── MCP 开关（和笔记本那个一样，先记下来，接工具的时候按它过滤）──
  //
  // 12-10：名单改成以「真的连上的服务」为准。原来是从 .env 变量名反推的：
  // OMBRE_BRAIN_URL 会推成 ombre_brain，而真正连上的服务名是 ombre-brain——
  // 两边对不上，那个开关关不掉任何东西。现在 mcp-tools 缓存里存的就是真名。
  // 一个都没连上时（刚启动、或者 MCP 全挂了）退回按 .env 列，至少看得出配了哪些。
  app.get('/chat/api/mcp', requireBasicAuth, (req, res) => {
    let names = mcpServers().map((s) => s.name);
    if (!names.length) {
      const fromEnv = new Set();
      for (const k of Object.keys(process.env)) {
        const m = /^([A-Z0-9]+)_MCP_URL$/.exec(k);
        if (m && String(process.env[k] || '').trim()) fromEnv.add(m[1].toLowerCase());
      }
      names = [...fromEnv];
    }
    const out = [...new Set(names)].sort().map((n) => ({ name: n, on: !isMcpOff(n) }));
    res.json({ ok: true, servers: out });
  });

  app.post('/chat/api/mcp-toggle', requireBasicAuth, (req, res) => {
    try {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      res.json(setMcpOff(b.name, !b.on));
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });
  app.post('/chat/api/delete-message', requireBasicAuth, (req, res) => {
    try {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const ts = Number(b.ts);
      if (!Number.isFinite(ts) || ts <= 0) return res.status(400).json({ ok: false, error: 'ts' });
      let n = 0;
      try {
        // 先从待递队列里清：这条如果还攒着没递，光删库没用，下一轮它还会被递上去
        let text = '';
        try {
          const row = db.prepare('SELECT content FROM conversation_log WHERE ts = ? LIMIT 1').get(ts);
          text = String(row?.content ?? '');
        } catch {}
        if (text) {
          try {
            for (const p of db.prepare('SELECT id, text FROM chat_pending WHERE sent_at IS NULL').all()) {
              const pt = String(p.text ?? '').trim();
              if (pt && text.includes(pt)) {
                db.prepare('DELETE FROM chat_pending WHERE id = ?').run(p.id);
                n += 1;
              }
            }
          } catch {}
        }
        n += db.prepare('DELETE FROM conversation_log WHERE ts = ?').run(ts).changes;
        n += db.prepare('DELETE FROM conversation_archive WHERE ts = ?').run(ts).changes;
        db.prepare('DELETE FROM chat_trace WHERE ts = ?').run(ts);
      } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
      }
      console.log(`chat: 删掉一条消息 ts=${ts}（${n} 行）`);
      res.json({ ok: true, removed: n });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });
  app.post('/chat/api/tool-omit', requireBasicAuth, (req, res) => {
    try {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      res.json(setToolOmitted(b.name, Boolean(b.omitted)));
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });
  app.post('/chat/api/client-error', requireBasicAuth, (req, res) => {
    try {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      console.error('chat 前端报错:', b.msg || '', '|', b.src || '', '|', String(b.stack || '').slice(0, 800));
    } catch {}
    res.json({ ok: true });
  });
  app.post('/chat/api/send', requireBasicAuth, (req, res) => {
    const text = String(req.body?.text ?? '').trim();
    if (!text) return res.status(400).json({ error: 'text required' });
    const wid = Number(req.body?.window_id);
    try {
      const id = addPending(text, Number.isInteger(wid) ? wid : null);
      return res.json({ id, pending: pendingCount() });
    } catch (err) {
      console.error('chat: 存不下这条话', err.message);
      return res.status(500).json({ error: 'queue failed' });
    }
  });

  // 点「让他读」：合成一条递给网关，他当场回。
  // 正文通过 SSE 边生边推（chat-bus 那边 emit），所以这里只回计数。
  app.post('/chat/api/flush', requireBasicAuth, async (req, res) => {
    try {
      const r = await flushPending();
      // reply 不必回给前端：它已经从 SSE 收到了，再给一份会画两遍
      const { reply, ...rest } = r;
      res.json(rest);
    } catch (err) {
      console.error('chat: 递攒着的话失败', err.message);
      res.status(502).json({ error: err.message });
    }
  });

  // 攒着的话只属于最新那个窗：它们还没递出去，是「现在」的事。
  // 翻老窗时返回空，不该在当时那一摹里冲进几条半透的泡泡。
  app.get('/chat/api/pending', requireBasicAuth, (req, res) => {
    const wid = askedWindow(req);
    if (wid && !isNewest(wid)) return res.json({ pending: [] });
    res.json({ pending: listPending() });
  });

  // 攒着的还能改正文。已经递出去的改不了——chat-queue 那边带了 sent = 0。
  app.post('/chat/api/pending/:id/edit', requireBasicAuth, (req, res) => {
    const text = String(req.body?.text ?? '').trim();
    if (!text) return res.status(400).json({ error: 'text required' });
    const ok = editPending(Number(req.params.id), text);
    res.json({ edited: ok });
  });

  app.post('/chat/api/pending/:id/drop', requireBasicAuth, (req, res) => {
    res.json({ dropped: dropPending(Number(req.params.id)), pending: pendingCount() });
  });

  // SSE：以前是转发 relay 的流，现在回话就在本进程里，自己推。
  //
  // 注意正文落库不靠这条连接：那是网关干的。所以没人开着页面也不丢话，
  // 多个标签页同时开着就都收得到。
  app.get('/chat/api/stream', requireBasicAuth, (req, res) => {
    res.status(200);
    res.set('content-type', 'text/event-stream; charset=utf-8');
    res.set('cache-control', 'no-cache, no-transform');
    res.set('connection', 'keep-alive');
    res.set('x-accel-buffering', 'no');
    if (res.flushHeaders) res.flushHeaders();

    // 先发一帧，打通代理和浏览器之间的缓冲
    res.write('data: {"type":"ping"}\n\n');

    const remove = addClient(res);

    // 间歇心跳：不发的话 nginx 默认 60 秒就把这条连接切了
    const beat = setInterval(() => {
      try {
        res.write('data: {"type":"ping"}\n\n');
      } catch {
        clearInterval(beat);
        remove();
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(beat);
      remove();
    });
  });

  console.log('chat: 接自己的网关（线路 ' + (process.env.CHAT_ROUTE_NAME || 'aru-chat') + '），发出去先攒着');
  return { enabled: true, clients: clientCount };
}

// 唤醒时回一句。这条会出现在网页聊天里，和他当场回的那种一模一样。
//
// 小满 10-30：「唤醒是晨暮星吧，应该改法和动态我的留言一样」。
// 以前走 relay 的 /channel/out，现在直接推给打开着的页面。
//
// 注意：这句话是 phosphor 自己想好的（他做决定那一轮的输出），
// 不再经过一次模型，所以不走 askUpstream。
// 账本由这里自己记（小满 2026-11-29）：以前以为 decide 记过了，其实没有。
export async function replyToChat(text) {
  const t = String(text ?? '').trim();
  if (!t) return { ok: false, status: 0, body: 'empty' };

  // 以前这里什么都没写，注释还说“已经被 decide 记过了”——没人记。
  // 现在推给她之前先落账本，不然下次醒来读不到自己说过这句。
  try {
    addConversationMessage(AI_NAME, t, 'heartbeat/chat');
  } catch (err) {
    console.error('chat: 这句话没记进 conversation_log', err.message);
  }
  try {
    const streamId = `wake-${Date.now()}`;
    emit({ type: 'reply_delta', stream_id: streamId, text: t });
    emit({ type: 'reply_delta', stream_id: streamId, done: true, final_text: t });
    return { ok: true, status: 200, body: 'pushed' };
  } catch (err) {
    return { ok: false, status: 0, body: err.message };
  }
}
