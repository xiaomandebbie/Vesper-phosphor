// 看一眼提示词里台灯那一段长什么样。
// 用法（服务器上）：cd /root/vesper-phosphor && node --env-file=.env scripts/mcp-prompt-light.mjs
import { refreshMcpTools, mcpPromptLines } from '../src/mcp-tools.js';

await refreshMcpTools();
const block = mcpPromptLines();
console.log(block.split('\n').filter((l) => l.includes('light')).join('\n'));
process.exit(0);
