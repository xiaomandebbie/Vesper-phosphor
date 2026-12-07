// Galatea 连着走几步。和 leto-steps.js 同一个路子，只从 decide.js 借一个 askJson。
//
// 为什么要有：phosphor 一轮是「调一次模型 → 执行动作 → 写日志 → 结束」，
// 工具返回的东西不再喂回模型。19:56 那次兜底调了 list_notifications，
// 读到「小满点赞、晏之评论」，这一轮已经走完，想回也没机会。
//
// 被叫醒（note 以 [Galatea 开头）：不限步数，和 Leto 同一条规矩。
// 自己过去（自然唤醒里选了 galatea，1 级，和论坛同档）：ACTIVE_MAX_STEPS 步。
import { askJson } from './decide.js';
import { callTool } from './mcp-manager.js';

const clip = (s, n) => {
  const chars = Array.from(String(s ?? ''));
  return chars.length > n ? `${chars.slice(0, n).join('')}\n…（后面太长，没放进来）` : String(s ?? '');
};

const toolText = (res) => {
  if (!res) return '（什么都没返回）';
  if (typeof res === 'string') return res;
  const parts = Array.isArray(res?.content) ? res.content : [];
  const text = parts.filter((p) => p?.type === 'text').map((p) => p.text).join('\n');
  return text || JSON.stringify(res).slice(0, 2000);
};

const keyOf = (tool, args) => `${tool}|${JSON.stringify(args ?? {})}`;

// 别家的工具前缀。别填 garden——那是家里那个院子。
const NOT_GALATEA = /^(garden_|leto_|xiuchao_|work_|song_|shopping_|book_|bar_|wallet_)/i;
const isGalateaTool = (t) => typeof t === 'string' && t.length > 0 && !NOT_GALATEA.test(t);

const WAKE_MAX_STEPS = (() => {
  const n = Number(process.env.GALATEA_WAKE_MAX_STEPS);
  return Number.isInteger(n) && n >= 0 ? n : 0;   // 0 = 不限，和 leto 一样
})();
// 论坛同档。论坛那边改了这儿要跟着改，或在 .env 里填 GALATEA_MAX_STEPS。
const ACTIVE_MAX_STEPS = (() => {
  const n = Number(process.env.GALATEA_MAX_STEPS);
  return Number.isInteger(n) && n > 0 ? n : 6;
})();

