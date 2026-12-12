// 验收探针 3（12-10）：+ 菜单那条开关的整条链路，按前端真实语义走。
// 前端点一下发的是「我想要的新状态」：{name, on:true}=打开，{name, on:false}=关掉。
// 用法（服务器上）：cd /root/vesper-phosphor && node --env-file=.env scripts/mcp-toggle-check.mjs
const base = 'http://127.0.0.1:3001';
const auth =
  'Basic ' +
  Buffer.from(`${process.env.VESPER_BASIC_USER}:${process.env.VESPER_BASIC_PASS}`).toString('base64');

const get = async (p) => {
  const r = await fetch(base + p, { headers: { authorization: auth } });
  return { status: r.status, text: await r.text() };
};
const post = async (p, body) => {
  const r = await fetch(base + p, {
    method: 'POST',
    headers: { authorization: auth, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, text: await r.text() };
};
const stateOf = async (name) => {
  const r = await get('/chat/api/mcp');
  const d = JSON.parse(r.text);
  return (d.servers || []).find((s) => s.name === name);
};

console.log('== 现在 ombre-brain ==', JSON.stringify(await stateOf('ombre-brain')));

await post('/chat/api/mcp-toggle', { name: 'ombre-brain', on: true });
console.log('== 打开后 ==', JSON.stringify(await stateOf('ombre-brain')));

await post('/chat/api/mcp-toggle', { name: 'ombre-brain', on: false });
console.log('== 关掉后 ==', JSON.stringify(await stateOf('ombre-brain')));

const m = await import('../src/mcp-tools.js');
await m.refreshMcpTools();
const block = m.mcpPromptLines();
console.log(`\n== 关掉之后的提示词 ==\n行数 ${block.split('\n').length}，里面还有 ombre-brain 吗：${block.includes('ombre-brain')}`);
console.log(`== 硬调被关掉的工具 ==\n${String(await m.runMcpTool('mcp__ombre-brain__breath_search', { query: '铁剑' })).slice(0, 120)}`);

await post('/chat/api/mcp-toggle', { name: 'ombre-brain', on: true });
const after = m.mcpPromptLines();
console.log('\n== 打开回来 ==', JSON.stringify(await stateOf('ombre-brain')));
console.log(`== 提示词里还有 ombre-brain 吗：${after.includes('ombre-brain')}，行数 ${after.split('\n').length}`);

const me = await get('/me/mcp');
const line = me.text.split('\n').find((l) => l.includes('聊天里已接') || l.includes('聊天里还没接上'));
console.log('\n== /me/mcp ==', line ? line.trim().slice(0, 400) : '（没找到那句）');

const chat = await get('/chat');
console.log('\n== /chat 页面 ==', chat.status, '长度', chat.text.length);
console.log('   有 thinkPanelHtml：', chat.text.includes('thinkPanelHtml'));
console.log('   有 tr-from：', chat.text.includes('tr-from'));
console.log('   是登录页吗：', /name="password"|登录/.test(chat.text));
console.log('   开头：', chat.text.slice(0, 200).replace(/\s+/g, ' '));
process.exit(0);
