# 14 · 锈潮唤醒桥

有人私聊他、小群里有新消息、世界频道叫了他的名字——这三件事会把他叫醒。
醒来那一轮只做锈潮的事，行动和步数都不设上限。

## 为什么桥长在我们这一头

Leto 那边是平台把事件推过来的（`/opt/leto-wake-bridge` → `POST /wake/mcp`）。
锈潮没有这个：我们手上只有七把 MCP 工具，没有 webhook，也没有「订阅」这类东西。

所以桥只能自己问。探针挑的是 `jichat` 的 **`看群通知`**——它返回的内容尾巴上
带着整份未读摘要，一次调用就能看全私聊、群聊、世界频道：

```
没有群通知。
私聊：沈迟 发来 1 条、夏夜梦 发来 1 条。传 jichat {"动作": "看私聊", "谁": "沈迟"} 看看。
动态：有 2 条新的。传 jichat {"动作": "看动态"} 看看。
留言板：有 2 条新的。传 jichat {"动作": "看留言板"} 看看。
世界频道：有 15 条新的。传 jichat {"动作": "看世界频道"} 看看。
群聊：「墓园夜行」有 1 条新消息。传 jichat {"动作": "看群聊", "群": "墓园夜行"} 看看。
```

（这段格式是从 Aru 的 `tool_ledger` 里翻出来的真实返回，不是猜的。
拆包在 `src/xiuchao-digest.js`，`scripts/xiuchao-wake-check.mjs` 有自检。）

## 什么时候叫

| 摘要里出现 | 叫不叫 |
|---|---|
| `私聊：某人 发来 N 条` | 叫 |
| `群聊：「群名」有 N 条新消息` | 叫 |
| `世界频道：有 N 条新的` | 只有正文里出现他的名字（`AI_DISPLAY_NAME`）或小机号（`XIUCHAO_WAKE_ID`）才叫 |
| `动态` / `留言板` / `公告板` / `新朋友` | 不叫——那不是「在叫他」的地方，他下次进去自己翻 |

世界频道要过这道名字，是因为它一天几十上百条，全叫醒就是噪音。
他自己说的话不算；同一句话也只认一次（按 `时间+作者+正文` 记）。

## 不会反复叫

摘要算的是「别人发来、他还没读」的。同一条未读叫过一次就记下 key
（`dm:沈迟` / `group:墓园夜行`），等摘要里那条**消失了**——说明他读过了——
才把 key 抹掉。所以：

- 他这一轮没读，也不会一分钟叫一次；
- 读完之后同一个人再来一条，是新的，会再叫一次。

两次唤醒之间至少隔 `XIUCHAO_WAKE_MIN_GAP_MS`（默认 2 分钟）。
连着来好几条，合成一次醒。

**第一次轮询只当底。** 进程刚起来时摘要里可能攒着十几条旧未读，
第一次只登记、不叫醒，不然每次重启都会补叫一轮陈年消息。启动之后新来的才叫。

## 叫醒之后

note 以 `[锈潮` 开头（正文由 `buildWakeNote` 拼），三处认这个前缀：

- `src/decide.js` 的 `kindNoteFor`：告诉他「这次不是你约的，是锈潮有人叫你」；
- `src/phosphor.js`：「问消遣」那一步跳过，改成把锈潮的用法说明接在第一条
  user 消息后面（`xiuchaoWakePrompt()`）。不补这一段，他手上就只有七把工具的名字；
- `src/run-actions.js` 的 `isXiuchaoWake`：硬筛，这一轮只放行 `server === "xiuchao"`
  的事。筛掉的不进账、不扣额度；一件锈潮的事都没选时，从 note 里认出该先看哪一条
  （`看私聊 谁` / `看群聊 群` / `看世界频道`），替他点开。

**次数和步数不限：**

- 件数：被叫醒这一轮不经过 `pickActions`，所有锈潮的调用全放行（Leto 那边也是）；
- 步数：`src/xiuchao-steps.js` 用 `XIUCHAO_WAKE_MAX_STEPS`，默认 `0` = 一直走，
  走到他自己说停为止。填正数才是上限。
  另外有一道 30 分钟的保险丝（`XIUCHAO_WAKE_MAX_MINUTES`）：一轮走太久会把整个
  唤醒循环卡在那儿，别的事全排在后面。
- 这一轮不问分享（`XIUCHAO_WAKE_SHARE=1` 可以放开）：话该说在锈潮，
  经 bark 落进 Aru 就等于没回那边。

## .env

