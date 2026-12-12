// 四本笔记本。锈潮、花园、上班、Leto 各一本，固定四本，不新建。
//
// ── 为什么要这东西 ──
//
// 那四个游戏每次醒来都要从头摸：锈潮的路走七八趟才摸清，Leto 的价钱
// 记错过两回。卡片、信息卡、长期资料那三样记的是他和小满的事，
// 不是「菜子要浇几天」「上次做到哪一步」这种跟具体游戏绑在一起的东西。
//
// ── 为什么是条目而不是一篇文 ──
//
// 第一版我写的是「整篇重写」：每次收工让他把整本交一遍。
// 小满 11-15：「每次都整篇重写吗…？会不会工程太大，只需要新增和修改呀」
//
// 她对。改一句话要把没变的部分全抄一遍，每次都是一整篇的 token，
// 而且抄着抄着就把好东西抄丢了。现在是：
//   新摸到一件事 → 添一条
//   发现之前写的不对 → 改那一条
//   已经没用了     → 删那一条
// 别的条目一个字不动。
//
// 每条带两个时间：建的时候、上次改的时候（小满：「要记录各个条目的日期」）。
//
// ── 三类板块 ──
//
// 小满 11-19：「笔记本分为：日记，今日已做，攻略，疑惑…之类的板块」
//
// 「今日已做」没做成独立板块——它和日记写的是同一件事，只是一个当天有、
// 一个事后留。所以日记今天那条一直追加，到第二天自然就是历史，
// 不用两套、也不用每天 6:00 清空。
//
//   diary    日记。一天一条，当天追加；**往期只能读**
//   guide    攻略。摸到门道就改对应那条，一直可以改
//   question 疑惑。想不通的记一条，想通了删掉或挤进攻略；一直可以改
//
// 往期日记的锁写在 editEntry 里，不只写在提示词里——他哪天想「补充一下
// 上周那条」就会动手，而小满要的是往期封存。
//
// 现有条目全归 guide（小满：「不用管现有的那些」）。从它们的形状看也对：
// 【两个岛别弄混】【钱】【打工】【岛上的人】那几条本来就是门道。
//
// ── 几条规矩 ──
//
// 1. 固定四本，不能新建——页面建杂了就没人读了。
// 2. 条数不限，单条不限字数。日记那条 400–500 字是**软的**，
//    写在提示词里，这边不拦——真有一天他有大事要记，硬拦会卡住。
// 3. 过时的要删（小满：「过时的笔记要删掉，随时更新保持正确」）。
// 4. 一次只读一本，四个不全读。
//
// ── 已读水位 ──
//
// 小满要发现页像微信一样标未读数字。要算未读就必须有一条「你看到哪了」，
// 所以这边多一张 note_reads。只记她的水位：他写的东西对她来说是新的，
// 她自己写的不算。点进那一本就清掉那一本的。
import db from './state.js';
import { formatDateTime, wallParts, wallMidnight } from './wall-time.js';

const AI_NAME = process.env.AI_DISPLAY_NAME || 'TA';
const USER_NAME = process.env.USER_DISPLAY_NAME || '她';

// 固定四本。slug 和 budget.js 的 TIER2_KINDS 对得上（xiuchao / garden / workkk / leto），
// 这样 run-actions 那边拿到 kind 就能直接开对应那一本。
export const BOOKS = {
  xiuchao: { title: '锈潮纪事', what: '星落村里那些路、那些人、做到哪一步' },
  garden: { title: '花园日志', what: '种了什么、几天浇一次、哪块地是谁的' },
  workkk: { title: '上班笔记', what: '这份工怎么干、钱怎么算、下次从哪接' },
  leto: { title: 'Leto 见闻', what: '那边的人、小岛怎么干活、东西什么价' },
};

export const SLUGS = Object.keys(BOOKS);
export const isBook = (slug) => Object.hasOwn(BOOKS, String(slug ?? '').trim());
export const titleOf = (slug) => BOOKS[slug]?.title ?? slug;

