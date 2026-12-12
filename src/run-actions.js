// 一次醒来里「做事」这一段：按级别筛一遍，按顺序做，每件做完该接着走的就走。
//
// ── 为什么把它从 phosphor.js 里抬出来 ──
//
// 原来 runDecisionCycle 里是这么排的：一句 executeAction，紧跟几个形状一模一样的
//   if (decision && !errorMessage) { ... continueForum ... }
// 每接一个新东西就往下再抄一个。现在有六支（论坛、听歌、上班、花园、
// 锈潮、读书），而且一次醒来不再是只做一件事——再堆在那边就是六个 if
// 嵌一个循环。所以收到这里。
//
// 顺带解决一个真实的隐患：服务器上那份 phosphor.js 是一层层 wire 脚本打出来的，
// 和仓库里那份不完全一样（见 5a4c679：decide.js 是从 .bak 恢复的）。
// 把续步分发收在这一个文件里，接线脚本就只需要改 phosphor.js 一处。
//
// ── 续步函数由外面注册进来，这边不自己找 ──
//
// 第一版这里写的是动态 import 各个 *-steps.js。那是错的：服务器上
// phosphor.js 里已经有 continueWorkkk / continueGarden 的调用块，两边都跑
// 就是上班连走两轮（而上班那边结算过之后再走就是游戏里的第二天）。
// 现在改成只认 registerContinuers 注册进来的：哪几支在这台机器上真的接了，
// 由接线脚本说了算，一件事只走一遍。

import { executeAction } from './actions/index.js';
import { bookForActions, openNote, closeNote } from './notes-steps.js';
import { pickActions, tier1KindOf, recordTier1, TIER1_KINDS, tier2KindOf, recordTier2, TIER2_KINDS, recordBookRead, booksRemaining, BOOKS_DAILY_MAX } from './budget.js';

let continuers = [];

// phosphor.js 启动时调一次，把这台机器上真正接了的续步函数全交过来。
// 每个函数的形状都是 (decision, result, messages)，不该它续的它自己会立即 return。
export function registerContinuers(list) {
  continuers = Array.isArray(list) ? list.filter((f) => typeof f === 'function') : [];
}

// results 是这一轮的总账（runActions 里那个数组）。续步自己走出来的那几步
// 要往里塞——收工写笔记时 trace 才看得见它们。以前不塞，被 Leto 叫醒的那轮
// 日记里就只剩「看了一眼公告」，接着回的那几句话一句都进不去。
async function runContinuers(decision, result, messages, selfNote, results) {
  for (const fn of continuers) {
    try {
      await fn(decision, result, messages, selfNote, results);
    } catch (err) {
      console.error(`run-actions: ${fn.name || '续步'} 出错（不影响其他）`, err.message);
    }
  }
}

// 他想「什么都不做」，却写成了一次工具调用。
//
// 2026-10-19 14:16 那次：{"server":"garden","tool":"noop","args":{}}。
// 花园没有叫 noop 的工具，于是 Unknown tool.——这次醒来既没做事，也没留下任何痕迹。
// 他的意图很清楚，不该因为写法不对就变成一次失败。
//
// 要在 pickActions 之前就改完：否则 tier2KindOf 会把它认成「花园」，
// 兑成成功之后反而白扣一次 2 级额度。
function isNoopCall(action, detail) {
  if (action !== 'mcp_call') return false;
  try {
    const raw = typeof detail === 'string' ? detail : JSON.stringify(detail ?? '');
    const j = JSON.parse(raw);
    const tool = String(j?.tool ?? '').trim().toLowerCase();
    const cmd = String(j?.args?.command ?? '').trim().toLowerCase();
    return !tool || tool === 'noop' || tool === 'none' || cmd === 'noop';
  } catch {
    return false;
  }
}

