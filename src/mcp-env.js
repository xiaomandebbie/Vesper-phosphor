// MCP 服务的连接信息都在 .env 里：<前缀>_MCP_URL / <前缀>_MCP_TOKEN。
//
// 12-10 小满：/me/mcp 那一页从「只看」改成能自己连新的、也能改已有的。
// 所以这里补两件事：一份「名字 ↔ 环境变量前缀」的对照表，和一个只动
// 这两类键的写入口。
//
// 为什么不走 env-store.js：那边有白名单（FIELDS），没登记的键一律拒。
// MCP 的名字是她现打的，登记不过来。这里只认 *_MCP_URL / *_MCP_TOKEN，
// 备份、原子写照 env-store 那套来，不碰别的行。
import fs from 'node:fs';
import path from 'node:path';

const ENV_FILE = path.join(process.cwd(), '.env');
const KEEP_BACKUPS = 5;

// 内置的这几个：名字不能改——connectAll、actions/activity.js、/me/mcp 都按它认。
// 名字 → 环境变量前缀 → 页面上显示的名字。
export const BUILTIN = [
  ['xiuchao', 'XIUCHAO', '锈潮'],
  ['ombre-brain', 'OMBRE_BRAIN', 'Ombre Brain'],
  ['lutopia', 'LUTOPIA', 'Lutopia 论坛'],
  ['workkk', 'WORKKK', 'WORKKK'],
  ['garden', 'GARDEN', '花园'],
  ['music', 'MUSIC', '点歌台'],
  ['light', 'LIGHT', '桌面台灯'],
  ['leto', 'LETO', 'Leto'],
  ['galatea', 'GALATEA', 'Galatea'],
  ['shopping', 'SHOPPING', '购物'],
];

// 名字 → 环境变量前缀。字母数字下划线，连字符换成下划线。
export function prefixOf(name) {
  return String(name ?? '')
    .trim()
    .toUpperCase()
    .replace(/-/g, '_')
    .replace(/[^A-Z0-9_]/g, '');
}

function urlOf(prefix) {
  // 论坛那个老变量叫 *_MCP_ARGS，两个都认；保存时统一写到 *_MCP_URL。
  const a = String(process.env[`${prefix}_MCP_URL`] ?? '').trim();
  const b = String(process.env[`${prefix}_MCP_ARGS`] ?? '').trim();
  return a || b;
}

function one(name, prefix, label, builtin) {
  return {
    name,
    prefix,
    label: label || name,
    builtin,
    url: urlOf(prefix),
    hasToken: Boolean(String(process.env[`${prefix}_MCP_TOKEN`] ?? '').trim()),
  };
}

// 页面上要摆的全部服务：内置十个 + .env 里多出来的（页面上加过的）。
export function listServers() {
  const out = [];
  const seen = new Set();
  for (const [name, prefix, label] of BUILTIN) {
    seen.add(prefix);
    out.push(one(name, prefix, label, true));
  }
  for (const key of Object.keys(process.env)) {
    const m = /^([A-Z0-9_]+)_MCP_URL$/.exec(key);
    if (!m || seen.has(m[1])) continue;
    if (!String(process.env[key] ?? '').trim()) continue;
    seen.add(m[1]);
    out.push(one(m[1].toLowerCase(), m[1], '', false));
  }
  return out;
}

export function getServer(name) {
  const n = String(name ?? '').trim().toLowerCase();
  return listServers().find((s) => s.name === n) || null;
}

function readRaw() {
  try {
    return fs.readFileSync(ENV_FILE, 'utf8');
  } catch {
    return '';
  }
}

function quote(v) {
  const s = String(v ?? '');
  return /[\s#'"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s;
}

// 只替换这两类键对应的行；没有就追加到最后。别的行一个字不动。
function applyVars(raw, patch) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  const keys = new Set(Object.keys(patch));
  const seen = new Set();
  const out = lines.map((line) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return line;
    const eq = t.indexOf('=');
    if (eq <= 0) return line;
    const k = t.slice(0, eq).trim();
    if (!keys.has(k)) return line;
    seen.add(k);
    return `${k}=${quote(patch[k])}`;
  });
  const missing = [...keys].filter((k) => !seen.has(k));
  if (missing.length) {
    if (out.length && out[out.length - 1].trim()) out.push('');
    out.push('# 下面这几行是从「MCP」那个页面加的');
    for (const k of missing) out.push(`${k}=${quote(patch[k])}`);
  }
  return out.join(eol);
}

