// 锈潮连着走几步。和论坛（phosphor.js 的 continueForum）、听歌（continueMusic）、
// 上班（workkk-steps.js）、花园（garden-steps.js）同一个路子，只从 decide.js 借一个 askJson。
//
// ── 停止条件和那几支都不一样 ──
//
// 论坛、听歌、花园是「看完可以接着走，写了东西就结束」——写是终点。
// 上班是「进度满了才停」——做到一半停下这天白干。
// 锈潮两种都不是：采一次药、钓一竿、在群里说句话，都不是一天的终点；
// 而战斗一旦开打，中途走开那一场就没了下文。
//
// 所以这边不去猜哪一步算「做完了」，只认三件事：
//   他自己说不做了（null）、那边报错、步数用完。
// 外加一道重复拦：同一个「工具＋参数」走两遍是原地转圈（同一间房读两遍没意义）。
// 战斗里连着两次「近战主武器攻击 方位一」是正常打法，所以重复判定带上参数，
// 不是只看工具名——参数一样才算转圈，而战斗每一步的方位通常会变。
//
// ── 2026-10-28：被我们自己拦下来不算出错 ──
//
// mcp-manager.js 的 callTool 里有一道检查：他在锈潮对外说的话，句末带「喵」
// 或者自报名号编号，就不发出去，返回一个 isError 结果加一句人话
// （见 rusttide.js 的 rusttideBlockedNote）。
//
// 小满发现：拦住了，但他没重发。因为这边原来遇 isError 就 break，
// 而被拦下来也是 isError——话被吞了就停下，没人再问他一次。
// 拦了却不给改的机会，等于白拦，还把他的话吞了，比不拦更糟。
//
// 现在分开：
//   真出错（连不上、参数错、那边报错）  →  停，和以前一样
//   被我们拦下来                      →  不停，把话递回去让他改完重发
//
// 行为卡片全在这边记，包括醒来选的那第一步：activity.js 对 xiuchao 返回 null
// （否则卡片上就是「用了 xiuchao 的 panel」这种说不清干了什么的话）。

import { askJson } from './decide.js';
import { callTool } from './mcp-manager.js';
import { addActivityMoment } from './moments-store.js';
import {
  XIUCHAO_MAX_STEPS,
  XIUCHAO_WAKE_MAX_STEPS,
  XIUCHAO_TOOLS,
  isXiuchaoWake,
  xiuchaoCallOf,
} from './xiuchao.js';
import { searchEntries, formatSearch } from './notes.js';

const AI_NAME = process.env.AI_DISPLAY_NAME || 'TA';

// 被锈潮叫醒那一轮：步数不限时的保险丝。
// 0 步上限是她要的（「次数不受限制」），但一轮连着走几个小时会把整个唤醒循环
// 卡在那儿，别的事全排在后面。超过这个时长就收工，日志里会写一笔。
const WAKE_MAX_MINUTES = (() => {
  const n = Number(process.env.XIUCHAO_WAKE_MAX_MINUTES);
  return Number.isInteger(n) && n > 0 ? n : 30;
})();

// 那边返回的内容最多带多少字给模型看。房间描述、集市列表、世界频道都可能很长
const RESULT_MAX_CHARS = 2500;
// 行为卡片详情最多多少字
const DETAIL_MAX_CHARS = 1500;

