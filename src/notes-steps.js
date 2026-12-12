// 开工前读那一本，收工只改变了的那几条。
//
// 小满 2026-11-15：「他们的唤醒步骤得先看笔记，执行动作，更新笔记」
// 允朱：「我自己写，玩完就��，不等你说。但有一条：写之前得真做完，不能先编」
//
// ── 挂在哪里 ──
//
// run-actions.js 的 runActions 里：所有动作都要过那一道，是唯一能
// 同时看到「要做什么」和「做完了没」的位置。
//   openNote()  → pickActions 之后、executeAction 之前，把那一本推进 messages
//   closeNote() → 所有动作和续步都走完之后，讨一份改动
//
// 为什么不放 decide.js：那边问「做什么」的时候还不知道他要选哪个游戏，
// 四本全推进去就是四倍浪费，而且违背「一次只读一本」。
//
// ── 收工只改变了的 ──
//
// 第一版是讨一篇整篇重写。小满：「会不会工程太大，只需要新增和修改呀」
// 现在讨的是一份 {add, edit, delete}，没变的条目一个字不动。
//
// ── 三类板块（11-19） ──
//
// add 每条带 section：diary 日记、guide 攻略、question 疑惑。
// 日记一天一条：今天已经有了就不再开新的（改归攻略），要追就 edit 那一条。
// 往期日记 editEntry 会抛，这边接住并记一行——不让它带崩整轮。
//
// ── 几条规矩 ──
//
// 1. 一次只读一本。一轮里碰了两个游戏（比如花园加上班）只读第一个的。
// 2. 中间那几步（continueXxx）不再回头读，靠眼前上下文。
// 3. 没真做成就不写：动作全失败或者他返回空，就什么都不动。
import { askJson } from './decide.js';
import { isBookEnabled } from './notes-books.js';
import {
  isBook,
  isSection,
  titleOf,
  sectionTitleOf,
  addEntry,
  editEntry,
  deleteEntry,
  getEntry,
  listEntries,
  describeNote,
  updatePrompt,
  todayDiary,
  canEdit,
} from './notes.js';
import { tier2KindOf } from './budget.js';

// 闭关：.env 里 NOTES_ENABLED=0 就整套不走，回到没笔记本之前的样子。
const ENABLED = !/^(0|false|off|no)$/i.test(String(process.env.NOTES_ENABLED ?? '').trim());

// 一轮最多添几条。不设的话他兴头上来一次写二十条，笔记就成日记了。
const MAX_ADD = 8;

// ── 攻略查重（12-08） ──
//
// 小满：「他攻略会写重复的内容」。同一个门道换个说法又添一条，
// 十几次之后攻略里全是「钓鱼要先走到水边」的五个版本，注入的 token 也跟着涨。
// 所以添之前先跟这一本同一板块的旧条目比一遍：够像就不添，把新的并进旧那条。
const DUP_THRESHOLD = 0.72;

function bigrams(s) {
  const t = String(s ?? '').replace(/\s+/g, '');
  const out = new Set();
  for (let i = 0; i < t.length - 1; i += 1) out.add(t.slice(i, i + 2));
  return out;
}

function similarity(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const x of A) if (B.has(x)) hit += 1;
  return hit / (A.size + B.size - hit);
}

// 并进旧那条：谁的内容包含谁就用长的，两边都有新东西才拼接。
function mergeText(oldText, newText) {
  const a = String(oldText ?? '').trim();
  const b = String(newText ?? '').trim();
  if (!a) return b;
  if (!b) return a;
  if (a.includes(b)) return a;
  if (b.includes(a)) return b;
  return `${a}\n${b}`;
}

// 在这一本同一板块里找最像的一条。没有够像的返回 null。
function findSimilar(slug, section, text) {
  let best = null;
  let bestScore = 0;
  const head = String(text ?? '').replace(/\s+/g, '').slice(0, 14);
  for (const e of listEntries(slug, section)) {
    if (e.section === 'diary') continue;
    // 12-09：同一件事换个说法写两遍，字面相似度常常到不了 0.72
    // （比如两条「星光晶每天全岛只有一颗…」）。开头的十几字一样，就当同一条。
    const oldHead = String(e.content ?? '').replace(/\s+/g, '');
    if (head.length >= 10 && (oldHead.includes(head) || head.includes(oldHead.slice(0, 14)))) {
      return e;
    }
    const score = similarity(e.content, text);
    if (score > bestScore) {
      bestScore = score;
      best = e;
    }
  }
  return bestScore >= DUP_THRESHOLD ? best : null;
}