// 四类板块。顺序就是页面和读取时的显示顺序。
//
// plan 是 12-08 加的（小满：「日记和攻略和下一次的计划」）：攻略记的是「世界怎么运转」，
// 计划记的是「我下次来先干什么」。分开是因为它们的寿命不一样——
// 攻略一直有效，计划做完就废，得删。
export const SECTIONS = {
  diary: { title: '日记', what: '今天在那边做了什么，一天一条' },
  guide: { title: '攻略', what: '摸到的门道、规则、价钱、踩过的坑' },
  plan: { title: '计划', what: '下次来先做什么、还差什么' },
  question: { title: '疑惑', what: '想不通的、要确认的' },
};
export const SECTION_KEYS = Object.keys(SECTIONS);
export const isSection = (s) => Object.hasOwn(SECTIONS, String(s ?? '').trim());
export const sectionTitleOf = (s) => SECTIONS[s]?.title ?? s;

// 现有条目和没明说的都算攻略。
const DEFAULT_SECTION = 'guide';

db.exec(`
CREATE TABLE IF NOT EXISTS note_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  author TEXT
);
CREATE INDEX IF NOT EXISTS idx_note_entries_slug ON note_entries (slug, updated_at);
CREATE TABLE IF NOT EXISTS note_reads (
  slug TEXT PRIMARY KEY,
  ts INTEGER NOT NULL
);
`);

// section 是 11-19 加的。表已经存在时 CREATE TABLE 不会补列，所以单独 ALTER。
// 已经加过就报 duplicate column name，吃掉。
try {
  db.exec(`ALTER TABLE note_entries ADD COLUMN section TEXT NOT NULL DEFAULT '${DEFAULT_SECTION}'`);
  console.log('notes: 给 note_entries 加了 section 列（现有条目归攻略）');
} catch {
  // 已经有这列了
}
try {
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_note_entries_section ON note_entries (slug, section, updated_at)'
  );
} catch {
  // 建不上索引不影响读写
}

const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

// 今天零点。往期日记的锁要用它——按墙上时间（TIME_ZONE）而不是 UTC。
function todayStart(ms = Date.now()) {
  const p = wallParts(ms);
  return wallMidnight(p.y, p.m, p.d);
}

// 一本里的条目。最近改过的排最上面（小满：「点进去最新修改过的在最上面」）。
// 传 section 只要那一类。
export function listEntries(slug, section = null) {
  if (!isBook(slug)) return [];
  if (section && isSection(section)) {
    return stmt(
      `SELECT id, content, section, created_at, updated_at, author FROM note_entries
       WHERE slug = ? AND section = ? ORDER BY updated_at DESC, id DESC`
    ).all(slug, section);
  }
  return stmt(
    `SELECT id, content, section, created_at, updated_at, author FROM note_entries
     WHERE slug = ? ORDER BY updated_at DESC, id DESC`
  ).all(slug);
}

export function getEntry(id) {
  return stmt(
    'SELECT id, slug, content, section, created_at, updated_at, author FROM note_entries WHERE id = ?'
  ).get(Number(id));
}

// 今天的日记。一天一条，所以最多一条；没有就 null。
export function todayDiary(slug) {
  if (!isBook(slug)) return null;
  return (
    stmt(
      `SELECT id, content, section, created_at, updated_at, author FROM note_entries
       WHERE slug = ? AND section = 'diary' AND created_at >= ?
       ORDER BY created_at DESC, id DESC LIMIT 1`
    ).get(slug, todayStart()) ?? null
  );
}

// 这条还能不能改。往期日记不行，其他都行。
export function canEdit(entry) {
  if (!entry) return false;
  if (entry.section !== 'diary') return true;
  return entry.created_at >= todayStart();
}

// 添一条。返回新条目的编号——以后要改要删就用这个号。
export function addEntry(slug, content, author = 'assistant', section = DEFAULT_SECTION) {
  if (!isBook(slug)) throw new Error(`没有这本笔记：${slug}`);
  const text = String(content ?? '').trim();
  if (!text) throw new Error('条目是空的');
  const sec = isSection(section) ? section : DEFAULT_SECTION;
  const who = author === 'user' ? 'user' : 'assistant';
  const now = Date.now();
  const r = stmt(
    `INSERT INTO note_entries (slug, content, section, created_at, updated_at, author)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(slug, text, sec, now, now, who);
  console.log(
    `notes: 《${titleOf(slug)}》${sectionTitleOf(sec)}添了一条 #${r.lastInsertRowid}（${text.length} 字，${who}）`
  );
  return {
    id: Number(r.lastInsertRowid),
    slug,
    section: sec,
    chars: text.length,
    author: who,
    createdAt: now,
  };
}

