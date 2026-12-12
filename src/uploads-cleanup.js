// 图片定时清理（12-09 小满）：超过 N 天的原图删掉，
// 但**消息留在原位**，把 ![](...) 换成一句话说明，时间和上下文都不乱。
import fs from 'node:fs';
import path from 'node:path';
import db from './state.js';
import { getDescr } from './upload-desc.js';

const KEEP_DAYS = Number(process.env.UPLOAD_KEEP_DAYS || 90);

export function cleanupUploads({ dry = false } = {}) {
  const dir = path.join(process.cwd(), 'data', 'uploads');
  if (!fs.existsSync(dir)) return { ok: true, removed: 0, rewritten: 0 };

  const cutoff = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
  const files = fs.readdirSync(dir);
  let removed = 0;
  let rewritten = 0;

  const expired = [];
  for (const name of files) {
    const full = path.join(dir, name);
    try {
      if (fs.statSync(full).mtimeMs < cutoff) expired.push(name);
    } catch {}
  }
  if (!expired.length) return { ok: true, removed: 0, rewritten: 0 };

  const pick = db.prepare(
    "SELECT id, ts, content FROM conversation_log WHERE content LIKE '%/chat/uploads/%'"
  );
  const setContent = db.prepare('UPDATE conversation_log SET content = ? WHERE id = ?');

  const rows = pick.all();
  for (const row of rows) {
    let text = String(row.content || '');
    let touched = false;
    for (const name of expired) {
      const re = new RegExp('!\\[[^\\]]*\\]\\(/chat/uploads/' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\)', 'g');
      if (re.test(text)) {
        const when = new Date(Number(row.ts)).toLocaleString('zh-CN', { hour12: false });
        // 有画面说明就用它（12-09 小满：留下的那句要描述内容）
        const said = getDescr(name);
        const note = said
          ? `（图片：${said} · 原图已按 ${KEEP_DAYS} 天清理）`
          : `（${when} 发过一张图，原图已按 ${KEEP_DAYS} 天清理）`;
        text = text.replace(re, note);
        touched = true;
      }
    }
    if (touched) {
      if (!dry) setContent.run(text, row.id);
      rewritten += 1;
    }
  }

  if (!dry) {
    for (const name of expired) {
      try {
        fs.unlinkSync(path.join(dir, name));
        removed += 1;
      } catch {}
    }
  }
  return { ok: true, removed, rewritten, days: KEEP_DAYS, dry };
}
