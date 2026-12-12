// 液态玻璃的参数：折射、折射带、模糊、底色、高光、波动、气泡浓度。
//
// 小满 2026-12-10：「玻璃一定要透明。在 me 页面可以自行修改参数，放自定义里面。」
//
// ── 为什么单独一个模块 ──
//
// 和 chat-look.js 一个道理：改的人在自定义页（moments-page.js），用的人在
// liquid-glass.js（每个页面末尾那段脚本）。两边各自读，不互相 import。
//
// ── 存在哪 ──
//
// 存库（glass_look 表），和气泡颜色同一张库。另外自定义页滑杆一动就顺手写一份
// 到 localStorage（键 vp-lg）—— 本机（就是她手上那台手机）刷新和换页时不用等
// 服务器那圈，首屏就是新的；换设备时由 GLASS_SCRIPT 去 /moments/glass.json 拉。
//
// ── 参数怎么变成 CSS ──
//
// 全是 --vp-lg-* 变量，挂在 <html> 的 style 上（行内优先级最高，盖得住
// GLASS_CSS 里那份默认值）。像素类给数字，比例类 0~1。
//
// ── 只收自己认得的值 ──
//
// 每个键一个范围，超了就夹住，认不出的键直接扔 —— 这些值会原样拼进 CSS，
// 不校就是个注入口子（和 chat-look.js 同一条规矩）。

import db from './state.js';

db.exec(`
CREATE TABLE IF NOT EXISTS glass_look (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`);

const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

// 默认值：折射 44px、折射带 18px、模糊 4px、底色 30%、高光 70%、波动 22%、气泡 50%。
//
// 12-10 深夜小满：「不是很像液态玻璃，只是有立体感」「进一步做好折射和边缘模糊」，
// 后来又补了一句「只透明无液化」。三轮调下来是这么定的：
//   · 折射带收窄（30 → 18）：弯折集中在最靠边的一圈，中间清楚 —— 那是「液化」；
//   · 折射加强（30 → 44）：窄带里要折得狠，后面滚过去的字才会被真的压弯；
//   · 模糊**大幅降**（14 → 4）：这条最要紧。整块糊成 14~19px 的时候，后面的字
//     已经认不出形状了，折没折根本看不出来，只剩一层「白蒙蒙」——「只透明无液化」
//     就是这个。模糊留给边缘那圈（滤镜里另外加的，见 liquid-glass.js），
//     中间要尽量清楚，压缩才看得出来。
export const GLASS_DEFAULTS = {
  on: 1,
  refract: 44,
  edge: 18,
  blur: 4,
  tint: 30,
  shine: 70,
  wobble: 22,
  bub: 50,
  bgdim: 45,
  tint_rgb: '248, 247, 245',
};

// 滑杆的上下限和一步走多少。自定义页直接用这张表生成控件。
export const GLASS_RANGES = {
  refract: { min: 0, max: 60, step: 1, label: '折射强度', unit: 'px' },
  edge: { min: 6, max: 60, step: 1, label: '折射带宽度', unit: 'px' },
  blur: { min: 0, max: 24, step: 1, label: '模糊', unit: 'px' },
  tint: { min: 0, max: 60, step: 1, label: '底色浓度', unit: '%' },
  shine: { min: 0, max: 100, step: 1, label: '高光', unit: '%' },
  wobble: { min: 0, max: 60, step: 1, label: '波动', unit: '%' },
  bub: { min: 0, max: 90, step: 1, label: '气泡浓度', unit: '%' },
  bgdim: { min: 0, max: 90, step: 1, label: '壁纸淡化', unit: '%' },
};

const RGB = /^\d{1,3},\s*\d{1,3},\s*\d{1,3}$/;

function clean(key, raw) {
  const v = String(raw ?? '').trim();
  if (key === 'on') return /^(0|1)$/.test(v) ? Number(v) : null;
  if (key === 'tint_rgb') {
    if (!RGB.test(v)) return null;
    const parts = v.split(',').map((x) => Number(x.trim()));
    if (parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return null;
    return parts.join(', ');
  }
  const r = GLASS_RANGES[key];
  if (!r) return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return null;
  return Math.min(r.max, Math.max(r.min, n));
}

// 返回完整的一套：库里没存的用默认。读失败也返回默认 ——
// 玻璃参数不该把整页拖成 500。
export function getGlass() {
  const out = { ...GLASS_DEFAULTS };
  let rows = [];
  try {
    rows = stmt('SELECT key, value FROM glass_look').all();
  } catch (err) {
    console.error('glass-look: 读不到，用默认的', err.message);
    return out;
  }
  for (const r of rows) {
    if (!Object.prototype.hasOwnProperty.call(GLASS_DEFAULTS, r.key)) continue;
    const v = clean(r.key, r.value);
    if (v !== null) out[r.key] = v;
  }
  return out;
}

export function saveGlass(patch) {
  const bad = [];
  const good = {};
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (!Object.prototype.hasOwnProperty.call(GLASS_DEFAULTS, k)) continue;
    const c = clean(k, v);
    if (c === null) bad.push(k);
    else good[k] = c;
  }
  if (bad.length) return { error: `这几项填得不对：${bad.join('、')}` };
  if (!Object.keys(good).length) return { ok: true, changed: [] };

  const put = stmt(
    'INSERT INTO glass_look (key, value, updated_at) VALUES (?, ?, ?)\n' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  );
  const now = Date.now();
  try {
    for (const [k, v] of Object.entries(good)) put.run(k, String(v), now);
  } catch (err) {
    console.error('glass-look: 存不下来', err.message);
    return { error: err.message };
  }
  console.log(`glass-look: 改了 ${Object.keys(good).join('、')}`);
  return { ok: true, changed: Object.keys(good) };
}

