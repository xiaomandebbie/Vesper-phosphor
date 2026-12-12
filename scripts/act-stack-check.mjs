// 看今天的行动卡各自被分到哪个「服务器」——没被认出来的（other）就是不会叠成一摞的那类。
// 用法（服务器上）：cd /root/vesper-phosphor && node --env-file=.env scripts/act-stack-check.mjs
import db from '../src/state.js';
import { serverOf } from '../src/home-activity.js';

const rows = db
  .prepare("SELECT id, ts, content FROM moments WHERE kind='activity' AND ts >= ? ORDER BY ts DESC, id DESC LIMIT 80")
  .all(Date.now() - 36 * 60 * 60 * 1000);

const buckets = new Map();
for (const r of rows) {
  const s = serverOf(r.content);
  const line = String(r.content).replace(/\n/g, ' | ').slice(0, 70);
  const t = new Date(r.ts).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }).slice(5, 16);
  if (!buckets.has(s.key)) buckets.set(s.key, []);
  buckets.get(s.key).push(`${t}  ${line}`);
}

for (const [key, list] of [...buckets].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`\n=== ${key}（${list.length} 张）===`);
  for (const l of list.slice(0, 6)) console.log('  ' + l);
}

const other = rows.filter((r) => serverOf(r.content).key === 'other');
console.log(`\nother 一共 ${other.length} 张 / 全部 ${rows.length} 张`);
process.exit(0);
