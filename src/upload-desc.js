// 上传的图存一句“画面说明”（12-09 小满：清理时留下的那句要描述内容，不是“发过一张图”）。
//
// 图刚传上来就让模型看一遍，要一句话；存进 upload_meta。
// 清理的时候拿这句话换掉消息里的 ![](...)，位置和时间都不动。
import fs from 'node:fs';
import path from 'node:path';
import db from './state.js';

db.exec(`
CREATE TABLE IF NOT EXISTS upload_meta (
  name TEXT PRIMARY KEY,
  descr TEXT,
  created_at INTEGER NOT NULL
);
`);

const GATEWAY = String(process.env.VESPER_GATEWAY_URL || 'http://127.0.0.1:3002').replace(/\/+$/, '');
const ROUTE = String(process.env.CHAT_ROUTE_NAME || 'aru-chat');

const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };

export function getDescr(name) {
  try {
    const row = db.prepare('SELECT descr FROM upload_meta WHERE name = ?').get(String(name));
    return row?.descr ? String(row.descr) : '';
  } catch {
    return '';
  }
}

export function saveDescr(name, descr) {
  try {
    db.prepare('INSERT OR REPLACE INTO upload_meta (name, descr, created_at) VALUES (?, ?, ?)')
      .run(String(name), String(descr || ''), Date.now());
  } catch {}
}

// 让模型看一眼，写一句话。失败就算了，不影响发图。
export async function describeUpload(fileName) {
  const key = String(process.env.GATEWAY_API_KEY || '').trim();
  if (!key) return '';
  const file = path.join(process.cwd(), 'data', 'uploads', fileName);
  if (!fs.existsSync(file)) return '';
  const ext = (path.extname(file) || '.jpg').slice(1).toLowerCase();
  const mime = MIME[ext] || 'image/jpeg';
  let b64;
  try {
    b64 = fs.readFileSync(file).toString('base64');
  } catch {
    return '';
  }
  const body = {
    model: ROUTE,
    stream: false,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '用一句中文说这张图里有什么（25 字以内，只描述画面，不加评论、不写"这张图"）。',
          },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } },
        ],
      },
    ],
  };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    const res = await fetch(`${GATEWAY}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return '';
    const data = await res.json();
    const text = String(data?.choices?.[0]?.message?.content ?? '').trim();
    if (text) saveDescr(fileName, text.slice(0, 120));
    return text.slice(0, 120);
  } catch {
    return '';
  }
}