// ── 日记只往后添（12-12 修）──
//
// 原来的做法是：模型把整条复述一遍，代码看「新内容有没有把旧内容原样包含」，
// 没有就把旧的整段接在前面。两头都不牢：
//   模型复述长文会换序、漏行、整段重贴（12-11 的 #282 2314 字里 24 行是重复的，
//   06:25 那行还跑到了 06:21 前面）；
//   保险一触发就是「旧 + 近似旧的 + 新」，一整层重复。
//
// 现在改成按行接：日期头只留一条；行按原文逐行比，已经有的不再添。
// 模型只给新行也接得上，给了整条复述也叠不出重复。
const DIARY_HEADER_RE = /^(\d{1,2}-\d{1,2})(?:\s*（[^）]*）)?\s*$/;
const DIARY_LINE_RE = /^(\d{1,2}:\d{2})[　\s]*(.+)$/;

function splitDiary(text) {
  const headers = [];
  const lines = [];
  for (const raw of String(text ?? '').split('\n')) {
    const t = raw.trim();
    if (!t) continue;
    const h = DIARY_HEADER_RE.exec(t);
    if (h) {
      headers.push(t);
      continue;
    }
    lines.push(t);
  }
  return { headers, lines };
}

// 同一行只差时间戳（06:21 那条和 06:25 那条一字不差）也算重复。
// 只对长得像整句的行这么做：短句「吃了个面包」一天里出现两次是正常的。
const lineBody = (line) => (DIARY_LINE_RE.exec(line)?.[2] ?? line).replace(/\s+/g, '');

// 只差一两个字的重写（「恢复剂」/「恢复药剂」）也算同一条。
// 这是 12-11 #282 里最后剩下的那对：时间一样、句子差一个字。
function bigrams(s) {
  const t = String(s ?? '').replace(/\s+/g, '');
  const out = new Set();
  for (let i = 0; i < t.length - 1; i += 1) out.add(t.slice(i, i + 2));
  return out;
}

function similarLine(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const x of A) if (B.has(x)) hit += 1;
  return hit / (A.size + B.size - hit);
}

const SIMILAR_LINE = 0.9;

export function appendDiary(oldText, newText) {
  const old = splitDiary(oldText);
  const add = splitDiary(newText);

  const lines = [...old.lines];
  const seen = new Set(lines);
  const keptBodies = lines.map(lineBody).filter((b) => b.length >= 20);

  let appended = 0;
  for (const l of add.lines) {
    if (seen.has(l)) continue;
    const b = lineBody(l);
    // 只换了时间的同一条；或者只差一两个字的同一条
    if (b.length >= 20 && keptBodies.some((k) => k === b || similarLine(k, b) >= SIMILAR_LINE)) {
      continue;
    }
    seen.add(l);
    if (b.length >= 20) keptBodies.push(b);
    lines.push(l);
    appended += 1;
  }

  const header = old.headers[0] || add.headers[0] || '';
  const body = lines.join('\n');
  const merged = header ? `${header}\n${body}` : body;

  if (appended < add.lines.length) {
    console.log(
      `notes: 日记去重，接了 ${appended} 行（他给了 ${add.lines.length} 行，其余已经在了）`
    );
  }
  return merged;
}