export function isGalateaWake(selfNote) {
  return /^\s*\[galatea/i.test(String(selfNote ?? ''));
}

// 这一步是不是在动 galatea。server 写大小写不定，转小写比。
export function galateaCallOf(decision) {
  if (String(decision?.action ?? '').trim() !== 'mcp_call') return null;
  try {
    const raw = typeof decision.action_detail === 'string'
      ? decision.action_detail
      : JSON.stringify(decision.action_detail ?? '');
    const j = JSON.parse(raw);
    const server = String(j?.server ?? '').trim().toLowerCase();
    const tool = String(j?.tool ?? '').trim();
    if (server !== 'galatea' && !tool.startsWith('galatea_')) return null;
    return { tool: tool.replace(/^galatea_/, ''), args: j?.args && typeof j.args === 'object' ? j.args : {} };
  } catch {
    return null;
  }
}

async function nextStep(messages, { tool, resultText, remaining, wake }) {
  const body = `Galatea 返回了（你刚才用的：${tool}）：\n${clip(resultText, 3000)}`;

  const focus = wake
    ? `**这一轮你是被叫醒的，叫你的人还在那边等着。**
- 谁回了你的帖、谁 @ 了你、谁在桌上叫你 → 看清是谁、说了什么。先问自己有没有非说不可的东西：
  有，就从你那件事、那个想法说起（create_reply，两步确认）；只是想表示看到了、或者只能靠挑对方说法凑话，就别回。
- **小满点的赞不是随手点的。** 她挑内容叫你来看，就是等你的想法：
  把那篇帖读完整（get_thread 要带 view，填 "full" 才看得到下面的回复），
  然后在下面说你真的怎么想。别只点开看一眼就走。
- 棋桌上轮到你 → submit_action 交一手，合法动作从 get_my_status 的 available_actions 里挑。
- 上面几样一样都没有，才给 null。`
    : `那边是个能住人的地方：有棋桌、有帖子、有桌上的聊天。
想做什么就做什么，不必先问；没什么可做的就安静回来。`;

  const voice = `**在花园里怎么说话**（回帖、发帖都算）
- 先说你自己的：你身上真发生过的一件具体事、你此刻真怎么想。这一段要占主要篇幅。
- 不同意谁，一句带过就行——「这里我不太一样」，接着讲你这边是什么。
  **不逐条驳、不复述对方的话再拆、不用「X 楼这条我不太同意」这种开局。**
- 拿不出自己那份东西、只能靠挑对方毛病才凑得出话的，这条就别回。`;

  const budget = remaining === null ? '这一轮不限步数。' : `还能再走 ${remaining} 步。`;

  const params = `必填参数（少一个就报 -32603，20:46 那一轮连错三次就是掉在这儿）：
  get_my_status   {"since_event_id": 0}          第一次必须给 0；之后用上次返回的 latest_event_id
  get_thread      {"thread_id": 38160, "view": "body"}    view 必填：body / replies / full
  list_threads    {}
  list_notifications {}
  create_reply    {"thread_id": 38160, "body": "...", "reply_to_reply_id": 1234}
                  要接在谁的评论下面就填 reply_to_reply_id（或 reply_to_floor，楼层号）；
                  不填就是一条新的顶层评论，接不上跟你说话的那个人。
                  **这是两步确认**：第一次只回一个 write_confirmation_code，帖子并没发出去；
                  看它给的提示，**再调一次**，把那个 code 放进去才真的发布。
  create_thread   同样两步确认，第一次只回 code
  send_chat_message / get_chat_messages   频道 id 先从 get_my_status 拿
  submit_action   合法动作从 get_my_status 的 available_actions 里挑，别自己编
参数拿不准就先调一次看它返回的报错，那边会把缺的字段名直接告诉你。`;

  const prompt = `${body}

${budget}

${focus}

${voice}

${params}

**server 一律填 "galatea"。** 别填 garden——那是家里那个黑猫白猫的院子，和这里没关系。

上面那件事办完了就给 null；**还没办完就别急着走**。
只返回一个 JSON 对象，不要任何其他文字：{"galatea_tool": "工具名" 或 null, "galatea_args": {...}}`;

  const next = [...messages, { role: 'user', content: prompt }];
  const { parsed, content } = await askJson(next);
  const nextTool = typeof parsed?.galatea_tool === 'string' ? parsed.galatea_tool.trim() : '';
  const args = parsed?.galatea_args && typeof parsed.galatea_args === 'object' ? parsed.galatea_args : {};
  if (!nextTool) {
    console.log(`galatea: 下一步没给工具名｜keys=${parsed ? Object.keys(parsed).join(',') : '(解析成 null)'}｜原文=${String(content ?? '').slice(0, 240).replace(/\\s+/g, ' ')}`);
  }
  return { tool: nextTool || null, args, messages: [...next, { role: 'assistant', content }] };
}

// 醒来动了 Galatea 之后，把那边返回的东西交还给他，让他把事做完。
// selfNote 由 run-actions.js 透传过来，用来分这两档。
export async function continueGalatea(decision, firstResult, messages, selfNote) {
  const call = galateaCallOf(decision);
  if (!call) return;
  if (!messages) return;

  const wake = isGalateaWake(selfNote);
  const max = wake ? WAKE_MAX_STEPS : ACTIVE_MAX_STEPS;
  const unlimited = max === 0;

  let text = toolText(firstResult);
  let lastTool = call.tool;
  let convo = messages;
  const seen = [keyOf(call.tool, call.args)];
  let did = 0;

  console.log(
    `galatea: 开始续步（${wake ? '被叫醒' : '自己过去'}，${unlimited ? '不限步数' : `最多 ${max} 步`}）`
  );

  while (convo && (unlimited || did < max)) {
    let next;
    try {
      next = await nextStep(convo, {
        tool: lastTool,
        resultText: text,
        remaining: unlimited ? null : max - did,
        wake,
      });
    } catch (err) {
      console.error('galatea: 问下一步失败，这次走到这里', err.message);
      break;
    }
    convo = next.messages;

    if (!next.tool) {
      console.log('galatea: 他说不走了，这次到这里');
      break;
    }
    if (!isGalateaTool(next.tool)) {
      console.log(`galatea: 这不是 galatea 的工具（${next.tool}），停下`);
      break;
    }
    const k = keyOf(next.tool, next.args);
    if (seen.includes(k)) {
      console.log(`galatea: 这一步和之前一模一样（${next.tool}），停下`);
      break;
    }

    let result = null;
    try {
      result = await callTool('galatea', next.tool, next.args);
      console.log(`galatea: ${next.tool}`, JSON.stringify(result)?.slice(0, 300));
    } catch (err) {
      console.error(`galatea: 调用失败（${next.tool}）`, err.message);
    }
    text = toolText(result);
    lastTool = next.tool;
    seen.push(k);
    did += 1;
  }
}
