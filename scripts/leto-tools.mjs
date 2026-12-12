import { connectAll, listToolsOf } from '../src/mcp-manager.js';
await connectAll();
const tools = await listToolsOf('leto');
const names = tools.map((t) => t.name);
console.log('leto 工具里带 comment / moment / reply 的：');
for (const n of names) if (/comment|moment|reply/i.test(n)) console.log('  ' + n);
process.exit(0);
