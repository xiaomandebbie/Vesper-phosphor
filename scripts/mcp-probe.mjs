// 临时探针：在 vesper 进程之外单独连一次 MCP，看能不能拿到工具列表。
// 用法（服务器上）：cd /root/vesper-phosphor && node --env-file=.env scripts/mcp-probe.mjs
import { connectAll, listAllTools } from '../src/mcp-manager.js';

const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);

step('connecting...');
await connectAll();
step('connectAll done');

const tools = await listAllTools();
step(`listAllTools done: ${tools.length} tools`);

const byServer = new Map();
for (const t of tools) {
  if (!byServer.has(t._server)) byServer.set(t._server, []);
  byServer.get(t._server).push(t.name);
}
for (const [s, names] of byServer) console.log(`  ${s}: ${names.length} -> ${names.slice(0, 6).join(', ')}`);

// connectAll 打日志到 stdout；这里再确认一次进程能正常退出
process.exit(0);
