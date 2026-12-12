import db from '../src/state.js';
const rows = db.prepare("SELECT wake_at, note FROM pending_wake WHERE wake_at >= ? ORDER BY wake_at").all(Date.now() - 7 * 24 * 3600 * 1000);
const circle = rows.filter((r) => /^\s*\[Leto·朋友圈\]/.test(String(r.note || '')));
console.log(`7 天里 [Leto·朋友圈] 唤醒：${circle.length} 次\n`);
const byMoment = new Map();
for (const r of circle) {
  const t = new Date(r.wake_at).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  const id = (String(r.note).match(/mmt_[A-Z0-9]+/) || ['?'])[0];
  const first = String(r.note).split('\n')[0].slice(0, 80);
  if (!byMoment.has(id)) byMoment.set(id, []);
  byMoment.get(id).push(`${t}  ${first}`);
}
for (const [id, list] of [...byMoment].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`\n${id}  ×${list.length}`);
  for (const l of list.slice(0, 8)) console.log('   ' + l);
}
process.exit(0);
