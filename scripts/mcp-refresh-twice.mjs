// 12-10：确认「反复刷新」是安全的（每 30 分钟刷一次，不能每次都新开一整套连接）。
// 用法（服务器上）：cd /root/vesper-phosphor && node --env-file=.env scripts/mcp-refresh-twice.mjs
import { refreshMcpTools, mcpToolCount, mcpServers } from '../src/mcp-tools.js';

const t1 = Date.now();
const a = await refreshMcpTools();
console.log(`第一次：${a} 个，${((Date.now() - t1) / 1000).toFixed(1)}s`);

const t2 = Date.now();
const b = await refreshMcpTools();
console.log(`第二次：${b} 个，${((Date.now() - t2) / 1000).toFixed(1)}s`);
console.log(`缓存里：${mcpToolCount()} 个，服务 ${mcpServers().length} 个`);
console.log(a === b ? '两次一样，幂等 OK' : '两次不一样，看看上面的日志');
process.exit(0);
