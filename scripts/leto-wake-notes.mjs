import db from '../src/state.js';
const rows = db.prepare("SELECT wake_at, note FROM pending_wake WHERE wake_at >= ? ORDER BY wake_at").all(Date.now() - 12 * 3600 * 1000);
for (const r of rows) {
  const note = String(r.note || '');
  if (!/^\[Leto·(小岛私聊|小岛|朋友圈)\]/.test(note.trim())) continue;
  const t = new Date(r.wake_at).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  console.log(`\n--- ${t} ---`);
  console.log(note.split('\n').slice(0, 4).join('\n').slice(0, 260));
}
process.exit(0);