export function resetGlass() {
  try {
    stmt('DELETE FROM glass_look').run();
  } catch (err) {
    return { error: err.message };
  }
  console.log('glass-look: 恢复默认');
  return { ok: true };
}

// ── 整站背景图（12-10 小满：「自定义里加一个设置背景图，五个页面背景都可以用那一个」）──
//
// 单独一张表，只存一行。为什么值得单独做：玻璃要「有东西可折」才像玻璃，
// 白底上再怎么写都只是一层白。铺一张图之后，底栅、气泡、卡片压在上面，
// 手机上（没有折射的那条路）至少也能透出图来。
//
// 图走 my-photo.js 那条上传（浏览器里先压到 1600 长边、900KB 以内），
// 这里只存 /media/images/xxx 这个路径。
db.exec(`
CREATE TABLE IF NOT EXISTS page_bg (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  url TEXT,
  updated_at INTEGER NOT NULL
);
`);

export function getPageBg() {
  try {
    const row = stmt('SELECT url FROM page_bg WHERE id = 1').get();
    return row?.url || '';
  } catch (err) {
    console.error('glass-look: 读不到背景图', err.message);
    return '';
  }
}

export function savePageBg(url) {
  const clean = typeof url === 'string' && /^\/media\/images\/[\w.-]+$/.test(url) ? url : '';
  if (!clean) return { error: '这张图的地址不对' };
  try {
    stmt('INSERT OR IGNORE INTO page_bg (id, updated_at) VALUES (1, ?)').run(Date.now());
    stmt('UPDATE page_bg SET url = ?, updated_at = ? WHERE id = 1').run(clean, Date.now());
  } catch (err) {
    console.error('glass-look: 背景图存不下来', err.message);
    return { error: err.message };
  }
  console.log('glass-look: 换了背景图', clean);
  return { ok: true };
}

export function clearPageBg() {
  try {
    stmt('UPDATE page_bg SET url = NULL, updated_at = ? WHERE id = 1').run(Date.now());
  } catch (err) {
    return { error: err.message };
  }
  console.log('glass-look: 背景图去掉了');
  return { ok: true };
}

// 一套参数 → 一串 CSS 变量。比例类在这里换算成 0~1。
// 整站背景图也顺带写在这串里（--vp-lg-bg）：它有自己的一张表，
// 和滑杆参数一起下发，页面那头就不用另开一条通道。
export function glassVars(v = getGlass()) {
  const bg = getPageBg();
  return {
    '--vp-lg-on': String(v.on),
    '--vp-lg-refract': String(v.refract),
    '--vp-lg-edge': String(v.edge),
    '--vp-lg-blur': String(v.blur),
    '--vp-lg-tint': (v.tint / 100).toFixed(3),
    '--vp-lg-tint-rgb': String(v.tint_rgb),
    '--vp-lg-shine': (v.shine / 100).toFixed(3),
    '--vp-lg-wobble': (v.wobble / 100).toFixed(3),
    '--vp-lg-bub': (v.bub / 100).toFixed(3),
    '--vp-lg-bgdim': (v.bgdim / 100).toFixed(3),
    '--vp-lg-bg': bg ? `url("${bg}")` : 'none',
  };
}

// 给 <html style="…"> 用的一串声明。现在页面模板没地方塞，先留着：
// 真正生效那份走 HEAD_SCRIPT 里的小脚本（存过就盖掉 GLASS_CSS 的默认值）。
export function glassStyle() {
  return Object.entries(glassVars())
    .map(([k, val]) => `${k}:${val}`)
    .join(';');
}

// 自定义页要在一个小预览里试参数，用这套字面值直接写到预览容器上。
export function glassVarsInline(v = getGlass()) {
  return Object.entries(glassVars(v))
    .map(([k, val]) => `${k}:${val}`)
    .join(';');
}

// 放在 <head> 里、首屏绘制前跑的那一小段。
// 先用库里那套（服务启动时读的），再用本机 localStorage 里那份盖 ——
// 她刚在自定义页拖完滑杆就刷新，看到的必须是新的，不能先闪一下默认值。
// 换设备时 localStorage 是空的，那份由 GLASS_SCRIPT 去 /moments/glass.json 拉。
const BAKED = JSON.stringify(glassVars());

export const GLASS_HEAD = `(function(){try{
  var v=${BAKED};
  try{
    var s=JSON.parse(localStorage.getItem('vp-lg')||'null');
    if(s)for(var k in s)if(k.indexOf('--vp-lg-')===0&&typeof s[k]==='string')v[k]=s[k];
  }catch(e){}
  var st=document.documentElement.style;
  for(var key in v)st.setProperty(key,v[key]);
  // 铺了壁纸就把 body 那层渐变让开（壁纸是 <html> 下的 fixed 层，body 不透明会盖住它）
  if(v['--vp-lg-bg']&&v['--vp-lg-bg']!=='none')document.documentElement.classList.add('vp-has-bg');
}catch(e){}})();`;