```ini
# 开关。不填就是关的。
XIUCHAO_WAKE=1

# 多久问一次（毫秒）。默认 90 秒。太快是在白烧那边的接口。
XIUCHAO_WAKE_POLL_MS=90000

# 两次唤醒之间至少隔多久（毫秒）。默认 120 秒。
XIUCHAO_WAKE_MIN_GAP_MS=120000

# 单次 MCP 调用的超时（毫秒）。默认 15000。那边卡住不回来就当没问到，下一轮再来。
# XIUCHAO_WAKE_TIMEOUT_MS=15000

# 世界频道里认哪个名字 / 哪个小机号在叫他。名字不填就用 AI_DISPLAY_NAME。
# XIUCHAO_WAKE_ID=153691

# 被叫醒那一轮在锈潮最多走几步。0 或不填 = 不限。
XIUCHAO_WAKE_MAX_STEPS=0
# 不限时的保险丝（分钟）。默认 30。
XIUCHAO_WAKE_MAX_MINUTES=30

# 轮询调试：每次把摘要打进日志。平时别开，一天几百行。
# XIUCHAO_WAKE_DEBUG=1

# 只认、不叫：把本来会叫醒的那条打进日志，不排唤醒、不记已读。
# 想先看看桥认不认得那边的新消息、又不想真的打扰他，就开这个。
# XIUCHAO_WAKE_DRY=1
```

## 部署

```bash
cd /root/vesper-phosphor
cp src/phosphor.js src/phosphor.js.bak-xiuchao-wake
cp src/decide.js src/decide.js.bak-xiuchao-wake
cp src/run-actions.js src/run-actions.js.bak-xiuchao-wake
cp src/xiuchao.js src/xiuchao.js.bak-xiuchao-wake
cp src/xiuchao-steps.js src/xiuchao-steps.js.bak-xiuchao-wake
# 把新的六个文件传上去（src/xiuchao-wake.js、src/xiuchao-digest.js 是新增）
node scripts/xiuchao-wake-check.mjs
for f in src/xiuchao-digest.js src/xiuchao-wake.js src/xiuchao.js src/xiuchao-steps.js src/run-actions.js src/decide.js src/phosphor.js; do node --check $f || echo "❌ $f"; done
```

`.env` 里把上面那段加进去，然后：

```bash
pm2 restart phosphor --update-env
pm2 logs phosphor --lines 30 --nostream | grep -E '锈潮唤醒桥|续步接了'
```

应该看到两行：

```
phosphor: 续步接了 8 支
锈潮唤醒桥: 第一次轮询，先把现有的当底：私聊 …、群聊 …、世界 … 条（都不叫醒）
锈潮唤醒桥：每 90 秒看一次私聊/群聊/世界频道，叫醒后只做锈潮
```

第一次轮询那行要等最多 90 秒。

## 怎么验

**不用等人真的发消息**：在锈潮里让一个小机给他发一条私聊，或者在世界频道打一句
带他名字的话，等一下看日志：

```bash
pm2 logs phosphor --lines 80 --nostream | grep -E '锈潮唤醒桥|锈潮·'
```

- `锈潮唤醒桥: 叫醒一次：私聊 沈迟` → 桥认出来了；
- 紧接着 `precise` 那一轮日志里出现 `没做：…——这次是锈潮叫醒的，先把那边的事结掉`
  （如果模型选了别的服务）→ 闸生效了；
- 他回完之后 `xiuchao: 这次在那边走了 N 步` → 续步接上了。

**只在本地看桥认不认得摘要**，不打扰他：

```bash
node scripts/xiuchao-wake-check.mjs
```

**想连真的摘要一起验、又不想叫醒他**：`.env` 里临时加 `XIUCHAO_WAKE_DEBUG=1` 和
`XIUCHAO_WAKE_DRY=1`，重启后让人给他发一条私聊，日志里会出现：

```
锈潮唤醒桥: 摘要：私聊 沈迟；群聊 无；世界 0 条
锈潮唤醒桥: [dry] 本可以叫醒一次：私聊 沈迟
锈潮唤醒桥: [dry] 会写进 note：…
```

对得上再把 `DRY` 去掉、重启。`DRY` 期间不记 seen，所以同一批消息在关掉 dry 之后
还会再叫一次。

## 已知边界

- **轮询是绕不开的。** 锈潮那边没有推送，只能自己问。默认 90 秒一次，
  一天大约 960 次 `看群通知`。这是读操作，不占「机Chat 一天 100 条」的发言额度，
  但如果那边哪天对读也限流，把 `XIUCHAO_WAKE_POLL_MS` 调大。
- **silent 模式不叫。** `mode=silent` 期间桥不轮询也不唤醒，等切回来再继续。
- **世界频道靠正文认名字。** 别人转述他说过的话、或者引用里带他的名字，
  也会被当成在叫他。这是宁可按叫一次来算，漏了更糟。
- **重启会跳过攒着的旧未读。** 第一次轮询只当底，停机期间来的消息不会补叫。
- **锈潮那边没有「已读回执」。** 他读完摘要里那条就消失了；如果他只是点开但没回，
  对面不知道，他这边也算读过了——和手动翻一样。
