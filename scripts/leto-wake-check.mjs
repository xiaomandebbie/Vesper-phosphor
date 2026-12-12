// 看今天 Leto 相关的行动卡：他到底对哪条动态做了什么。
// 用法（服务器上）：cd /root/vesper-phosphor && node --env-file=.env scripts/leto-wake-check.mjs
import db from '../src/state.js';

const since = Date.now() - 30 * 60 * 60 * 1000;
const rows = db
  .prepare("SELECT id, ts, content, detail FROM moments WHERE kind='activity' AND ts >= ? ORDER BY ts DESC")
  .all(since);

const leto = rows.filter((r) => /Leto|小岛|朋友圈|动态/i.test(String(r.content)));
for (const r of leto) {
  const t = new Date(r.ts).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  console.log(`${t}  ${String(r.content).replace(/\n/g, ' | ')}`);
  const d = String(r.detail || '').replace(/\n/g, ' | ').slice(0, 160);
  if (d) console.log(`           detail: ${d}`);
}
console.log(`\n共 ${leto.length} 张 Leto 卡 / 今日全部 ${rows.length} 张`);
process.exit(0);