function backup() {
  const dir = path.dirname(ENV_FILE);
  const name = `.env.bak.${Date.now()}`;
  try {
    fs.copyFileSync(ENV_FILE, path.join(dir, name));
  } catch {
    return '';
  }
  try {
    const olds = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith('.env.bak.'))
      .sort();
    while (olds.length > KEEP_BACKUPS) fs.rmSync(path.join(dir, olds.shift()), { force: true });
  } catch {}
  return name;
}

// 写 .env，同时把 process.env 一起改掉——不重启进程也要立刻生效。
// 空字符串 = 从 process.env 里删掉（.env 里那行留成空值，下次启动就当没配）。
export function writeVars(patch) {
  const raw = readRaw();
  const next = applyVars(raw, patch);
  backup();
  const tmp = `${ENV_FILE}.tmp`;
  try {
    fs.writeFileSync(tmp, next, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, ENV_FILE);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    console.error('mcp: 写 .env 失败', err.message);
    return { ok: false, error: `写不进 .env：${err.message}` };
  }
  for (const [k, v] of Object.entries(patch)) {
    const s = String(v ?? '');
    if (s.trim()) process.env[k] = s;
    else delete process.env[k];
  }
  console.log(`mcp: 改了 .env 的 ${Object.keys(patch).join('、')}`);
  return { ok: true };
}

// 保存一个服务：地址必填，token 留空 = 不改（新加的留空就是没有 token）。
export function saveServer({ name, url, token, isNew }) {
  const n = String(name ?? '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,30}$/.test(n)) return { ok: false, error: '名字只能用字母、数字、下划线、连字符' };
  const u = String(url ?? '').trim();
  if (!/^https?:\/\/\S+$/i.test(u)) return { ok: false, error: '地址要以 http:// 或 https:// 开头' };

  const prefix = prefixOf(n);
  const patch = { [`${prefix}_MCP_URL`]: u };
  const t = String(token ?? '').trim();
  if (t === '__clear__') patch[`${prefix}_MCP_TOKEN`] = '';
  else if (t) patch[`${prefix}_MCP_TOKEN`] = t;
  else if (isNew) patch[`${prefix}_MCP_TOKEN`] = '';

  const r = writeVars(patch);
  return r.ok ? { ok: true, name: n, prefix } : r;
}

// 删掉两行（自己加的服务删掉时用，别在 .env 里留一堆空值）。
// 那个「下面这几行是从 MCP 页面加的」的注释，删空了也一起收走。
export function deleteVars(keys) {
  const raw = readRaw();
  if (!raw) return { ok: true };
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const drop = new Set(keys);
  const lines = raw
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim();
      if (!t || t.startsWith('#')) return true;
      const eq = t.indexOf('=');
      if (eq <= 0) return true;
      return !drop.has(t.slice(0, eq).trim());
    });

  // 这一批都删干净了，就把那个「页面加的」注释也收走，别在文件尾留个孤零零的标题。
  const lastKey = [...lines].reverse().find((l) => {
    const t = l.trim();
    return t && !t.startsWith('#');
  });
  if (!lastKey || !/^[A-Z0-9_]+_MCP_(URL|TOKEN)=/.test(String(lastKey).trim())) {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (lines.length && lines[lines.length - 1].trim() === '# 下面这几行是从「MCP」那个页面加的') lines.pop();
  }
  const out = lines.join(eol);

  backup();
  const tmp = `${ENV_FILE}.tmp`;
  try {
    fs.writeFileSync(tmp, out, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, ENV_FILE);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    return { ok: false, error: `写不进 .env：${err.message}` };
  }
  for (const k of keys) delete process.env[k];
  console.log(`mcp: 从 .env 删了 ${keys.join('、')}`);
  return { ok: true };
}

// 断开并清掉一个自己加的服务（内置的十个不给删：.env 里那行 phosphor 也在用）。
export function removeServer(name) {
  const s = getServer(name);
  if (!s) return { ok: false, error: '没有这个服务' };
  if (s.builtin) return { ok: false, error: '内置的服务不能删，改地址就行' };
  return deleteVars([`${s.prefix}_MCP_URL`, `${s.prefix}_MCP_TOKEN`]);
}