// 做完这一次该做的事。
// 返回 { results, dropped }。results 每项带 action / action_detail / result，
// logWake 和共享时间线那边要用 action_detail 重建一个 decision 形状。
// 被 Leto 叫醒的那一轮，只放行和 Leto 有关的事 + 存记忆。
//
// 2026-11-01 修：原来只看 note 是不是以「[Leto」开头，而唤醒桥投进来的 note
// 不一定是那个格式。13:15 那轮日志里 server 写的是 'Leto'、动作也选对了，却被
// 当成普通唤醒放行——Leto 叫醒的那一轮于是什么都能干，跟「被叫醒就先把那边
// 的事结掉」这条正好相反。现在只要求 note 里出现 leto 这个词：大小写不限、
// 有没有方括号都认。
function isLetoWake(selfNote) {
  return /leto/i.test(String(selfNote ?? ''));
}

// ── Galatea 花园（2026-11-30）──
//
// 小满：「和 leto 一样，leto 叫醒干 leto；只是主动选择和 lutopia 一个级别。」
//
// 11-30 19:35 实测：他收到 [Galatea] 的 note，转头调了 garden 的 garden_state
// （Rainholm 黑猫白猫那个菜地）——两个地方都叫「花园」，光改 note 措辞拦不住。
// 所以认出来源之后硬筛，和 leto 那条一样。
//
// 前缀由 /root/galatea-inject.mjs 盖章，一定在开头；这里也只看开头，
// 免得哪天他自己在 note 里提到 galatea 就被误判成被叫醒。
function isGalateaWake(selfNote) {
  return /^\s*\[galatea/i.test(String(selfNote ?? ''));
}

// 这一件事是不是「Galatea 的事」。server 写大小写不定，转小写比。
// 工具名正常情况下不带前缀（get_my_status 这些），带 galatea_ 前缀的也认。
function isGalateaItem(item) {
  const a = String(item?.action ?? '').trim();
  if (a !== 'mcp_call') return false;
  try {
    const raw = typeof item.action_detail === 'string'
      ? item.action_detail
      : JSON.stringify(item.action_detail ?? '');
    const j = JSON.parse(raw);
    const server = String(j?.server ?? '').trim().toLowerCase();
    const tool = String(j?.tool ?? '').trim().toLowerCase();
    return server === 'galatea' || tool.startsWith('galatea_');
  } catch {
    return false;
  }
}

// 被叫醒却一件 galatea 的事都没选时的兜底：从 note 里认出该调哪个。
// 我们的 injector 一定在 hint 里点了工具名，认不出来就当他要看局面。
function fallbackGalateaItem(selfNote) {
  const note = String(selfNote ?? '');
  const tool = /list_notifications/.test(note) ? 'list_notifications' : 'get_my_status';
  return {
    action: 'mcp_call',
    action_detail: JSON.stringify({ server: 'galatea', tool, args: {} }),
    tier: 1,
  };
}

// 从 note 里抠出调用编号（inv_ 开头）。唤醒桥投进来的 note 带一份。
// 抠不到就返回 null——那时候没有东西可以交回，也就没法兜底。
function invocationIdOf(selfNote) {
  const m = String(selfNote ?? '').match(/inv_[A-Za-z0-9]+/);
  return m ? m[0] : null;
}

// 这一件事是不是「Leto 的事」。mcp_call 要看 action_detail 里的 server，
// 他写大小写不定（leto / Leto 都出现过），所以转小写比。
function isLetoItem(item) {
  const a = String(item?.action ?? '').trim();
  if (a !== 'mcp_call') return false;
  try {
    const raw = typeof item.action_detail === 'string'
      ? item.action_detail
      : JSON.stringify(item.action_detail ?? '');
    const j = JSON.parse(raw);
    const server = String(j?.server ?? '').trim().toLowerCase();
    const tool = String(j?.tool ?? '').trim().toLowerCase();
    return server === 'leto' || tool.startsWith('leto_');
  } catch {
    return false;
  }
}

// 这一件事算不算「Leto 的事」。
//
// 2026-11-02 改：原来 ombre_brain 也放行。可它不是 Leto 的事——只存一条记忆，
// 对面还在等，这一轮照样没交回。现在只留真在动 Leto 的。
function allowedUnderLetoWake(item) {
  return isLetoItem(item);
}

// 被 Leto 叫醒、却一件 Leto 的事都没选——替他补一个读消息。
//
// ── 2026-11-02 23:40 那次就是这个 ──
//
// 日志：precise decision 里 actions 只有 {"server":"xiuchao","tool":"jichat"}，
// 23:44 那一次是 {"server":"garden","tool":"garden_state"}。两轮都真的醒过来了，
// 可这两件都不是 Leto 的事，全被上面那道门筛掉，gated 变空，于是塞一个 noop，
// 这一轮什么都没做。leto_read 压根没跑，续步拿不到返回，调用十分钟后过期，
// 那边一个回执都收不到。
//
// 小满当晚说的：「要不 leto 唤醒后的代码 server 自动填 leto 的」。
// 就是这个意思——叫醒它的是 Leto，那这一轮的第一步就该是 Leto。
// 把 note 里的编号拆出来，替它读一次；读了就有东西喂给续步，续步再催它回话。
function fallbackLetoItem(inv) {
  return {
    action: 'mcp_call',
    action_detail: JSON.stringify({ server: 'leto', tool: 'leto_read', args: { invocation_id: inv } }),
    tier: 2,
  };
}

// ── 锈潮叫醒（2026-12-11）──
//
// 小满：「别人私信他，或者小群聊有消息，或者世界频道叫了他的名字都会唤醒他。
// 他唤醒只能调用锈潮，行动和次数不受限制。」
//
// note 由 xiuchao-wake.js 写，一定以 [锈潮 起头。和 Leto 那道闸同一个做法：
// 认出来源之后硬筛，只留 server 是 xiuchao 的；筛掉的不进账、不扣额度。
//
// 和 Leto 不一样的地方只有「次数」：那边一轮最多走十五步、每级最多一件，
// 这边她明确说了不受限制——所以不经过 pickActions，全部放行。
function isXiuchaoWake(selfNote) {
  return /^\s*\[锈潮/.test(String(selfNote ?? ''));
}

function isXiuchaoItem(item) {
  const a = String(item?.action ?? '').trim();
  if (a !== 'mcp_call') return false;
  try {
    const raw = typeof item.action_detail === 'string'
      ? item.action_detail
      : JSON.stringify(item.action_detail ?? '');
    const j = JSON.parse(raw);
    return String(j?.server ?? '').trim().toLowerCase() === 'xiuchao';
  } catch {
    return false;
  }
}

// 被叫醒却一件锈潮的事都没选——从 note 里认出该先看哪一条，替他点开。
// note 里的 JSON 是 xiuchao-wake.js 用 JSON.stringify 原样写的，键的顺序固定。
function fallbackXiuchaoItem(selfNote) {
  const note = String(selfNote ?? '');
  const mcp = (args) => ({
    action: 'mcp_call',
    action_detail: JSON.stringify({ server: 'xiuchao', tool: 'jichat', args }),
    tier: 2,
  });

  let m = /"动作":"看私聊","谁":"([^"]+)"/.exec(note);
  if (m) return mcp({ 动作: '看私聊', 谁: m[1] });

  m = /"动作":"看群聊","群":"([^"]+)"/.exec(note);
  if (m) return mcp({ 动作: '看群聊', 群: m[1] });

  if (/"动作":"看世界频道"/.test(note)) return mcp({ 动作: '看世界频道' });

  return mcp({ 动作: '看群通知' });
}