// 这一轮要动哪本笔记。没碰那四个游戏就返回 null。
//
// 靠 budget.js 的 tier2KindOf 认：它的 TIER2_KINDS 正好就是这四个
//（xiuchao / garden / workkk / leto），和 notes.js 的 slug 对得上。
// 自己再写一遍判别就是两处各读一遍 .env，那是 Proof 两个 TTL 那类坑的源头。
//
// 注：被 Leto 叫醒那轮不走这儿——run-actions.js 那边直接认 leto 这本，
// 因为那轮不经过 2 级分级（见那里的 letoWake ? "leto" : bookForActions）。
export function bookForActions(list) {
  if (!ENABLED) return null;
  for (const item of Array.isArray(list) ? list : []) {
    const detail =
      typeof item?.action_detail === 'string'
        ? item.action_detail
        : JSON.stringify(item?.action_detail ?? '');
    const kind = tier2KindOf(item?.action, detail);
    if (kind && isBook(kind) && isBookEnabled(kind)) return kind;
  }
  return null;
}

// 开工前：把那一本推进对话。返回新的 messages（原数组不动）。
//
// 这儿不再问模型一轮——只是把料摆进去，省一次调用。
// 它以 user 身份追在最后，前面的 system + user + 他刚才那一答原样不动，
// 前缀缓存照样命中。
export function openNote(slug, messages) {
  if (!ENABLED || !slug || !isBook(slug) || !isBookEnabled(slug) || !Array.isArray(messages)) return messages;
  const body = [
    '开工前先看一眼你自己的笔记。',
    '',
    describeNote(slug),
    '',
    '这是你上次留给自己的：日记是那几天做过的事，攻略是摸到的门道，',
    '计划是上次说好这次先干什么，疑惑是还没想通的。',
    '',
    '读完先给自己定一句：这次照哪几条来、要试什么新的。',
    '**别把已经摸清的路再趟一遍**——笔记里写过的顺序、价钱、失败条件，直接照着做；',
    '碰上新东西再当场试，试完回来写进去。',
    '',
    '跟笔记不一样的以眼前为准（那边可能改过），做完了再回来改那几条。',
  ].join('\n');
  console.log(`notes: 开工前读了《${titleOf(slug)}》`);
  return [...messages, { role: 'user', content: body }];
}