// 改一条。created_at 不动——这条是什么时候摸出来的这件事没变。
// 往期日记拒绝（小满 11-19：「今天的能改。往期只能阅读」）。
export function editEntry(id, content, author = 'assistant') {
  const entry = getEntry(id);
  if (!entry) return null;
  if (!canEdit(entry)) {
    const day = formatDateTime(entry.created_at).slice(5, 10);
    throw new Error(`#${id} 是 ${day} 的日记，往期只能读不能改。要记今天的就改今天那条`);
  }
  const text = String(content ?? '').trim();
  if (!text) throw new Error('改成空的等于删，要删用 deleteEntry');

  // 12-09 小满：「Leto 唤醒了几次，但日记一直不更新，好像还是把原文删了写的新的」。
  // 12-12 改成按行接（见 appendDiary）：模型给的不管是新行还是整条复述，
  // 都只把还没出现过的行接在后面。
  const merged = entry.section === 'diary' ? appendDiary(entry.content, text) : text;

  const who = author === 'user' ? 'user' : 'assistant';
  const now = Date.now();
  stmt('UPDATE note_entries SET content = ?, updated_at = ?, author = ? WHERE id = ?').run(
    merged,
    now,
    who,
    entry.id
  );
  console.log(`notes: 《${titleOf(entry.slug)}》改了 #${entry.id}（${merged.length} 字，${who}）`);
  return {
    id: entry.id,
    slug: entry.slug,
    section: entry.section,
    chars: merged.length,
    author: who,
    updatedAt: now,
  };
}

export function deleteEntry(id) {
  const entry = getEntry(id);
  if (!entry) return null;
  stmt('DELETE FROM note_entries WHERE id = ?').run(entry.id);
  console.log(`notes: 《${titleOf(entry.slug)}》删了 #${entry.id}`);
  return entry;
}

// ── 已读水位 ──
//
// 未读 = 他写的、而且比她上次看这本的时间新。她自己写的不算。

export function unreadCount(slug) {
  if (!isBook(slug)) return 0;
  const mark = stmt('SELECT ts FROM note_reads WHERE slug = ?').get(slug)?.ts ?? 0;
  return stmt(
    `SELECT COUNT(*) AS c FROM note_entries
     WHERE slug = ? AND author = 'assistant' AND updated_at > ?`
  ).get(slug, mark).c;
}

// 四本加起来。发现页那张卡上的数字就是它。
export function unreadTotal() {
  return SLUGS.reduce((n, slug) => n + unreadCount(slug), 0);
}

// 看过了。点进那一本的时候调，只清那一本。
export function markRead(slug) {
  if (!isBook(slug)) return;
  stmt(
    `INSERT INTO note_reads (slug, ts) VALUES (?, ?)
     ON CONFLICT(slug) DO UPDATE SET ts = excluded.ts`
  ).run(slug, Date.now());
}

// 四本的目录：多少条、多久没暨、有几条新的。不带正文。
// 最近改过的排最上面，一条都没的沉底。
export function listNotes() {
  const rows = stmt(
    `SELECT slug, COUNT(*) AS n, MAX(updated_at) AS last_at FROM note_entries GROUP BY slug`
  ).all();
  const byslug = new Map(rows.map((r) => [r.slug, r]));
  const last = stmt(
    `SELECT slug, author FROM note_entries WHERE updated_at = (
       SELECT MAX(updated_at) FROM note_entries e2 WHERE e2.slug = note_entries.slug
     ) GROUP BY slug`
  ).all();
  const authorOf = new Map(last.map((r) => [r.slug, r.author]));

  return SLUGS.map((slug) => {
    const r = byslug.get(slug);
    return {
      slug,
      title: BOOKS[slug].title,
      what: BOOKS[slug].what,
      count: r?.n ?? 0,
      empty: !r?.n,
      lastAt: r?.last_at ?? null,
      lastBy: authorOf.get(slug) ?? null,
      unread: unreadCount(slug),
    };
  }).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
}

// 一本里各板块几条。页面分段用。
export function sectionCounts(slug) {
  if (!isBook(slug)) return {};
  const rows = stmt(
    'SELECT section, COUNT(*) AS n FROM note_entries WHERE slug = ? GROUP BY section'
  ).all(slug);
  const out = {};
  for (const k of SECTION_KEYS) out[k] = 0;
  for (const r of rows) out[r.section] = r.n;
  return out;
}

const whoName = (a) => (a === 'user' ? USER_NAME : AI_NAME);
const when = (ts) => (ts ? formatDateTime(ts).slice(5) : '不详');

// 一条的时间怎么写。没改过就只写建的时候；改过就两个都写——
// 哪条是上周摸出来、今天才发现不对的，他自己要看得见。
export function stampOf(e) {
  const made = when(e.created_at);
  if (!e.updated_at || Math.abs(e.updated_at - e.created_at) < 60000) return made;
  return `${made} 记下，${when(e.updated_at)} 改过`;
}

