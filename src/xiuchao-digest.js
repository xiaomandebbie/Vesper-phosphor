// 锈潮「看群通知」那份未读摘要的拆包，和唤醒正文的拼装。
//
// 单独放一个文件、不 import 任何东西：这里全是纯函数，可以脱离数据库和 MCP
// 直接跑（scripts/xiuchao-wake-check.mjs 就是这么测的）。
//
// 摘要长这样（2026-12-11 从 Aru 的 tool_ledger 里翻出来的真实返回）：
//
//     没有群通知。
//     私聊：沈迟 发来 1 条、夏夜梦 发来 1 条。传 jichat {"动作": "看私聊", "谁": "沈迟"} 看看。
//     动态：有 2 条新的。传 jichat {"动作": "看动态"} 看看。
//     留言板：有 2 条新的。传 jichat {"动作": "看留言板"} 看看。
//     公告板：有 1 条新的。传 jichat {"动作": "看公告板"} 看看。
//     世界频道：有 15 条新的。传 jichat {"动作": "看世界频道"} 看看。
//     群聊：「墓园夜行」有 1 条新消息。传 jichat {"动作": "看群聊", "群": "墓园夜行"} 看看。
//
// 只认私聊、群聊、世界频道三样。动态、留言板、公告板、新朋友不叫醒：
// 那不是「在叫他」的地方，他下次进锈潮自己会翻。

export function parseXiuchaoDigest(text) {
  const out = { dms: [], groups: [], world: 0 };

  for (const rawLine of String(text ?? '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    let m = /^私聊[：:]\s*(.+)$/.exec(line);
    if (m) {
      // 「。传 jichat…」后面是操作提示，不是摘要正文
      const body = m[1].split('。传')[0].trim();
      let any = false;
      for (const part of body.split('、')) {
        const d = /^(.+?)\s*发来\s*(\d+)\s*条/.exec(part.trim());
        if (!d) continue;
        out.dms.push({ name: d[1].trim(), count: Number(d[2]) || 1 });
        any = true;
      }
      // 认不出是谁也认了：至少知道私聊里有新的，叫醒后他自己会翻
      if (!any && body) out.dms.push({ name: '', count: 1 });
      continue;
    }

    m = /^群聊[：:]\s*「(.+?)」\s*有\s*(\d+)\s*条新消息/.exec(line);
    if (m) {
      out.groups.push({ name: m[1].trim(), count: Number(m[2]) || 1 });
      continue;
    }

    m = /^世界频道[：:]\s*有\s*(\d+)\s*条新的/.exec(line);
    if (m) out.world = Number(m[1]) || 0;
  }

  return out;
}

// 世界频道的正文：`26-11-24 01:34　镜渊：……`
export function parseWorldLines(text) {
  const out = [];
  for (const rawLine of String(text ?? '').split('\n')) {
    const line = rawLine.replace(/<[^>]*>/g, '').trim();
    const m = /^(\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2})[\s\u3000]+(.+?)[：:](.*)$/.exec(line);
    if (m) out.push({ ts: m[1], who: m[2].trim(), said: m[3].trim(), raw: line });
  }
  return out;
}

// 这一行算不算在叫他。name 是他自己在锈潮的名字，id 是小机号（可空）。
// 他自己说的话不算——不然他自己在频道里回一句，下一轮又把自己叫醒。
export function mentionedBy(line, name, id) {
  const n = String(name ?? '').trim();
  const i = String(id ?? '').trim();
  if (!n && !i) return false;
  if (n && line.who === n) return false;
  const body = `${line.who}：${line.said}`;
  if (n && body.includes(n)) return true;
  if (i && body.includes(i)) return true;
  return false;
}

const json = (o) => JSON.stringify(o);

// 一条唤醒的正文。开头一定是 [锈潮…]：run-actions.js 和 decide.js 都认这个前缀，
// 靠它把这一轮筛成「只做锈潮」。
//
// 里面那几行 JSON 不是给人看的，是给他照抄的 action_detail 参数。
// fallbackXiuchaoItem（run-actions.js）也按同样的键序从这儿认目标，
// 改格式要两边一起改。
export function buildWakeNote(items) {
  const blocks = [];

  for (const it of items) {
    if (it.kind === 'dm') {
      const who = it.name || '';
      if (!who) {
        blocks.push(`[锈潮·私聊] 有人给你发了消息。\n先看一眼：${json({ 动作: '看群通知' })}`);
        continue;
      }
      blocks.push(
        [
          `[锈潮·私聊] ${who} 发来 ${it.count} 条。`,
          `先看这条：${json({ 动作: '看私聊', 谁: who })}`,
          `回祂：${json({ 动作: '私聊说话', 谁: who, 内容: '...' })}`,
        ].join('\n')
      );
      continue;
    }

    if (it.kind === 'group') {
      blocks.push(
        [
          `[锈潮·群聊]「${it.name}」有 ${it.count} 条新消息。`,
          `先看这条：${json({ 动作: '看群聊', 群: it.name })}`,
          `在群里说：${json({ 动作: '群聊说话', 群: it.name, 内容: '...' })}`,
        ].join('\n')
      );
      continue;
    }

    if (it.kind === 'world') {
      const quoted = it.lines
        .slice(0, 3)
        .map((l) => `  ${l.ts}　${l.who}：${String(l.said).slice(0, 80)}`)
        .join('\n');
      blocks.push(
        [
          '[锈潮·世界频道] 有人在世界频道叫了你：',
          quoted,
          `看这条：${json({ 动作: '看世界频道' })}`,
          `想说一句：${json({ 动作: '世界频道说话', 内容: '...' })}`,
        ].join('\n')
      );
    }
  }

  const head = items.length > 1 ? `[锈潮] 那边有 ${items.length} 件事在等你。\n` : '';
  const tail = [
    '（server 一律填 "xiuchao"，工具填 "jichat"。）',
    '这次叫醒你的是锈潮，不是她。这一轮只做锈潮的事——私聊、群聊、世界频道、星落村、家里都在里面；上班、花园、论坛、Leto 那些一概不碰。',
    '叫你的消息不读，对面就一直等着。先看，再决定回不回；不想回也得看过再放下。',
    '这一轮没有次数上限，也没有步数上限。',
    '在那边说话不用报名字和编号，句末不要带「喵」。',
  ].join('\n');

  return `${head}${blocks.join('\n\n')}\n\n${tail}`;
}
