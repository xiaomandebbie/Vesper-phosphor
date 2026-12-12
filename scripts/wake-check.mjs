// 浠婂ぉ鐨勭簿纭敜閱掗兘鏈夊摢浜涖€乶ote 鍐欎簡浠€涔堚€斺€旂湅鏄笉鏄悓涓€鏉″姩闈欒鍙嶅鎶曡繘鏉ャ€?// 鐢ㄦ硶锛堟湇鍔″櫒涓婏級锛歝d /root/vesper-phosphor && node --env-file=.env scripts/wake-check.mjs
import db from '../src/state.js';

let rows = [];
for (const sql of [
  "SELECT id, wake_at, note, status FROM pending_wake WHERE wake_at >= ? ORDER BY wake_at",
  "SELECT id, wake_at, note, status FROM pending_wake WHERE wake_at >= ? ORDER BY wake_at",
]) {
  try {
    rows = db.prepare(sql).all(Date.now() - 30 * 60 * 60 * 1000);
    break;
  } catch {}
}

console.log(`鍏?${rows.length} 娆″敜閱抃n`);
for (const r of rows) {
  const t = new Date(r.wake_at).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  const note = String(r.note ?? '').split('\n')[0].slice(0, 110);
  console.log(`${t}  [${r.status}]  ${note}`);
}
const byNote = new Map();
for (const r of rows) {
  const k = String(r.note ?? '').split('\n')[0].slice(0, 60);
  byNote.set(k, (byNote.get(k) ?? 0) + 1);
}
console.log('\n閲嶅鐨勶細');
for (const [k, n] of byNote) if (n > 1) console.log(`  脳${n}  ${k}`);
process.exit(0);

