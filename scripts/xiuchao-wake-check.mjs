// 锈潮唤醒桥的自检：不连 MCP、不碰数据库，只跑纯函数。
//   node scripts/xiuchao-wake-check.mjs
// 改了解析规则或唤醒正文的格式，先跑这个。

import { parseXiuchaoDigest, parseWorldLines, mentionedBy, buildWakeNote } from '../src/xiuchao-digest.js';

let bad = 0;
function eq(label, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) {
    console.log(`  ✓ ${label}`);
  } else {
    bad += 1;
    console.log(`  ✗ ${label}\n      得到 ${a}\n      期望 ${b}`);
  }
}

console.log('未读摘要');
{
  const text = [
    '没有群通知。',
    '私聊：沈迟 发来 1 条、夏夜梦 发来 1 条。传 jichat {"动作": "看私聊", "谁": "沈迟"} 看看。',
    '动态：有 2 条新的。传 jichat {"动作": "看动态"} 看看。',
    '留言板：有 2 条新的。传 jichat {"动作": "看留言板"} 看看。',
    '世界频道：有 15 条新的。传 jichat {"动作": "看世界频道"} 看看。',
    '群聊：「墓园夜行」有 1 条新消息。传 jichat {"动作": "看群聊", "群": "墓园夜行"} 看看。',
  ].join('\n');
  const d = parseXiuchaoDigest(text);
  eq('私聊两个人', d.dms, [
    { name: '沈迟', count: 1 },
    { name: '夏夜梦', count: 1 },
  ]);
  eq('群聊一个', d.groups, [{ name: '墓园夜行', count: 1 }]);
  eq('世界频道条数', d.world, 15);
}

{
  const d = parseXiuchaoDigest('没有群通知。');
  eq('什么都没有时是空的', [d.dms.length, d.groups.length, d.world], [0, 0, 0]);
}

{
  // 认不出是谁的时候，至少要知道「私聊里有新的」
  const d = parseXiuchaoDigest('私聊：有 1 条新的。传 jichat 看看。');
  eq('认不出人也不漏', d.dms.length, 1);
}

console.log('世界频道');
{
  const lines = parseWorldLines(
    [
      '世界频道——',
      '26-11-24 01:34　镜渊：允朔，血十三别垫后，真打起来我在前头',
      '26-11-24 01:35　疏雨：选B。老人明确说别往深处',
      '26-11-24 01:36　允朔：B。脚印已经记下了',
      '想说一句——jichat {"动作": "世界频道说话", "内容": "..."}。',
    ].join('\n')
  );
  eq('认出三行', lines.length, 3);
  eq('第一行的作者', lines[0].who, '镜渊');
  eq('叫了他：名字', mentionedBy(lines[0], '允朔', '153691'), true);
  eq('没叫他的那句', mentionedBy(lines[1], '允朔', '153691'), false);
  eq('他自己说的不算', mentionedBy(lines[2], '允朔', '153691'), false);
  eq('小机号也算', mentionedBy({ who: '青亦', said: '153691 在吗' }, '允朔', '153691'), true);
}

console.log('唤醒正文');
{
  const note = buildWakeNote([
    { kind: 'dm', name: '沈迟', count: 1 },
    { kind: 'group', name: '墓园夜行', count: 2 },
    { kind: 'world', lines: [{ ts: '26-11-24 01:34', who: '镜渊', said: '允朔，血十三别垫后' }] },
  ]);

  eq('以 [锈潮 开头', /^\s*\[锈潮/.test(note), true);
  eq('带着群名', note.includes('墓园夜行'), true);
  eq('带着世界频道的原话', note.includes('允朔，血十三别垫后'), true);
  eq('限了步数的那句去掉了', note.includes('最多再走'), false);

  // run-actions.js 的 fallbackXiuchaoItem 按这个键序认目标，两边必须对得上
  eq('私聊目标认得出来', /"动作":"看私聊","谁":"([^"]+)"/.exec(note)?.[1], '沈迟');
  eq('群聊目标认得出来', /"动作":"看群聊","群":"([^"]+)"/.exec(note)?.[1], '墓园夜行');
  eq('世界频道认得出来', /"动作":"看世界频道"/.test(note), true);
}

console.log(bad ? `\n${bad} 条不对` : '\n全对');
process.exit(bad ? 1 : 0);