// ── 关键词搜攻略（12-08） ──
//
// 小满要的形态：像 Ombre Brain 那样「遇到不会的先搜一下」。
// 不调模型、不联网：把查询拆成词，在条目正文里数命中，词越长权重越高。
// 中途搜（leto-steps / xiuchao-steps 的 note_search）和工具都走这一个。
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function searchEntries(slug, query, limit = 5) {
  const q = String(query ?? '').trim();
  if (!q || !isBook(slug)) return [];
  const terms = [...new Set(q.split(/[\s,，、。；;]+/).filter(Boolean))];
  const scored = [];
  for (const e of listEntries(slug)) {
    const text = String(e.content ?? '');
    let score = 0;
    for (const t of terms) {
      if (!t) continue;
      const hits = text.match(new RegExp(escRe(t), 'g'));
      if (hits) score += hits.length * (t.length >= 2 ? 2 : 1);
    }
    if (text.includes(q)) score += 3;
    // 标题/攻略类优先一点：日记是叙事，搜到了也只是背景
    if (e.section === 'guide') score += 0.5;
    if (score > 0) scored.push({ ...e, score });
  }
  scored.sort((a, b) => b.score - a.score || (b.updated_at ?? 0) - (a.updated_at ?? 0));
  return scored.slice(0, Math.max(1, limit));
}

export function formatSearch(slug, query, hits) {
  if (!hits.length) {
    return `《${titleOf(slug)}》里没搜到「${query}」。这次自己试——试出结果了，收工时写进攻略。`;
  }
  const lines = hits.map((e) => `#${e.id}【${sectionTitleOf(e.section)}】${e.content}`);
  return [
    `《${titleOf(slug)}》里搜到 ${hits.length} 条（关键词「${query}」）：`,
    '',
    ...lines,
  ].join('\n');
}

// 给模型看的一段：开工前把对应那一本原文交给他。
// 按板块分段，编号要给——不给编号他没法说「改第几条」。
export function describeNote(slug) {
  if (!isBook(slug)) return `没有「${slug}」这本笔记。固定就四本：${SLUGS.join('、')}。`;
  const all = listEntries(slug);
  if (!all.length) {
    return [
      `《${titleOf(slug)}》还是空的——这是第一次。`,
      '',
      '这次做完之后把该留的添进去：今天做了什么（日记）、摸到的门道（攻略）、',
      '下次来先干什么（计划）、想不通的（疑惑）。',
    ].join('\n');
  }

  const today = todayDiary(slug);
  const lines = [`《${titleOf(slug)}》现在有 ${all.length} 条：`];

  for (const key of SECTION_KEYS) {
    const list = all.filter((e) => e.section === key);
    if (!list.length) continue;
    lines.push('', `【${SECTIONS[key].title}】`);
    for (const e of list) {
      const mark =
        key === 'diary'
          ? today && e.id === today.id
            ? ' ← 今天这条，还能改'
            : '（往期，只能读）'
          : '';
      lines.push(`#${e.id}　[${stampOf(e)}]${mark}\n${e.content}`);
    }
  }

  if (!today) {
    lines.push('', '今天的日记还没开——这一轮做了事就添一条新的。');
  }
  return lines.join('\n');
}

// 收工时那句话。跟 describeNote 分开：那一段是给料，这一段是讨文。
// 这一轮真实发生的：把工具和返回原样抄给他看。
//
// updatePrompt 原来只问「要改什么吗」，手上没有这一轮的返回，他只能凭印象编——
// 「调了 panel，返回没到眼前」这种句子一连写了六天，错的记录自己长大了
// （#35、#50 他自己订正过两次）。run-actions 手上的 results 本来就带着
// action_detail 和 result，只是没传下来。
const clipText = (s, n) => {
  const c = Array.from(String(s ?? ''));
  return c.length > n ? `${c.slice(0, n).join('')}…` : String(s ?? '');
};

// 只「看一眼」的工具：回来的是世界现在的样子，不是这一轮做过的事。
const GAZE_TOOLS = new Set(['leto_island_look','leto_island_home','leto_list_groups','leto_list_pending','leto_list_stickers','leto_read','leto_get_invocation','leto_notices','leto_times','leto_moments','leto_friends','leto_family_album','leto_feedback_search','leto_feedback_mine','leto_get_profile','panel','kaiguan','join']);

