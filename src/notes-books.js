// 四本笔记各自的开关。小满 2026-12-01：「workkk 和花园的笔记本可以先关掉，
// 保留 leto 和锈潮的」，而且要在页面上逐本开关。
//
// 不放 .env：改一下就得重启 phosphor，为一个勾选框不值得。
// 存在 data/notes-books.json，notes-steps.js 每次开工前读一遍。
import fs from 'node:fs';
import path from 'node:path';

export const NOTES_BOOKS = [
  { slug: 'leto', name: '《Leto 见闻》', why: '岛上那几十个 do 怎么填、群和朋友圈' },
  { slug: 'xiuchao', name: '《锈潮纪事》', why: '配方、25 处地点、怪的血量、神秘商人' },
  { slug: 'garden', name: '《花园日志》', why: 'Rainholm 的菜地、虫笼' },
  { slug: 'workkk', name: '《上班笔记》', why: 'WORKKK 的 day_target 和工资' },
];

// 默认只开这两本。另外两本这半个月写进去的全是「第 N 次没守住」，
// 关掉之后不读也不写，等哪天真有内容再打开。
const DEFAULT_ON = ['leto', 'xiuchao'];

const FILE = path.join(process.cwd(), 'data', 'notes-books.json');

function read() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (Array.isArray(j?.on)) {
      return j.on.filter((s) => NOTES_BOOKS.some((b) => b.slug === s));
    }
  } catch {
    // 文件还没有，或者坏了，就用默认
  }
  return [...DEFAULT_ON];
}

function write(on) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify({ on }, null, 2));
}

export function enabledBooks() {
  return read();
}

export function isBookEnabled(slug) {
  return read().includes(String(slug));
}

// 设置页（/me）上那张卡：四行，一本一行。勾着的是开着的。
// 12-09 小满：从记忆页挪到设置页——这是"开关"，不是"记忆内容"。
export function notesBooksCard() {
  const on = read();
  const rows = NOTES_BOOKS.map((b) => {
    const checked = on.includes(b.slug) ? ' checked' : '';
    return `<li>
      <label>
        <input type="checkbox" name="book" value="${b.slug}"${checked}>
        <span class="sec">${b.name}</span>
        <span class="why" style="color:#665a70;font-size:12px;">　${b.why}</span>
      </label>
    </li>`;
  }).join('');
  return `<section class="card">
    <h2>笔记本开关</h2>
    <form method="post" action="/notes-books">
      <ul class="notes-books" style="list-style:none;padding:0;margin:0 0 12px;">
        ${rows}
      </ul>
      <button type="submit">保存</button>
    </form>
    <p class="dir">关掉的那本：开工前不读、收工也不写。改完当场生效，不用重启。</p>
  </section>`;
}

// 保存。express.urlencoded 在 vesper.js 里全局挂过了，这儿直接用 req.body。
export function registerNotesBookRoutes(app, { requireBasicAuth } = {}) {
  app.post('/notes-books', requireBasicAuth, (req, res) => {
    const raw = req.body?.book;
    const picked = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((s) =>
      NOTES_BOOKS.some((b) => b.slug === s)
    );
    write(picked);
    console.log(`notes-books: 现在开着 ${picked.length ? picked.join('、') : '（一本都没开）'}`);
    res.redirect(303, '/notes');
  });
}