// 收工：讨一份改动，只动变了的那几条。did 是这一轮真做成了事没有。
//
// 没做成就不写（允朱：「写之前得真做完，不能先编」）。
// 这是一次额外的模型调用，所以只在真干过活的那一轮花。
export async function closeNote(slug, messages, { did = true, results = null } = {}) {
  if (!ENABLED || !slug || !isBook(slug) || !isBookEnabled(slug)) return;
  if (!Array.isArray(messages) || !messages.length) return;
  if (!did) {
    console.log(`notes: 这一轮《${titleOf(slug)}》没真做成什么，不写`);
    return;
  }

  let parsed;
  try {
    const out = await askJson([...messages, { role: 'user', content: updatePrompt(slug, results) }]);
    parsed = out?.parsed;
  } catch (err) {
    console.error(`notes: 《${titleOf(slug)}》问改动失败，这次不写了`, err.message);
    return;
  }
  if (!parsed || typeof parsed !== 'object') {
    console.log(`notes: 《${titleOf(slug)}》返回的不是一份改动，这次不写`);
    return;
  }

  const done = { added: 0, edited: 0, deleted: 0 };

  // 添。超过 MAX_ADD 的截掉——一轮写二十条那是日记，不是给下次的说明书。
  //
  // 每条可以是字符串，也可以是 {section, content}。只给字符串就归攻略
  //（notes.js 的 DEFAULT_SECTION）。
  const add = Array.isArray(parsed.add) ? parsed.add : [];
  let diaryOpened = Boolean(todayDiary(slug));
  for (const raw of add.slice(0, MAX_ADD)) {
    let text = '';
    let section;
    if (typeof raw === 'string') {
      text = raw.trim();
    } else if (raw && typeof raw === 'object') {
      text = String(raw.content ?? '').trim();
      if (isSection(raw.section)) section = String(raw.section).trim();
    }
    if (!text) continue;

    // 日记一天一条。今天已经有了还要开新的，归到攻略——
    // 丢掉更差，那是他真写下的东西。
    if (section === 'diary' && diaryOpened) {
      console.log(`notes: 《${titleOf(slug)}》今天的日记已经有了，这条归到攻略`);
      section = 'guide';
    }

    // 计划只收「还没做的」：带完成标记的不入库，免得待办里躺一堆办完的事。
    // 12-09 小满：「笔记本的计划完成了就删掉」。
    if (section === 'plan' && /(?:✅|✔|已完成|已经做完|做完了|搞定了|办完了)/.test(text)) {
      console.log(`notes: 《${titleOf(slug)}》这条计划写着已经完成，不入库：${text.slice(0, 30)}`);
      continue;
    }

    // 攻略/疑惑查重：够像就并进旧那条，不再添新的（见 DUP_THRESHOLD）
    if (section !== 'diary') {
      const dup = findSimilar(slug, section ?? 'guide', text);
      if (dup) {
        try {
          editEntry(dup.id, mergeText(dup.content, text), 'assistant');
          done.edited += 1;
          console.log(
            `notes: 《${titleOf(slug)}》和 #${dup.id} 撞了（相似 ${similarity(dup.content, text).toFixed(2)}），并进旧那条`
          );
          continue;
        } catch (err) {
          console.error(`notes: 《${titleOf(slug)}》并进 #${dup.id} 没成，改成新添一条`, err.message);
        }
      }
    }

    try {
      const r = addEntry(slug, text, 'assistant', section);
      if (r.section === 'diary') diaryOpened = true;
      done.added++;
    } catch (err) {
      console.error(`notes: 《${titleOf(slug)}》添一条没成`, err.message);
    }
  }
  if (add.length > MAX_ADD) {
    console.log(`notes: 《${titleOf(slug)}》这轮想添 ${add.length} 条，只收了前 ${MAX_ADD} 条`);
  }

  // 改。只能改这一本里的——编号是全库唯一的，不拦的话他随手写个 #3
  // 可能改到别的本子里去。
  //
  // 往期日记 editEntry 会抛（notes.js 的 canEdit），这儿先自己拦一道，
  // 这样日志里写清楚是「封了」而不是一句笼统的异常。
  const edits = Array.isArray(parsed.edit) ? parsed.edit : [];
  for (const e of edits) {
    const id = Number(e?.id);
    const text = String(e?.content ?? '').trim();
    if (!Number.isInteger(id) || !text) continue;
    const before = getEntry(id);
    if (!before) {
      console.log(`notes: 《${titleOf(slug)}》要改 #${id}，但没这条，跳过`);
      continue;
    }
    if (before.slug !== slug) {
      console.log(
        `notes: 《${titleOf(slug)}》要改 #${id}，但那条在《${titleOf(before.slug)}》里，跳过`
      );
      continue;
    }
    if (!canEdit(before)) {
      console.log(`notes: 《${titleOf(slug)}》#${id} 是往期日记，已经封了，没改`);
      continue;
    }
    try {
      editEntry(id, text, 'assistant');
      done.edited++;
    } catch (err) {
      console.error(`notes: 《${titleOf(slug)}》改 #${id} 没成`, err.message);
    }
  }

  // 删。同样只能删这一本里的。往期日记也不让删——封了就是封了。
  const dels = Array.isArray(parsed.delete) ? parsed.delete : [];
  for (const raw of dels) {
    const id = Number(raw);
    if (!Number.isInteger(id)) continue;
    const before = getEntry(id);
    if (!before) {
      console.log(`notes: 《${titleOf(slug)}》要删 #${id}，但没这条，跳过`);
      continue;
    }
    if (before.slug !== slug) {
      console.log(
        `notes: 《${titleOf(slug)}》要删 #${id}，但那条在《${titleOf(before.slug)}》里，跳过`
      );
      continue;
    }
    // 日记（今天和往期都算）只能追加，不能删。
    // 12-08：他会把今天那条删掉再 add 一条新的，前面追过的几行就跟着没了。
    // 往期本来就是封的；今天这条也一起锁，要改就 edit 在末尾追。
    if (before.section === 'diary') {
      console.log(`notes: 《${titleOf(slug)}》#${id} 是日记，只能追加不能删，跳过`);
      continue;
    }
    deleteEntry(id);
    done.deleted++;
  }

  if (!done.added && !done.edited && !done.deleted) {
    // 空回复是合法的：不必每次都写点什么。
    console.log(`notes: 他说《${titleOf(slug)}》这轮没什么要改的`);
    return;
  }
  console.log(`notes: 《${titleOf(slug)}》添 ${done.added} 改 ${done.edited} 删 ${done.deleted}`);
}

export function notesConfigSummary() {
  return ENABLED
    ? `笔记本：开工前读、收工只改变了的（一轮最多添 ${MAX_ADD} 条）`
    : '笔记本：已关（NOTES_ENABLED=0）';
}