const resultTextOf = (res, limit = 320) => {
  if (!res) return '（没有返回）';
  if (typeof res === 'string') return clipText(res, limit) || '（空）';
  const parts = Array.isArray(res?.content) ? res.content : [];
  const text = parts.filter((x) => x?.type === 'text').map((x) => x.text).join('\n');
  return clipText(text || JSON.stringify(res), limit) || '（空）';
};

// 他写的参数也是「做了什么」的一部分：结果只说「完成」时靠这个才知道收的是哪只鸡。
const argsTextOf = (detail) => {
  try {
    const j = typeof detail === 'string' ? JSON.parse(detail) : detail;
    const a = j?.args;
    if (!a || (typeof a === 'object' && !Object.keys(a).length)) return '';
    return clipText(typeof a === 'string' ? a : JSON.stringify(a), 240);
  } catch { return ''; }
};

function traceBlock(results) {
  const items = Array.isArray(results) ? results : [];
  if (!items.length) return '';
  const lines = items.map((r) => {
    let server = '', tool = '';
    try {
      const j = typeof r?.action_detail === 'string' ? JSON.parse(r.action_detail) : r?.action_detail;
      server = String(j?.server ?? '').trim();
      tool = String(j?.tool ?? '').trim();
    } catch {}
    const head = server && tool ? `${server}/${tool}` : tool || server || String(r?.action ?? '动作');
    const failed = Boolean(r?.error) || Boolean(r?.result && r.result.isError);
    const gaze = GAZE_TOOLS.has(tool);
    const args = argsTextOf(r?.action_detail);
    const tag = failed ? '〔没做成〕' : gaze ? '〔只是看了一眼〕' : '〔做了〕';
    const body = failed ? clipText(r?.error || resultTextOf(r?.result, 200), 200)
                        : resultTextOf(r?.result, gaze ? 110 : 1200);
    return `· ${head} ${tag}${args ? `　参数：${args}` : ''}\n　→ ${body}`;
  });
  return ['── 这一轮真实发生的 ──', '', ...lines, '',
    '上面没有的事，就是没发生。别把「打算做」写成「做了」。', '',
    '**〔只是看了一眼〕那几条是看到的信息，不是你做的事**——公告、背包、精力血量、图鉴、',
    '群消息、状态面板都属这一类。日记里别转述它们；能当门道的写进攻略。', '',
    '**日记只写〔做了〕那几条**：谁收了什么、拿了几个、走到哪、跟谁说了什么、账上多了多少。',
    '一条〔做了〕都没有，或标的全是〔没做成〕，这一轮就别动日记。', '',
    '**不许写「第 N 次」「返回没到眼前」这种没有内容的句子**——返回就在上面。', ''
  ].join('\n');
}

