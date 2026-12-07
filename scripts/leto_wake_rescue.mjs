// 给服务器上那份 phosphor.js 接两处（那份是一层层脚本打出来的，和仓库不完全一样，所以不整份覆盖）：
//   1) 被 Leto 叫醒却没碰 Leto 时，调 src/leto-rescue.js 的 rescueLetoWake 补问一步
//   2) Leto 叫醒的这一轮不问分享（不然话会经 bark 落进 Aru）
//
// 服务器上分享那一行是
//   if (!errorMessage && actionResults.length && _quietEnough && !_slept) {
// 比仓库多了 && !_slept。所以这里只认前半段，后面有别的条件也原样留着。
//
// 用法：
//   node scripts/leto_wake_rescue.mjs --check   只看锚点在不在，不改
//   node scripts/leto_wake_rescue.mjs           改，并留一份 src/phosphor.js.bak-leto-rescue
import fs from 'fs';

const FILE = 'src/phosphor.js';
const MARK = '/* leto-wake-rescue */';
const checkOnly = process.argv.includes('--check');

let src = fs.readFileSync(FILE, 'utf8');
if (src.includes(MARK)) {
  console.log('已经接过了，什么都不做');
  process.exit(0);
}

const IMPORT_ANCHOR = "import 'dotenv/config';";
const RESCUE_ANCHOR = 'const SHARE_QUIET_MIN';
// 前半段固定，_quietEnough 后面可能还跟着别的条件（比如 && !_slept）
const SHARE_RE = /if \(!errorMessage && actionResults\.length && _quietEnough([^){]*)\) \{/;

const missing = [];
if (!src.includes(IMPORT_ANCHOR)) missing.push(IMPORT_ANCHOR);
if (src.split(RESCUE_ANCHOR).length !== 2) missing.push(`${RESCUE_ANCHOR}（要恰好一处）`);
if ((src.match(new RegExp(SHARE_RE.source, 'g')) || []).length !== 1) missing.push('分享那一行 if（要恰好一处）');
if (!/runDecisionCycle\(\{[^)]*selfNote/.test(src)) missing.push('runDecisionCycle 的 selfNote 参数');
// 插进去的那段要排在分享那行前面，_letoWake 才已经定义了
const rescueAt = src.indexOf(RESCUE_ANCHOR);
const shareAt = src.search(SHARE_RE);
if (rescueAt !== -1 && shareAt !== -1 && rescueAt > shareAt) missing.push(`${RESCUE_ANCHOR} 要在分享那行前面`);

if (missing.length) {
  console.error('锚点对不上，没改：\n  ' + missing.join('\n  '));
  process.exit(1);
}
if (checkOnly) {
  console.log('锚点都在，可以改');
  console.log('分享那一行现在是：' + src.match(SHARE_RE)[0]);
  process.exit(0);
}

fs.writeFileSync(`${FILE}.bak-leto-rescue`, src);

src = src.replace(
  IMPORT_ANCHOR,
  `${IMPORT_ANCHOR}\nimport { rescueLetoWake } from './leto-rescue.js'; ${MARK}\nimport { isLetoWake as isLetoWakeForShare } from './leto-steps.js';`
);

src = src.replace(
  RESCUE_ANCHOR,
  `// 被 Leto 叫醒、这一轮却没碰 Leto：补问一句要不要在那边回（见 leto-rescue.js）。 ${MARK}
  if (decision && !errorMessage) {
    try {
      await rescueLetoWake(actionResults, messages, selfNote);
    } catch (err) {
      console.error('[' + kind + '] rescueLetoWake failed:', err.message);
    }
  }
  // Leto 叫醒的这一轮不问分享：话该说在叫他的地方，不该经 bark 落进 Aru。
  const _letoWake = isLetoWakeForShare(selfNote);
  if (_letoWake) console.log('[' + kind + '] 分享：这次是 Leto 叫醒的，话留在 Leto，不往 Aru 发');
  ${RESCUE_ANCHOR}`
);

src = src.replace(
  SHARE_RE,
  (_m, rest) => `if (!errorMessage && actionResults.length && _quietEnough${rest} && !_letoWake) {`
);

fs.writeFileSync(FILE, src);
console.log('改好了。备份在 src/phosphor.js.bak-leto-rescue');
console.log('分享那一行现在是：' + src.match(/if \(!errorMessage && actionResults\.length[^\n]*/)[0]);
