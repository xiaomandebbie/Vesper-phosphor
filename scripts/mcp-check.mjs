// 验收探针（12-10）：不经过网页，直接看「接进聊天」这一层对不对。
// 用法（服务器上）：cd /root/vesper-phosphor && node --env-file=.env scripts/mcp-check.mjs
import { refreshMcpTools, mcpPromptLines, mcpServers, runMcpTool } from '../src/mcp-tools.js';

const n = await refreshMcpTools();
console.log(`\n== 工具数 ==\n${n}`);
console.log(`\n== 服务 ==\n${mcpServers().map((s) => `${s.name}:${s.tools}`).join('  ')}`);

const block = mcpPromptLines();
console.log(`\n== 提示词那段 ==\n字数 ${block.length}，行数 ${block.split('\n').length}`);
console.log(block.split('\n').slice(0, 8).join('\n'));

console.log('\n== 真调一个只读工具 ==');
const out = await runMcpTool('mcp__garden__garden_state', {});
console.log(String(out).slice(0, 300));

console.log('\n== 台灯（只读：看一眼状态）==');
console.log(String(await runMcpTool('mcp__light__light_status', {})).slice(0, 300));

console.log('\n== 关掉的服务器还认不认 ==');
const off = await runMcpTool('mcp__ombre-brain__breath_search', { query: '铁剑' });
console.log(String(off).slice(0, 200));

process.exit(0);
