// 验收：/me/mcp 这一页的「加 / 改 / 拉工具 / 删」整条链路。
// 拿台灯当靶子（它本来是内置的，这里用另一个名字再连一次，验证完就删掉）。
// 用法（服务器上）：cd /root/vesper-phosphor && node --env-file=.env scripts/mcp-page-check.mjs
import fs from 'node:fs';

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
    headers: { authorization: auth, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
    redirect: 'manual',
  });
  return { status: r.status, loc: r.headers.get('location') || '' };
};
const textOf = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const rowOf = (html, name) => {
  const re = new RegExp(`<a class="srv[^"]*" href="/me/mcp/${name}">([\\s\\S]*?)</a>`);
  const m = html.match(re);
  return m ? textOf(m[1]) : '(没有这一行)';
};

const NAME = 'testmcp';

console.log('== 列表 ==');
let r = await get('/me/mcp');
console.log(`  ${r.status}  + 号：${r.text.includes('href="/me/mcp/new"')}  方框：${r.text.includes('class="card"')}`);
console.log(`  台灯那行：${rowOf(r.text, 'light')}`);

console.log('\n== 加一个（指向台灯那个地址）==');
r = await post('/me/mcp/new', {
  name: NAME,
  url: process.env.LIGHT_MCP_URL,
  token: process.env.LIGHT_MCP_TOKEN,
});
console.log(`  ${r.status} -> ${r.loc}`);
const env = fs.readFileSync('.env', 'utf8');
console.log(`  .env 里有 TESTMCP_URL：${/^TESTMCP_MCP_URL=/m.test(env)}`);

r = await get(`/me/mcp/${NAME}`);
console.log(`  编辑页：${textOf(r.text.match(/<p class="meta">([\s\S]*?)<\/p>/)?.[1] || '')}`);

r = await get(`/me/mcp/${NAME}/tools`);
const listed = (r.text.match(/class="tool-n"/g) || []).length;
console.log(`  拉工具：${r.status}，${listed} 个`);

r = await get('/me/mcp');
console.log(`  列表里：${rowOf(r.text, NAME)}`);

console.log('\n== 改地址（改成同一个值，看保存通不通）==');
r = await post(`/me/mcp/${NAME}`, { url: process.env.LIGHT_MCP_URL, token: '' });
console.log(`  ${r.status} -> ${r.loc}`);

console.log('\n== 删掉 ==');
r = await post(`/me/mcp/${NAME}/delete`, {});
console.log(`  ${r.status} -> ${r.loc}`);
r = await get('/me/mcp');
console.log(`  列表里还有吗：${r.text.includes(`/me/mcp/${NAME}"`)}`);
const env2 = fs.readFileSync('.env', 'utf8');
console.log(`  .env 里还剩 TESTMCP 行吗：${/TESTMCP/.test(env2)}`);

console.log('\n== 聊天开关（拿台灯试，试完还原）==');
const chatOf = async (name) => {
  const d = JSON.parse((await get('/chat/api/mcp')).text);
  return d.servers.find((s) => s.name === name);
};
await post('/me/mcp/light/toggle', {});
console.log(`  关掉后：${JSON.stringify(await chatOf('light'))}`);
await post('/me/mcp/light/toggle', {});
console.log(`  打开后：${JSON.stringify(await chatOf('light'))}`);

process.exit(0);