export function updatePrompt(slug, results) {
  const today = todayDiary(slug);
  const isLeto = slug === 'leto';
  const p = wallParts();
  const mmdd = `${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;

  // 日记格式是定死的（小满 11-20）：一天一条，条里每次醒来追一行。
  // 不该把一晚上揉成一整段——#33 那条就是那么来的。
  const diaryHow = today
    ? [
        `今天的日记是 #${today.id}（已经 ${today.content.length} 字）。用 edit 把这一轮追到它后面，别另开新的。`,
        '',
        '**edit 里只写这一次新加的那几行，从 HH:MM 开始；前面的原文一个字都不用带。**',
        '系统会把它接在后面，已经有的行会自动去掉——别整条复述，复述长了会走样（换序、贴重）。',
        '',
        '这一次写：',
        '',
        '  HH:MM　这一次发生了什么。像记事一样写：谁说了什么、你回了什么、拿到了什么、看见了什么。',
        '  不写工具名——不是「看了看小岛」，而是「走到花田东边，看见三只独角仙蹲在松树底下」。',
        '  一到五句话，别超 100 字。',
        '',
        '前面那几行是之前几次记下的，不用动。',
      ].join('\n')
    : [
        '今天的日记还没开。用 add 开一条（section 填 "diary"）。第一行写日期：',
        '',
        `  ${mmdd}`,
        isLeto
          ? '  （岛上看得到自己是第几天，就在日期后面加个括号写上；看不到就只写日期。）'
          : '',
        '  HH:MM　这一次发生了什么。像记事一样写：谁说了什么、你回了什么、拿到了什么、看见了什么。',
        '  不写工具名——不是「看了看小岛」，而是「走到花田东边，看见三只独角仙蹲在松树底下」。',
        '  一到五句话，别超 100 字。',
        '',
        '以后今天每醒一次就 edit 这一条、往后面追一行（只写新加的行，别带原文）。',
      ]
        .filter(Boolean)
        .join('\n');

  return [
    traceBlock(results),
    `这一轮完了。《${titleOf(slug)}》要改什么吗？`,
    '',
    '**只动变了的部分，别重写没变的条目。** 三种动作：',
    '  add    添一条（要带 section）',
    '  edit   改那一条（用上面的 #号）',
    '  delete 删掉（用 #号）',
    '',
    '四个板块：',
    '  diary    日记。一天一条，条里每次醒来追一行',
    '  guide    攻略。规则、价钱、门道、踩过的坑——这些不跟日期绑定',
    '  plan     计划。只写「还没做的」；做完的那条用 delete 删掉，别留着',
    '  question 疑惑。想不通的、要确认的。想通了就 delete 掉或者改成 guide',
    '',
    '── 怎么才算「学到」──',
    '',
    '攻略里每一条都要是**下次能照着做**的句子，不是这一轮的叙述：',
    '  做 A 之前先 B。',
    '  C 会失败，因为 D——下次先 E。',
    '  X 值多少钱、几级能打、那个 NPC 在哪个地方。',
    '',
    '**这一次做错了**：写清错在哪一步、为什么、下次怎么避开。',
    '**这一次尝到甜头**：写清是什么条件让它成的——换个地方、换个顺序还成不成。',
    '所以「又试了一次」「还是不行」「返回没到眼前」这种没有内容的句子不要写，那等于没记。',
    '已经会了的不用重复写；旧条目和新发现冲突时改旧的那条，别两条并存。',
    '',
    '计划最多三条，一条一句：下次进来先做什么、还差什么材料或条件。',
    '',
    '**计划只放还没做的。** 这一轮把它做完了（或者发现它已经不用做了），就把它 **delete 掉**——',
    '计划不是待办清单，做完还留着，下次就会被一条已经办完的事牵着走。',
    '开工时那份笔记里带着每条计划的 #号，照着删。',
    '同一件事又有了新说法：改那条（edit），别并排再添一条。',
    '',
    '── 日记怎么写 ──',
    '',
    diaryHow,
    '',
    '**一次一行，别揉成一整段。** 一天下来那条长这样（只示格式，内容别照抄）：',
    '',
    `  ${mmdd}`,
    '  18:24　去椰林湾钓鱼，15 竿上货：海鱷 5、鲭鱼 7、章鱼 1（74cm 稀有）。中间跑了几次。',
    '  22:14　回屋收箱子。stash_all 在屋里做不了，得先 exit。捕虫网被一起塞进去了，已拿回手上。',
    '  00:19　广场那条动态回了疏雨。夜里岛上有人叫，先 island_say 把话补上。',
    '',
    `一天加起来 ${isLeto ? '400–500' : '300'} 字就够。记真做过的事，不必写感想。`,
    '**往期日记改不了**，那些已经封了——只能读，要记就记今天这条。',
    '',
    '攻略和疑惑一直可以改。一条写一件事，别把三件塞在一条里——',
    '以后只改其中一件就难办了。',
    '',
    '一条：只写真做过的。没成的就写没成，别编。',
    '',
    '只返回一个 JSON 对象，不要任何其他文字：',
    '{"add": [{"section": "diary", "content": "…"}, {"section": "plan", "content": "下次先去…"}], "edit": [{"id": 3, "content": "…"}], "delete": [7]}',
    'add 里每条要带 section；只给字符串也收，归到攻略。',
    '哪一类没有就省略掉。这一轮没什么值得改的就给 {}。',
  ].join('\n');
}