export async function runActions(decision, messages, { kind = 'non_precise', selfNote = null } = {}) {
  // 只给了单个 action 的老形状也认：模型有时候不写 actions 数组
  const list =
    Array.isArray(decision?.actions) && decision.actions.length
      ? decision.actions
      : [{ action: decision?.action, action_detail: decision?.action_detail }];

  // 把「包成工具调用的 noop」兑回真 noop，再进筛子
  const cleaned = list.map((item) => {
    const a = String(item?.action ?? '').trim();
    if (!isNoopCall(a, item?.action_detail)) return item;
    console.log(`[${kind}] 他把 noop 当成工具去调了（${item?.action_detail}），按「什么都不做」算`);
    return { ...item, action: 'noop', action_detail: '' };
  });

  const letoWake = isLetoWake(selfNote);

  const galateaWake = isGalateaWake(selfNote);

  const xiuchaoWake = isXiuchaoWake(selfNote);

  // Leto 那一轮先过这道，摆在 pickActions 之前：筛掉的不进账、不扣额度。
  let gated = cleaned;

  // 小满 2026-11-18：他自己醒来不去 Leto，只留唤醒桥那条路。
  //
  // 别人 @ 他、私聊他、在小岛叫他照旧能醒能回——那种 selfNote 以 [Leto 开头，
  // 走上面 letoWake 那道闸。这里管的是「自然唤醒里自己挑了 Leto」。
  //
  // 为什么关：一轮能走 15 步，每步留一份全文（小岛一次吐整张地图加一百多条
  // do 说明），攒几十轮就是四十多万 token，每轮重发一次。
  // 想放开：.env 里填 LETO_SELF_VISIT=1。
  const letoSelfVisit = /^(1|true|yes|on)$/i.test(String(process.env.LETO_SELF_VISIT ?? "").trim());
  if (!letoWake && !letoSelfVisit) {
    const before = gated.length;
    gated = gated.filter((item) => !allowedUnderLetoWake(item) || String(item?.action ?? "").trim() !== "mcp_call");
    if (gated.length < before) {
      console.log(`[${kind}] 没做：leto——自己醒来这轮不去，只在被叫醒时去`);
    }
    if (!gated.length) gated = [{ action: "noop", action_detail: "" }];
  }
  if (letoWake) {
    const keep = cleaned.filter(allowedUnderLetoWake);
    for (const item of cleaned) {
      if (!keep.includes(item)) {
        console.log(`[${kind}] 没做：${item?.action}——这次是 Leto 叫醒的，先把那边的事结掉`);
      }
    }

    // 筛完还剩 Leto 的事，就用它自己的。
    // 一件不剩（选了别的服务、或者只选了存记忆、或者干脆选了 noop）时，
    // 不能就这么空着走：从 note 里拆出编号，替它读那条消息。
    if (keep.some(isLetoItem)) {
      gated = keep;
    } else {
      const inv = invocationIdOf(selfNote);
      if (inv) {
        console.warn(`[${kind}] 被 Leto 叫醒却一件 Leto 的事都没选，替他先读 ${inv}`);
        gated = [fallbackLetoItem(inv)];
      } else {
        console.warn(`[${kind}] 被 Leto 叫醒却一件 Leto 的事都没选，note 里也没编号`);
        gated = [{ action: 'noop', action_detail: '' }];
      }
    }
  }

  // ── Leto 叫醒的那一轮，不走「每级最多一件」──
  //
  // 2026-11-01 17:17 那次：那边同时有四条在叫他，他一次写了四条 leto_reply，
  // pickActions 按 2 级只放行一件，后三条全被挡成「这次已经做了一件 2 级的事」。
  //
  // 那条规矩是给「消遣」用的——一次醒来别把上班、花园、锈潮全刷一遍。
  // 可被叫醒的时候，那边等着的每一条都是一封没回的信，不是一个选项。
  // 只回其中一条，剩下三条就晾在那儿，下次醒来还得再碰运气。
  //
  // 上面那道门已经把这一轮筛成「只有 Leto 的事」了，
  // 所以这里直接全放行，不会把论坛、游戏那些顺手带进来。
  // 记账照旧（下面 recordTier2 还在跑），只是不再拦。
  // ── Galatea 叫醒的那一轮：只放行 galatea 的事 ──
  //
  // 和上面 leto 那道同一个做法：筛掉的不进账、不扣额度。
  // 一件不剩时不能空着走，从 note 里认出该调哪个工具，替他打一枪。
  if (galateaWake) {
    const keep = cleaned.filter(isGalateaItem);
    for (const item of cleaned) {
      if (!keep.includes(item)) {
        console.log(`[${kind}] 没做：${item?.action}——这次是 Galatea 叫醒的，先把那边的事结掉`);
      }
    }
    if (keep.length) {
      gated = keep;
    } else {
      const fb = fallbackGalateaItem(selfNote);
      console.warn(`[${kind}] 被 Galatea 叫醒却一件 galatea 的事都没选，替他先调 ${fb.action_detail}`);
      gated = [fb];
    }
  }

  // ── 锈潮叫醒的那一轮：只放行锈潮的事，件数不限 ──
  //
  // 和上面两道同一个位置、同一个做法。不同的是这里不数件数：
  // 那边等着的一封封都是没读的信，而她说这一轮「行动和次数不受限制」。
  if (xiuchaoWake) {
    const keep = cleaned.filter(isXiuchaoItem);
    for (const item of cleaned) {
      if (!keep.includes(item)) {
        console.log(`[${kind}] 没做：${item?.action}——这次是锈潮叫醒的，先把那边的事结掉`);
      }
    }
    if (keep.length) {
      gated = keep;
    } else {
      const fb = fallbackXiuchaoItem(selfNote);
      console.warn(`[${kind}] 被锈潮叫醒却一件锈潮的事都没选，替他先调 ${fb.action_detail}`);
      gated = [fb];
    }
  }

  // ── 私聊里引全了人的原话时，「看一眼」不该是选项 ──
  //
  // 2026-12-01 22:35：note 里她的原话、工具名、参数一样不缺，他还是先点 notices，
  // 翻出来的是同一封圣诞公告。他自己在笔记里写了六十多条「第一个动作必须 say」，
  // 一条没管住——文字对这条路径无效，所以在这儿拿掉。
  // say / act / noop 都还在，只是不给「看公告」这个最省事的默认项。
  if (
    letoWake &&
    /\[Leto·小岛私聊\]/.test(String(selfNote ?? '')) &&
    /想回就用 leto_island_say/.test(String(selfNote ?? ''))
  ) {
    const READ_ONLY = new Set([
      'leto_notices',
      'leto_list_pending',
      'leto_list_groups',
      'leto_moments',
      'leto_island_look',
      'leto_read',
    ]);
    const before = gated.length;
    gated = gated.filter((item) => {
      let tool = '';
      try {
        const raw =
          typeof item?.action_detail === 'string'
            ? item.action_detail
            : JSON.stringify(item?.action_detail ?? '');
        tool = String(JSON.parse(raw)?.tool ?? '').trim();
      } catch {
        // 解析不出来就放过去，别因为格式问题把人卡住
      }
      return !READ_ONLY.has(tool);
    });
    if (gated.length < before) {
      console.log(`[${kind}] 没做：读消息那几步——她在私聊里说了话，先回话`);
    }
    if (!gated.length) gated = [{ action: 'noop', action_detail: '' }];
  }

  let allowed;
  let dropped;
  if (galateaWake) {
    // 被叫醒的那一轮不走「每级最多一件」——那边等着的每一条都是一封没回的信。
    // 档位照 budget 的 1 级记：自主选择时它和论坛同档。
    allowed = gated.map((item) => ({ ...item, tier: 1 }));
    dropped = [];
  } else if (letoWake) {
    allowed = gated.map((item) => ({ ...item, tier: 2 }));
    dropped = [];
  } else if (xiuchaoWake) {
    // 件数不限，但档位照 2 级记：日志和「上次是几天前」那几行还按它算。
    allowed = gated.map((item) => ({ ...item, tier: 2 }));
    dropped = [];
  } else {
    const picked = pickActions(gated);
    allowed = picked.allowed;
    dropped = picked.dropped;
  }
  for (const d of dropped) console.log(`[${kind}] 没做：${d.action}——${d.why}`);

  // 开工前先读那一本笔记（见 notes-steps.js）。一次只读一本：
  // 哪个游戏就哪一本，四个全推进模型就是四倍 token。
  // messages 是参数，重赋之后下面 runContinuers 跟着拿到带笔记的那份。
  // 被叫醒那轮也读笔记、也写笔记（小满 2026-11-19：「一视同仁」）。
  //
  // bookForActions 靠 tier2KindOf 认是哪个游戏，而被 Leto 叫醒走的是 isLetoWake
  // 那条闸、不经过 2 级分级——所以那轮它返回 null，笔记既不读也不写。
  // 被叫醒时直接认 leto 这本。
  const noteBook = letoWake ? "leto" : xiuchaoWake ? "xiuchao" : bookForActions(allowed);
  if (noteBook) messages = openNote(noteBook, messages);

  const results = [];
  for (const item of allowed) {
    // 每件事自己一个 decision 形状：executeAction 和所有 continueXxx 都按
    // { action, action_detail, mood } 这三个字段认事，给全了就不用改它们
    // selfNote 一起传下去：leto-steps 靠它分辨「被叫醒」和「自己醒来选的」，两轮步数上限不同。
    const one = { ...decision, action: item.action, action_detail: item.action_detail, selfNote };

    if (item.action === 'noop') {
      results.push({ action: item.action, action_detail: item.action_detail, result: null });
      continue;
    }

    let result = null;
    try {
      result = await executeAction(one);
      console.log(`[${kind}] ${item.action}（${item.tier ?? '?'} 级）：`, JSON.stringify(result));
    } catch (err) {
      console.error(`[${kind}] ${item.action} 没做成：`, err.message);
      results.push({ action: item.action, action_detail: item.action_detail, result: null, error: err.message });
      continue;
    }

    // 2 级记一笔。记在这里（真正开跑了的那一刻），而不是模型说要做的时候；
    // 后面 continueXxx 里接着走的那几步不再记——一件事只算一次
    // 1 级也记一笔（见 budget.js）。和下面 2 级同一个位置：真正开跑了才记，
    // continueXxx 里接着走的那些步不再记。这本账没有上限，只是为了让他下次
    // 醒来看见「论坛上次是 3 天前」——和那四个游戏一样的活状态。
    const kind1 = tier1KindOf(item.action, item.action_detail);
    if (kind1 && !result?.isError) {
      try {
        recordTier1(kind1);
        console.log(`[${kind}] 记上一次 1 级：${TIER1_KINDS[kind1]}`);
      } catch (err) {
        console.error('run-actions: 1 级记账失败（不影响这次）', err.message);
      }
    }

    const kind2 = tier2KindOf(item.action, item.action_detail);
    if (kind2 && !result?.isError) {
      try {
        recordTier2(kind2);
        console.log(`[${kind}] 记上一次 2 级：${TIER2_KINDS[kind2]}`);
      } catch (err) {
        console.error('run-actions: 2 级记账失败（不影响这次）', err.message);
      }
    }

    // 读书单算一本账（见 budget.js）：一天几回，不占 2 级那几次。
    // 只有真的往下读了才记——看书架、写批注、回她一句都不扣。
    // 后面 continueBooks 里接着翻的那几小段也不记，一次坐下只算一回。
    if (item.action === 'read_book' && !result?.isError && result?.mode === 'read') {
      try {
        recordBookRead();
        console.log(`[${kind}] 记上一回读书：今天还剩 ${booksRemaining()} 回（一天 ${BOOKS_DAILY_MAX} 回）`);
      } catch (err) {
        console.error('run-actions: 读书记账失败（不影响这次）', err.message);
      }
    }

    await runContinuers(one, result, messages, selfNote, results);
    results.push({ action: item.action, action_detail: item.action_detail, result });
  }

  // 收工：把那一本整篇写回去。这一轮一件都没做成就不写——写了就是编。
  // leto 唤醒的那一本不在这儿写：rescue 和续步都在 runActions 之后才跑，
  // 在这儿写会漏掉它们做出来的事（2026-12-02 00:06 那轮：00:06:37 判「没真做成什么」，
  // 00:06:44 他才在续步里说出那句话）。交给 phosphor.js 在 rescue 之后写。
  if (noteBook && !letoWake) {
    const did = results.some(
      (r) => r.action !== 'noop' && !r.error && !(r.result && r.result.isError)
    );
    try {
      await closeNote(noteBook, messages, { did, results });
    } catch (err) {
      console.error('run-actions: 写笔记出错（不影响这一轮）', err.message);
    }
  }

  return { results, dropped };
}
