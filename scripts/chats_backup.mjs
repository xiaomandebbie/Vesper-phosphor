// 把聊天记录备份到 GitHub（12-11 小满：参考 OB 记忆库的做法）。
//
// OB 那边是「一个桶一个 Markdown 文件，放在 git 仓库里，
// 每隔一段时间提交推送一次」——这里照同样的路子：
//
//   一天一个 Markdown（chats/YYYY-MM-DD.md），一天里的每一句一行
//   读 conversation_log 和 conversation_archive 两边（旧的在归档里）
//   已经写过的天不重写（除非 --force），所以天天跑也安全
//
// 用法：
//   node --env-file=.env scripts/chats_backup.mjs            # 增量
//   node --env-file=.env scripts/chats_backup.mjs --force    # 全部重写
//   node --env-file=.env scripts/chats_backup.mjs --dry      # 只看会写多少
//
// 推送：仓库在 CHAT_BACKUP_DIR（默认 /root/vesper-chats），
// 远端从 CHAT_BACKUP_REMOTE 读；没配就只提交到本地，日志里提示一句。

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import db from '../src/state.js';

const DIR = String(process.env.CHAT_BACKUP_DIR || '/root/vesper-chats');
const REMOTE = String(process.env.CHAT_BACKUP_REMOTE || '').trim();
const FORCE = process.argv.includes('--force');
const DRY = process.argv.includes('--dry');

const pad = (n) => String(n).padStart(2, '0');

function dayOf(ts) {
  const d = new Date(Number(ts));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function hhmm(ts) {
  const d = new Date(Number(ts));
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 一天里的一行：时间 说话的人：正文。多行正文缩进成续行，Markdown 里不散架
function lineOf(r) {
  const text = String(r.content ?? '').replace(/\r/g, '').trim();
  if (!text) return '';
  const body = text.split('\n').map((l, i) => (i === 0 ? l : `  ${l}`)).join('\n');
  return `- ${hhmm(r.ts)} ${String(r.speaker || '')}：${body}`;
}

function git(args) {
  return execFileSync('git', args, {
    cwd: DIR,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function ensureRepo() {
  fs.mkdirSync(path.join(DIR, 'chats'), { recursive: true });
  if (!fs.existsSync(path.join(DIR, '.git'))) {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: DIR });
    fs.writeFileSync(
      path.join(DIR, 'README.md'),
      [
        '# 晨暮星 · 聊天记录备份',
        '',
        '一天一个 Markdown，放在 `chats/` 下。由 `/root/vesper-phosphor/scripts/chats_backup.mjs` 生成。',
        '格式：`- HH:MM 说话的人：正文`，多行正文缩进一级。',
        '',
      ].join('\n'),
      'utf-8'
    );
  }
  if (REMOTE) {
    try {
      const now = git(['remote', 'get-url', 'origin']);
      if (now !== REMOTE) git(['remote', 'set-url', 'origin', REMOTE]);
    } catch {
      git(['remote', 'add', 'origin', REMOTE]);
    }
  }
}

async function main() {
  ensureRepo();

  const rows = db
    .prepare(
      `SELECT ts, speaker, content FROM conversation_log
        UNION ALL
       SELECT ts, speaker, content FROM conversation_archive`
    )
    .all()
    .filter((r) => r && r.ts)
    .sort((a, b) => a.ts - b.ts);

  const byDay = new Map();
  for (const r of rows) {
    const day = dayOf(r.ts);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(r);
  }

  let written = 0;
  let skipped = 0;
  for (const [day, list] of [...byDay.entries()].sort()) {
    const file = path.join(DIR, 'chats', `${day}.md`);
    // 今天和昨天每次都重写：今天还在长，昨天的可能跨零点
    const today = dayOf(Date.now());
    const recent = day === today || day === dayOf(Date.now() - 86400000);
    if (!FORCE && !recent && fs.existsSync(file)) {
      skipped += 1;
      continue;
    }
    const body = list.map(lineOf).filter(Boolean).join('\n');
    const content = `# ${day}\n\n${body}\n`;
    if (!DRY) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, 'utf-8');
    }
    written += 1;
  }

  console.log(`聊天备份：${byDay.size} 天，写 ${written} 个文件，跳过已有 ${skipped} 个${DRY ? '（dry run）' : ''}`);
  if (DRY) return;

  // 提交 + 推送
  try {
    git(['add', '-A']);
  } catch {}
  let changed = false;
  try {
    git(['diff', '--cached', '--quiet']);
  } catch {
    changed = true;
  }
  if (changed) {
    try {
      git(['-c', 'user.name=vesper', '-c', 'user.email=vesper@local', 'commit', '-q', '-m',
        `chats: ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`]);
      console.log('聊天备份：已提交');
    } catch (err) {
      console.error('聊天备份：提交失败', err.message);
    }
  } else {
    console.log('聊天备份：没有变动');
  }

  if (!REMOTE) {
    console.log('聊天备份：没配 CHAT_BACKUP_REMOTE，只留在本地');
    return;
  }
  try {
    git(['push', '-q', 'origin', 'HEAD:main']);
    console.log('聊天备份：已推送');
  } catch (err) {
    console.error('聊天备份：推送失败（鉴权或网络）', String(err.message).slice(0, 200));
  }
}

main().catch((err) => {
  console.error('聊天备份失败:', err.message);
  process.exit(1);
});
