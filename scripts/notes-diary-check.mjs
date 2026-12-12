// 日记追加的自检：不连模型，只试 appendDiary 的几种输入形状。
//   node scripts/notes-diary-check.mjs
// 这个文件要 import notes.js，而 notes.js 会开 data/state.db——所以在服务器仓库根目录下跑。

import { appendDiary } from '../src/notes.js';

let bad = 0;
function eq(label, got, want) {
  const ok = got === want;
  if (!ok) {
    bad += 1;
    console.log(`  ✗ ${label}\n      得到：${JSON.stringify(got)}\n      期望：${JSON.stringify(want)}`);
  } else {
    console.log(`  ✓ ${label}`);
  }
}

const old = ['12-11', '06:21　去古树林开箱，捡到一块煤晶，血掉到 13/20。', '07:07　吃了番茄炒蛋，去静思庭院开出一只素色陶箱。'].join('\n');

console.log('只给新行');
eq(
  '接一行',
  appendDiary(old, '08:21　走到酒窖，两只箱子都开了，铜币十一枚。'),
  `${old}\n08:21　走到酒窖，两只箱子都开了，铜币十一枚。`
);

console.log('给整条复述');
eq(
  '不重复',
  appendDiary(old, `${old}\n08:21　走到酒窖，两只箱子都开了，铜币十一枚。`),
  `${old}\n08:21　走到酒窖，两只箱子都开了，铜币十一枚。`
);

console.log('复述但换了行序');
eq(
  '不重复，新的接在后面',
  appendDiary(
    old,
    ['12-11', '07:07　吃了番茄炒蛋，去静思庭院开出一只素色陶箱。', '06:21　去古树林开箱，捡到一块煤晶，血掉到 13/20。', '08:21　走到酒窖，两只箱子都开了，铜币十一枚。'].join('\n')
  ),
  `${old}\n08:21　走到酒窖，两只箱子都开了，铜币十一枚。`
);

console.log('同一条只换了时间');
eq(
  '整句一模一样、时间不同，只留原来那条',
  appendDiary(old, '06:25　去古树林开箱，捡到一块煤晶，血掉到 13/20。'),
  old
);

console.log('重复日期头');
eq(
  '头只留一条',
  appendDiary(old, '12-11\n08:21　走到酒窖，两只箱子都开了。'),
  `${old}\n08:21　走到酒窖，两只箱子都开了。`
);

console.log('短句重复');
eq(
  '短句不误杀（两顿都记）',
  appendDiary(old, '12:00　吃了面包。\n18:00　吃了面包。'),
  `${old}\n12:00　吃了面包。\n18:00　吃了面包。`
);

console.log('空追加');
eq('没给新行时原样返回', appendDiary(old, ''), old);

console.log(bad ? `\n${bad} 条不对` : '\n全对');
process.exit(bad ? 1 : 0);
