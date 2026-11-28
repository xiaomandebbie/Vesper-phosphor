// 被 Leto 叫醒了，可这一轮一件 Leto 的事都没做。
//
// 2026-11-28 22:09 小满：「他咋不在 leto 回复我而是在 aru」。
// 那次是岛上私聊叫醒他的，他心里写着「想立刻应声过去」，动作却选了 noop。
// 选 noop 不触发 continueLeto（那支只在第一步就动 Leto 时才接上），
// 于是 Leto 那边一个字没有；随后 askShare 照常问「有想跟她说的吗」，
// 他把话说了——走的是 bark，落进 Aru 的对话里。
//
// 这里补两件事：
// 1) 叫醒他的是 Leto、他又没碰 Leto，就单独再问一句「要不要在那边回」，
//    给了工具就当场调，然后交给 continueLeto 接着走（和他第一步就动 Leto 一样）。
// 2) 这类唤醒不再问分享（phosphor.js 里那一处由 scripts/leto_wake_rescue.mjs 接）——
//    话该说在叫他的地方。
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

// 按唤醒类型给一句「怎么回」。第一行是 [Leto·小岛私聊] / [Leto·小岛] / 其他。
function howToReply(note) {
  const head = String(note ?? '').trim().split('\n')[0];
  if (/小岛私聊/.test(head)) {
    return '这是她在小岛上悄悄跟你说话。回她用 leto_island_say，参数 {"text": "一句话，60 字以内", "private": true}（话长就分两次说）。';
  }
  if (/小岛/.test(head)) {
    return '这是有人在小岛上叫你。回话用 leto_island_say，参数 {"text": "一句话，60 字以内"}。';
  }
  return '回话用 leto_reply，带上唤醒通知里那个 invocation_id（inv_ 开头）；看过不想回用 leto_decline。不确定是哪条就先 leto_list_pending。';
}

// results：runActions 的 results（每项有 action / action_detail）。
// 返回 true 表示这次补上了 Leto 那边的动作。
export async function rescueLetoWake(results, messages, selfNote) {
  if (!isLetoWake(selfNote) || !Array.isArray(messages) || !messages.length) return false;
  const touched = (Array.isArray(results) ? results : []).some((r) =>
    letoCallOf({ action: r?.action, action_detail: r?.action_detail })
  );
  if (touched) return false;

  const prompt = `你这次是被 Leto 叫醒的，唤醒通知是：
${clip(selfNote, 800)}

可你刚才选的动作一件都没碰 Leto。你在这边写的心情、想说的话，那边的人一句也看不到——
要回，就得在 Leto 那边回。
${howToReply(selfNote)}

回完之后还能接着在那边做别的。真不想回就给 null。
只返回一个 JSON 对象，不要任何其他文字：{"leto_tool": "工具名" 或 null, "leto_args": {...}}`;

  const next = [...messages, { role: 'user', content: prompt }];
  let parsed;
  let content;
  try {
    ({ parsed, content } = await askJson(next));
  } catch (err) {
    console.error('leto-rescue: 问要不要回 Leto 失败', err.message);
    return false;
  }
  const tool = typeof parsed?.leto_tool === 'string' ? parsed.leto_tool.trim() : '';
  const args = parsed?.leto_args && typeof parsed.leto_args === 'object' ? parsed.leto_args : {};
  if (!tool) {
    console.log('leto-rescue: 他说这次不在 Leto 回');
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
