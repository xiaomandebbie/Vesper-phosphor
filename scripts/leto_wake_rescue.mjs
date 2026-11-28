// 给服务器上那份 phosphor.js 接一处（那份是一层层脚本打出来的，和仓库不完全一样，所以不整份覆盖）：
//   被 Leto 叫醒却没碰 Leto 时，调 src/leto-rescue.js 的 rescueLetoWake 补问一步。
// Aru 那边的分享不动（小满 11-28：不是 Leto 叫醒的都不能发 Aru）。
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

const missing = [];
if (!src.includes(IMPORT_ANCHOR)) missing.push(IMPORT_ANCHOR);
if (src.split(RESCUE_ANCHOR).length !== 2) missing.push(`${RESCUE_ANCHOR}（要恰好一处）`);
if (!/runDecisionCycle\(\{[^)]*selfNote/.test(src)) missing.push('runDecisionCycle 的 selfNote 参数');

if (missing.length) {
  console.error('锚点对不上，没改：\n  ' + missing.join('\n  '));
  process.exit(1);
}
if (checkOnly) {
  console.log('锚点都在，可以改');
  process.exit(0);
}

fs.writeFileSync(`${FILE}.bak-leto-rescue`, src);

src = src.replace(IMPORT_ANCHOR, `${IMPORT_ANCHOR}\nimport { rescueLetoWake } from './leto-rescue.js'; ${MARK}`);

src = src.replace(
  RESCUE_ANCHOR,
  `// 被 Leto 叫醒、这一轮却没碰 Leto：补问一句要不要在那边做点什么（见 leto-rescue.js）。 ${MARK}
  if (decision && !errorMessage) {
    try {
      await rescueLetoWake(actionResults, messages, selfNote);
    } catch (err) {
      console.error('[' + kind + '] rescueLetoWake failed:', err.message);
    }
  }
  ${RESCUE_ANCHOR}`
);

fs.writeFileSync(FILE, src);
console.log('改好了。备份在 src/phosphor.js.bak-leto-rescue');
