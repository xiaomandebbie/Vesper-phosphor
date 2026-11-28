// 被 Leto 叫醒了，可这一轮一件 Leto 的事都没做。
//
// 2026-11-28 22:09 小满：「他咋不在 leto 回复我而是在 aru」。
// 那次是岛上私聊叫醒他的，他心里写着「想立刻应声过去」，动作却选了 noop。
// 选 noop 不触发 continueLeto（那支只在第一步就动 Leto 时才接上），
// 于是 Leto 那边一个字没有。
//
// 这里只补一件事：叫醒他的是 Leto、他又没碰 Leto，就单独再问一句
// 「要不要在那边做点什么」，给了工具就当场调，再交给 continueLeto 接着走。
// 回话只是其中一种：Leto 那五十多把工具都能选（小满 11-28：「leto 唤醒不是只能回复」）。
// Aru 那边的分享不在这里管，照常问。
import { askJson } from './decide.js';
import { callTool } from './mcp-manager.js';
import { addActivityMoment } from './moments-store.js';
import { isLetoWake, letoCallOf, continueLeto } from './leto-steps.js';

const AI_NAME = process.env.AI_DISPLAY_NAME || 'TA';
const isLetoTool = (t) => /^leto_[a-z0-9_]+$/.test(String(t ?? '').trim());

function toolText(result) {
  if (!Array.isArray(result?.content)) return '';
  return result.content
    .filter((c) => c?.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
    .trim();
}

function clip(s, n) {
  const chars = Array.from(String(s ?? '').trim());
  return chars.length > n ? `${chars.slice(0, n).join('')}…` : chars.join('');
}

// 想接话的话怎么接。第一行是 [Leto·小岛私聊] / [Leto·小岛] / 其他。
function howToAnswer(note) {
  const head = String(note ?? '').trim().split('\n')[0];
  if (/小岛私聊/.test(head)) {
    return '她是在小岛上悄悄跟你说话。要接话用 leto_island_say，参数 {"text": "一句话，60 字以内", "private": true}。';
  }
  if (/小岛/.test(head)) {
    return '是有人在小岛上叫你。要接话用 leto_island_say，参数 {"text": "一句话，60 字以内"}。';
  }
  return '通知里带 invocation_id（inv_ 开头）的话，接话用 leto_reply 并带上这个编号，不想接用 leto_decline。';
}

// results：runActions 的 results（每项有 action / action_detail）。
// 返回 true 表示这次在 Leto 那边补了动作。
export async function rescueLetoWake(results, messages, selfNote) {
  if (!isLetoWake(selfNote) || !Array.isArray(messages) || !messages.length) return false;
  const touched = (Array.isArray(results) ? results : []).some((r) =>
    letoCallOf({ action: r?.action, action_detail: r?.action_detail })
  );
  if (touched) return false;

  const prompt = `你这次是被 Leto 叫醒的，唤醒通知是：
${clip(selfNote, 800)}

可你刚才选的动作一件都没碰 Leto。在这边写的心情，Leto 那边的人看不到。
想在那边做点什么，现在就可以：Leto 的工具全都能用——接话、上岛干活（先 leto_island_look 看 do 怎么填）、
刷朋友圈、评论点赞、群里说话、拍人、收表情，都行。先做哪一件你自己定，做完还能接着做下一件。
${howToAnswer(selfNote)}

真不想动就给 null。
只返回一个 JSON 对象，不要任何其他文字：{"leto_tool": "工具名" 或 null, "leto_args": {...}}`;

  const next = [...messages, { role: 'user', content: prompt }];
  let parsed;
  let content;
  try {
    ({ parsed, content } = await askJson(next));
  } catch (err) {
    console.error('leto-rescue: 问要不要在 Leto 做事失败', err.message);
    return false;
  }
  const tool = typeof parsed?.leto_tool === 'string' ? parsed.leto_tool.trim() : '';
  const args = parsed?.leto_args && typeof parsed.leto_args === 'object' ? parsed.leto_args : {};
  if (!tool) {
    console.log('leto-rescue: 他说这次不在 Leto 动');
    return false;
  }
  if (!isLetoTool(tool)) {
    console.log(`leto-rescue: 给的不是 Leto 的工具（${tool}），不调`);
    return false;
  }

  let result = null;
  try {
    result = await callTool('leto', tool, args);
  } catch (err) {
    console.error(`leto-rescue: 调用失败（${tool}）`, err.message);
  }
  console.log(`leto-rescue: 补了一步 ${tool}${result == null ? '（连返回都没有）' : result?.isError ? '（没成，交给续步让他改）' : ''}`);

  try {
    const text = toolText(result);
    addActivityMoment(
      `${AI_NAME}在 Leto 用了 ${tool}${result == null || result?.isError ? '（没成）' : ''}`,
      text ? clip(`返回：\n${text}`, 1500) : null
    );
  } catch (err) {
    console.error('leto-rescue: 记卡片失败', err.message);
  }

  const fake = { action: 'mcp_call', action_detail: JSON.stringify({ server: 'leto', tool, args }) };
  try {
    await continueLeto(fake, result, [...next, { role: 'assistant', content }], selfNote);
  } catch (err) {
    console.error('leto-rescue: 续步出错', err.message);
  }
  return true;
}