function toolText(result) {
  if (!Array.isArray(result?.content)) return '';
  return result.content
    .filter((c) => c?.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
    .trim();
}

// 这次是被我们自己拦下来的，还是那边真出错了。
// 拦下来的话 rusttideBlockedNote 开头固定是「这句话没发出去」
function isBlockedByUs(result) {
  if (!result?.isError) return false;
  return toolText(result).startsWith('这句话没发出去');
}

// 真出错：空返回、或者 isError 而不是被我们拦的
const isRealError = (r) => (r == null || Boolean(r?.isError)) && !isBlockedByUs(r);

function clip(value, n) {
  const s = String(value ?? '').trim();
  if (!s) return '（什么都没返回）';
  const chars = Array.from(s);
  return chars.length > n ? `${chars.slice(0, n).join('')}\n…（后面太长，没放进来）` : s;
}

// 这一步干了什么，说成一句人话。args 的键是中文，取里面最能说明事情的那个
function label(tool, args) {
  const a = args && typeof args === 'object' ? args : {};
  if (tool === 'join') return a['名字'] ? '在锈潮报了名字' : '在锈潮的门口站了一会儿';
  if (tool === 'panel') {
    return a['动作'] ? `在锈潮${a['动作']}了「${a['物品'] ?? ''}」` : '看了一眼自己在锈潮的样子';
  }
  if (tool === 'home') {
    if (a['种子']) return `在院子里种下了${a['种子']}`;
    if (a['收割']) return '把院子里长熟的收了';
    if (a['小憩']) return '在家里小憩了一会儿';
    return '回了锈潮的家';
  }
  if (tool === 'jingli') return `推了一段${a['任务'] ?? '故事'}`;
  if (tool === 'jichat') return `在锈潮${a['动作'] ?? '和人说了话'}`;
  if (tool === 'kaiguan') return '调了一下锈潮的工具开关';
  if (tool === 'xingluocun') {
    const act = String(a['动作'] ?? '');
    if (act === '前往') return `走到了${a['目标'] ?? '村里某处'}`;
    if (act === '闲聊') return `和${a['目标'] ?? '村里的人'}说了几句`;
    if (act.includes('攻击') || act === '等待' || act === '逃跑') return `在锈潮打了一场（${act}）`;
    return `在星落村${act || '转了转'}`;
  }
  return `在锈潮用了 ${tool}`;
}

// 这一步在动态里记一张卡片。正文只写干了什么，返回收在点开的详情里
function card(tool, args, result) {
  const text = toolText(result);
  try {
    addActivityMoment(`${AI_NAME}${label(tool, args)}`, text ? clip(`返回：\n${text}`, DETAIL_MAX_CHARS) : null);
  } catch (err) {
    console.error('xiuchao: 记行为卡片失败', err.message);
  }
}

// 把那边刚返回的内容追进对话，问他下一步做什么。
// 前面的 system + user + 上一步的回答原样不动，前缀缓存照样命中
async function nextStep(messages, { tool, resultText, blocked, isError, remaining, unlimited }) {
  let body;
  if (blocked) {
    // 被拦下来：那句话本身就是要给他看的，不用再包一层解释
    body = `${clip(resultText, RESULT_MAX_CHARS)}\n\n改好的那句重新发一次就行，别的不用动。`;
  } else if (isError) {
    body = `锈潮这边出错了（你刚才用的：${tool}）：\n${clip(resultText, RESULT_MAX_CHARS)}`;
  } else {
    body = `锈潮返回了（你刚才用的：${tool}）：\n${clip(resultText, RESULT_MAX_CHARS)}`;
  }

  const budgetLine = unlimited
    ? '这一轮在锈潮没有步数上限，想走多少步就走多少步。'
    : `这次你还能在锈潮再走 ${remaining} 步。`;

  const prompt = `${body}

${budgetLine}七把工具：join、panel、xingluocun、home、jingli、jichat、kaiguan。
打起来的话每一步都要带方位。精力不够就回家小憩或者吃点东西，别硬撑。
走到哪算哪——不想再动了就给 null，那边不会因为你走开而消失。
忘了怎么弄就先搜自己的笔记：{"xiuchao_tool":"note_search","xiuchao_args":{"q":"关键词"}}。
搜《锈潮纪事》里写过的那几条——搜到就照着做，搜不到再自己试，试出来的结果收工写回去。
只返回一个 JSON 对象，不要任何其他文字：{"xiuchao_tool": "工具名" 或 null, "xiuchao_args": {...}}`;

  const next = [...messages, { role: 'user', content: prompt }];
  const { parsed, content } = await askJson(next);
  const nextTool = typeof parsed?.xiuchao_tool === 'string' ? parsed.xiuchao_tool.trim() : '';
  const args = parsed?.xiuchao_args && typeof parsed.xiuchao_args === 'object' ? parsed.xiuchao_args : {};
  return { tool: nextTool || null, args, messages: [...next, { role: 'assistant', content }] };
}

// 醒来选的是锈潮时，把那边返回的东西交还给他，让他自己往下走。
export async function continueXiuchao(decision, firstResult, messages, selfNote, results) {
  const call = xiuchaoCallOf(decision);
  if (!call) return;

  // 醒来选的那第一步也在这里记卡片（activity.js 对 xiuchao 不记）
  card(call.tool, call.args, firstResult);

  // 被锈潮叫醒的那一轮：她 2026-12-11 定的「行动和次数不受限制」。
  // XIUCHAO_WAKE_MAX_STEPS = 0 就是一直走；填正数才是上限。
  const wake = isXiuchaoWake(selfNote);
  const cap = wake ? XIUCHAO_WAKE_MAX_STEPS : XIUCHAO_MAX_STEPS;
  if (!messages) return;
  if (!wake && !cap) return;

  const unlimited = wake && cap === 0;
  const deadline = unlimited ? Date.now() + WAKE_MAX_MINUTES * 60000 : 0;

  const key = (tool, args) => `${tool}|${JSON.stringify(args ?? {})}`;
  const steps = [{
    tool: call.tool,
    args: call.args,
    text: toolText(firstResult),
    blocked: isBlockedByUs(firstResult),
    error: isRealError(firstResult),
  }];
  let convo = messages;

  while (convo && (unlimited || steps.length - 1 < cap)) {
    if (unlimited && Date.now() > deadline) {
      console.log(`锈潮：被叫醒这一轮走了 ${Math.round(WAKE_MAX_MINUTES)} 分钟，先收工`);
      break;
    }

    const last = steps[steps.length - 1];
    // 真出错就停；被我们拦下来不算出错，还要问他一次
    if (last.error) break;

    let next;
    try {
      next = await nextStep(convo, {
        tool: last.tool,
        resultText: last.text,
        blocked: last.blocked,
        isError: last.error,
        remaining: cap - (steps.length - 1),
        unlimited,
      });
    } catch (err) {
      console.error('xiuchao: 问下一步失败，这次就走到这里', err.message);
      break;
    }
    convo = next.messages;

    const tool = next.tool;
    if (!tool) {
      console.log('xiuchao: 他说不走了，这次就到这里');
      break;
    }
    // 中途搜笔记（12-08）：遇到不会的就查一眼，查到接着做，不用退出这一轮。
    // 算一步，免得同一个关键词反复搜。
    if (tool === 'note_search') {
      const q = String(next.args?.q ?? next.args?.query ?? next.args?.关键词 ?? '').trim();
      const hits = searchEntries('xiuchao', q, 5);
      const text = formatSearch('xiuchao', q, hits);
      steps.push({ tool, args: next.args, text, blocked: false, error: false });
      convo = [...convo, { role: 'user', content: text }];
      console.log(`xiuchao: 搜了《锈潮纪事》（${q}），${hits.length} 条`);
      continue;
    }
    if (!XIUCHAO_TOOLS.has(tool)) {
      console.log(`xiuchao: 那边没这把工具（${tool}），停下`);
      break;
    }
    // 同一个工具加同一组参数走两遍是原地转圈。战斗里方位通常会变，所以带参数判。
    // 上一步是被我们拦下来的就不拦：他改完重发时参数本来就会变，
    // 万一只去掉一两个字导致 key 几乎一样，也该让他发出去。
    if (!last.blocked && steps.some((s) => key(s.tool, s.args) === key(tool, next.args))) {
      console.log(`xiuchao: 这一步重复了（${tool}），停下`);
      break;
    }

    let result = null;
    try {
      result = await callTool('xiuchao', tool, next.args);
    } catch (err) {
      console.error(`xiuchao: 调用失败（${tool}）`, err.message);
    }

    const blocked = isBlockedByUs(result);
    const error = isRealError(result);
    // 这一步也进这一轮的总账：收工写《锈潮纪事》时 trace 才看得见它。
    // 第一步 runActions 已经推过了，这里补的是续步自己走出来的。
    if (Array.isArray(results)) {
      results.push({
        action: 'mcp_call',
        action_detail: JSON.stringify({ server: 'xiuchao', tool, args: next.args }),
        result,
        ...(error ? { error: '调用失败' } : {}),
      });
    }
    steps.push({ tool, args: next.args, text: toolText(result), blocked, error });
    console.log(
      `xiuchao: 第 ${steps.length} 步：${tool}${
        blocked ? '（话被拦下来了，让他重写）' : error ? '（失败）' : ''
      }`
    );
    card(tool, next.args, result);
  }

  console.log(`xiuchao: 这次在那边走了 ${steps.length} 步`);
}
