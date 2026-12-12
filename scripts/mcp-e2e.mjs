// 验收探针 4（12-10）：从「提示词」到「解标签」到「真调」整条走一遍，不惊动模型。
// 用法（服务器上）：cd /root/vesper-phosphor && node --env-file=.env scripts/mcp-e2e.mjs
import { refreshMcpTools } from '../src/mcp-tools.js';
import { toolPrompt, parseCall, runTool, callLabel } from '../src/memory-tools.js';

await refreshMcpTools();

const prompt = toolPrompt();
console.log(`== system 那段 ==\n字数 ${prompt.length}`);
console.log('   有 mcp__ 吗：', prompt.includes('mcp__'));
console.log('   有 leto 那一段吗：', prompt.includes('mcp__leto__'));
console.log('   有 ombre-brain 吗：', prompt.includes('mcp__ombre-brain__'));
const mcpPart = prompt.split('\n').filter((l) => l.includes('mcp__')).length;
console.log('   提示词里工具名字的行数：', mcpPart);

// 他大概会这么写
const said = `我看一眼花园。<aru-tool name="mcp__garden__garden_state"></aru-tool>`;
const call = parseCall(said);
console.log('\n== 解标签 ==\n', JSON.stringify(call && { name: call.name, args: call.args, unknown: call.unknown }));
console.log('   卡片标题：', callLabel(call));

const out = await runTool(call);
console.log('\n== 跑一次 ==\n', String(out).slice(0, 220));

// 写错名字
const bad = parseCall('<aru-tool name="mcp__garden__no_such_tool"></aru-tool>');
console.log('\n== 名字写错 ==\n', JSON.stringify(bad && { name: bad.name, unknown: bad.unknown }));
console.log('   ', String(await runTool(bad)).slice(0, 120));

process.exit(0);
