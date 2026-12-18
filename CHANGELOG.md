## 0.1.1 — 2026-12-04

### 修复（issue #7：值错误 / 无法请求上游模型）

- **源码早修好了，发出去的包还是坏的**：`required: true` 写进工具属性内部的问题 2026-10-30
  就在 `2e2ea77` 里从源码删掉了（issue #6），但 npm 上的 `0.1.0` 是 2026-10-27 打的包，
  比修复早三天，之后一直没重新发版——所以「装最新版」的人拿到的仍是带 bug 的构建。
- **根因在打包，不在源码**：`npm publish` 之前没有任何脚本强制重新构建，而 `files` 里的
  `build/` 就是工作区里上一次留下的产物。现在 `prepare` 固定跑 `npm run build`
  ——`prepare` 在 `npm pack` / `npm publish` / `npm install` 三处都会触发，所以
  `npm i github:Aegink/dsh-channel-qq` 这种从仓库直装也第一次能装上能跑的产物
  （此前仓库里没有 `build/`，直装必然缺 `main`），发包机器上的 `build/` 不再有机会是旧的。
- 回归护栏一直有（`test/tools-v2.test.ts`「工具 schema：required 必须是字符串数组」），
  它守住的是重新构建的那份源码；躺在 registry 里的旧产物它管不到。

## [Unreleased]

### 修复（2026-12-18 晚·污点误判 / 负消息号引用 / 恢复日志）

- **主人私聊回合被误降为 member**：`taintOfText` 原来扫描包内任意 `(数字)`，记忆证据里的「主群（1000000004）」被当成 member 发送者，导致 `qq_group_file` 写操作被 `policy.group-file.master-only` 拦下。现在只认真正的发送者行标（`HH:MM 昵称(QQ号) #消息号`）和 `[引用 昵称(QQ号)：…]` 前缀。
- **SnowLuma 负 message_id 引用段被丢**：回执段解析原来只认正整数消息号，导致负 int32 哈希 id 的引用被丢弃且 `/var/log/dsh.log` 刷出大量 `unparseable reply id`；现在保留非 0 的安全整数（正负都认），引用上下文恢复正常。
- **恢复既有会话不再打印 `create failed`**：`already exists` 是重启后恢复持久化会话的正常路径，日志改为 `session … already exists; resuming persisted session`。

### 新增（2026-12-18·SnowLuma 2.0.3 200 个原生动作全量接入）

- **200/200 个 SnowLuma 声明式 action 全部接入**：新增 `qq_snowluma`（只读目录/描述/调用，
  所有回合可用）与 `qq_snowluma_admin`（仅主人回合，可调用全部 action，含写操作、凭据、
  空间、群管/群相册/文件等）。两个工具都从内置的 SnowLuma 2.0.3 动作目录读取 canonical
  名、别名、类别、参数名/类型/必填/说明与返回信息；`action=list` 可按类别/关键字过滤分页，
  `action=describe` 看完整参数，`action=call` 用 `name + params` 调用。写/敏感动作仍按
  既有信任模型只允许主人回合调用（新增 `policy.snowluma.master-only`）。
- **Stream API 多帧动作**：OneBot 客户端新增 `callStream` 收齐 `stream-action` 多帧，直到
  `data.type=response/error` 终帧；`download_file_stream` / `download_file_image_stream` /
  `download_file_record_stream` 自动拼接 `file_chunk` 并保存到工作区 `downloads/`，
  `test_download_stream` 原样返回帧摘要；`upload_file_stream` 每调用单帧，走普通调用。
- **同时修复已接入动作的 SnowLuma 2.0.3 适配**：群文件建夹（`name`）、移动
  （`parent_directory`/`target_directory`）字段名；`set_group_reaction`（`code`/`is_set`）、
  `set_diy_online_status`（`wording`/`face_type`）、收藏表情发送/详情
  （`emoji_id`/`fetch_custom_face_detail` + 新增/删除/改备注/置顶）；`get_record` 先由
  `get_msg` 解析 `record` 段的 `file`；合并转发展开读取 `message` 字段；单向好友数组形状
  归一；补齐群文件容量信息、文件夹删除/重命名与列表过滤分页。
- 测试：`test/snowluma-full.test.ts` 覆盖目录完整性（200 action/名称唯一/字段合法）、
  全部 200 个动作经主人入口均可调用、只读入口拦截写/敏感动作、stream 多帧拼接落盘；
  `npm run verify` 全绿（777 tests：776 pass / 1 skip）。

### 修复（2026-10-31·QQ 掉线没人知道）

- **掉线 16 小时没人知道**：QQ 从 04:24 机器正常重启后卡在扫码页，插件只会一句接一句
  打 `reconnecting in 60000ms`，看不出是「协议端没起来」还是「QQ 没登录」。现在：
  - 连续离线 ≥5 分钟，日志写一条人话（同一条 30 分钟一次，不刷屏）：
    `QQ 已离线 312s（重连 6 次）：协议端端口有人接但没有应答——多半是 QQ 未登录`
    ——`ECONNREFUSED` 则说「协议端没有在监听（容器或进程没起来）」；
  - 后台概览页顶部亮**红色横幅**，写明离线时长与可能原因（`status.qqOffline`）。
- **日志措辞**：`dialling NapCat at …` → `dialling 协议端 at …`。线上协议端是
  SnowLuma，写死 NapCat 会把人带偏（这次排查就被带偏过一轮）。

  - 顺带修掉一个更隐蔽的问题：**假的「QQ 链路就绪」**。未登录时 docker-proxy 会替
    协议端接受 TCP，`open` 每次都触发，于是"离线计时"每次被清零（告警永远不响）、
    `QQ link ready` 也照打。现在以**收到帧**为准：`socket open` 只是传输层打开，
    `QQ link ready` 只在真正收到数据后打一次。
### 修复（2026-10-30 夜·「她一句话都不回」）

- **弱模型只写文本、不调发送工具 → 对方什么都收不到**：`u2-flash` 在长上下文里把
  「要发言必须用 `qq_message`」当成聊天，直接把回复写成文本；这一轮只有 1 步、零工具
  调用，于是回合"正常跑完"而消息从未发出（该会话 31 条回复里带 tool_calls 的为 0）。
  实测工具与指令都没问题（同一批工具+同一个 packet 在新上下文里必调工具，63 个工具
  也一样）。现在 `TurnTracker` 在**用户/通知/后台指令发起**的回合里，若结束时零工具
  调用，就补一句「你上一条只写了文本，对方什么都没收到，用 `qq_message` 发出去」，
  让模型自己调用工具（一轮最多催一次，主动回合不催）。**不代发文本**：发送仍走工具，
  守卫、分段、sent-log 全在链上。文案在 `assets/persona/default/retry/must-send*.txt`。

### 修复

- **换了供应商/模型之后旧会话不跟着换**：会话请求头是持久化的，里面写着上一次运行的
  provider/model。原来只有"首次 `agents.get()` 命中"那条路径会重压路由，而重启后恢复
  会话走的 `agents.resume()` 分支**没装覆盖**，于是它们永远按旧路由发请求——2026-10-30
  群会话锁死 `windhub/grok-4.7`（额度已耗尽）、每轮 `403 insufficient_user_quota`
  累计 537 次，同一时刻私聊已经换成 `maas-api-unisound`。现在由 `finish()` 统一重压
  （`adapters/dsh-host/route-override.ts`），且同一个 agent 上下文只挂一个可改的槽：
  重复接上不叠加、后台换模型立即生效、**不需要重建会话，历史一行不丢**。
- **「刚才那条没处理完，再发一次试试」不该对配额/鉴权类失败说**：`core/retry-policy.ts`
  新增 `isFutileToResend()`，"重发也不会有不同结果"的失败（额度耗尽、key 失效、账号
  欠费、模型被下线）不再走用户提示，改为给管理员一条日志告警（同房间 30 分钟一次）。
  网络抖动/超时类照旧提示——重发对它们是有意义的。分类结论经 `TurnHooks.error` 的
  `info.resendFutile` 传到告知层，旧调用方不传也合法。
- **「模型没调工具」现在能在日志里看见**：宿主把这一轮的步边界数随 `idle` 一起报出来
  （`agent/pre-step` 次数），1 步收工即记为 `turn done for <房间> (no tool call: 1 step)`。
  此前"回合正常跑完但一句话没发"与正常回合的日志**完全一样**，只能靠翻 sent-log 猜；
  多步与未知步数时日志与原来逐字相同（golden 逐字节不变）。见 `test/tool-call.test.ts`。
- 计数类冷却的边界：`?? 0` 会把"从未发生过"当成"1970 年发生过"，于是第一次也被冷却挡掉；
  改为 `Number.NEGATIVE_INFINITY`（`features/reliability/service.ts`）。
### 新增

- 学习闭环（M1–M3，方案见 内部文档）：夜间 job memory.eval 跑 60 题检索基准（不调模型、无 token 开销），首次自动建基线，recall@8 跌超 10% 私聊告警；memory.promote 把被反复用上的方法类记忆写成技能草稿进待审区（默认关、绝不自动启用）；memory.idle 把 90 天没召回且不重要的记忆归档（不删）；新工具 qq_forget_memory / qq_correct_memory（纠正走 supersede）；memory.lessons 把反复失败写成教训记忆；metrics.strategy 算口癖命中率 / 主动被回复率 / 情绪-长度相关性；memory.gaps 写 memory/GAPS.md 待办（不自动联网）。工具面 90→92，合并动作组仍 18 张脸。
- **情绪与能量（P7.1；机制来自 `DandanLLab/dsh-channel-qq`，做法见
  plugin-absorption.md）**：
  - **填上了 `emotionHint` 空槽**：`prompt-composer` 早就支持「情绪提示」并在空串时
    跳过拼接，但唯一的构造点一直传空串——这个能力从未生效。现在由
    `features/emotion/` 提供：多维心情（开心/得意/委屈/生气/平静/兴奋/害羞）+ 能量
    （0–100，静息值 60），按入站文字的正则触发器变化、随时间自己回落，
    **零模型调用、零常驻定时器**（衰减是读的时候按时间差现算）
  - **与好感度分成两本账**：好感度（`affection.json`）记「关系」，由模型自己记账；
    情绪（`emotion.json`）记「这一刻」，自动演化。一句气话不再同时掉关系
  - **能量影响话多话少**：提示词里按档位给方向（足/中/偏低/低），并且是**硬闸门**
    ——能量低于 `emotion.lowEnergy`（默认 30）时跳过主动巡逻与主动私聊
    （旧调度器与事件书执行器两条路径都接），日志写明原因
  - **默认不改变任何既有产物**：没装情绪面时组包与从前逐字节一致（golden 钉着），
    `emotion.enabled=false` 时提示恒空串。后台「人格」页可看当前读数
  - **工具 `qq_set_emotion`**（tools.v2 下是 `qq_emotion（action=set）`）：正则**猜**、
    她自己**知道**——「我不生气」会命中触发器，而工具给她覆盖权（心情 + 能量增减 +
    一句话理由，理由截断 20 字）。工具面 89→90、合并工具 17→18
  - 新增 14 例测试（`test/emotion.test.ts`）：触发器、衰减、保鲜期、档位文案、关闭、
    读盘容错、接缝（进包 / 不装 / 抛错）、`book` 与工具委派
  - README 顶部新增**来源与致谢**：本项目源自
    [DandanLLab/dsh-channel-qq](https://github.com/DandanLLab/dsh-channel-qq) 的早期版本
- **SnowLuma 能力面接入（审计 20261025_snowluma-capability-audit.md 落地）**：
  - **合并转发/卡片看得见了**：`forward` 段经 `get_forward_msg` 展开成文本注入
    （每容器 ≤20 条），`json`/`ark` 卡片提取标题摘要；纯转发消息不再整条丢失
  - **好友申请/群邀请收得到了**（`access.friendRequests`，默认关，**线上已开**）：
    request 事件存凭据 + 陌生人资料（昵称/等级/签名）私聊通知主人；
    批准走管理员私聊指令「同意好友 <QQ>」，不经模型
  - **新工具 7 个**：`qq_set_status`（在线状态，标准档+自定义文案）、`qq_react`
    （群消息表情回应）、`qq_custom_face`（自定义表情列表/发送——stolen 表情
    可直接发）、`qq_group_pulse`（群荣誉+@全体剩余）、`qq_check_url`（链接安检）、
    `qq_friend_requests`、`qq_unidirectional_friends`（单向好友检测）
  - **出站 URL 安检**：工具闸门挂 `check_url_safely` 渐进式缓存（发送后预热、
    危险链接第二次起拦截；同步钩子拿不到网络结果的局限写在代码注释里）
  - **文件下载修复**：群/私文件改走 `get_group_file_url`/`get_private_file_url`
    （SnowLuma 新版 `get_file` 只认图片/语音缓存，此前 10 次下载全挂）

- **记忆系统 P0–P3 升级（调研 20261024_memory-system-research.md 落地）**：
  - **P0 写入侧事实抽取**：抽取 prompt 改为"一句话事实"（≤60 字、去口语壳）；
    夜间抽取产物入库前经 `distillFact` 蒸馏（≤80 字）；新增**回合结束即时抽取**
    （默认关，`memory.captureEnabled`）：规则判据（被纠正/要求记住/自述/情绪上头）
    触发带外沉淀，每日上限 `memory.captureDailyCap`（默认 12）、单房间 90 秒冷却
  - **P1 巩固闭环**：新夜间 job `memory.consolidate`（04:55）——同一件事的两种说法
    自动合并（重叠 ≥ 0.75，supersede 可回查）；命中强化（召回一次 confidence +0.05）；
    矛盾对**冻结进队列**（`knowledge/conflicts.jsonl`）等主人裁决；全部决策留凭证
    （`knowledge/consolidation-log.jsonl`，append-only）
  - **P2 三层注入**：常驻层（`core` 标记 + importance≥8 + confidence≥0.8 才进，
    最多 2 条）+ 话题触发层（原管线）+ 走神层（`memory.wanderPercent` 默认 8%，
    从"被记得够深 + 七天没想起"里随机带一条回来）；实体词典一跳扩展；
    `qq_memory_search` 新增 `asOf` 时间旅行参数
  - **P3 陪伴维度**：`qq_person_note` 支持记录印象的**具体瞬间**（`moment`）；
    生日/纪念日（tags 含 `birthday`/`anniversary`）到期自动注入提示
    （`memory.occasionsEnabled`）；高好感（affection ≥ 80）用户的重要偏好
    可进常驻层
- **原话簿（默认关）**：`chatlog` —— 按群按日保存原始消息流水到 `<工作区>/chatlog`，
  `chatlog.keepDays` 默认 14 天清理；`qq_group_digest` 按日期翻群聊记录
- **人物档（默认关）**：`people` —— `qq_person_note` 手动记「谁爱用什么说法、忌讳什么」，
  按群分开存、与自动侧写互补
- **渠道健康告警（默认关）**：`channelHealth` —— 消息链路失联超过阈值私聊管理员，
  恢复后再报；探针每次真发 `get_status`，不被 WS readyState 骗
- **供应商页**：保存时 `models` 数组完整透传（原来只留第一个模型）；从网关拉取改为
  先显示「获取成功 N 个」再勾选要添加的模型；新增模型不再被静默丢弃
- **失败告知限频**：主动/定时回合失败不再发「刚才那条没处理完」；用户回合同一房间
  10 分钟最多一条
- **记忆库独立入口**：`src/standalone-memory.ts`，脱离 cordis 直接使用记忆核心
  （见 [docs/memory-standalone.md](docs/memory-standalone.md)）
- **记忆卫生**：库文件被外部改写后按 mtime 惰性重载；超长内容先归一化再判重
- **访问门控（默认开）**：`access.mode` = `pairing`（默认）/ `allowlist` / `open`；
  `access.groupPolicy` = `member`（在群里就允许，推荐）/ `pairing`（逐群审批，默认）/ `allowlist`；
  未批准的群默认只通知主人、不在群里回「待批准」；只有 @/关键词才生成请求。
  陌生私聊与未批准的群只回「待主人批准」，不进 agent；主人后台「安全」页批准后放行，
  管理员始终允许。修掉「任何私聊都能触发 agent」的暴露面（awesome-dsh-plugin 审核意见）
- **交互提示（A1，默认关）**：`chat.interaction` —— 私聊回合设置「正在输入」、
  群聊给触发消息贴表情回应，回合结束撤销（私聊不支持表情回应，已在实测后限定群聊）
- **合并转发（A3，默认关）**：`chat.forward.longReplyThreshold` —— 分段条数达到阈值
  时改发一张聊天记录卡片；超限/失败回退逐条，内容不丢
- **指标（C1/C2，默认关）**：`metrics.enabled` —— 每回合耗时、token 四桶、
  发送/工具失败；后台「指标」页看近 7 天 p50/p90、按房间与按天
- **回合告知（A2，默认关）**：`reliability` —— 慢回合说一句「还在处理」，
  永久失败说一句「没处理完」（重试中不说）
- **服务端历史（A4，默认关）**：`history.serverBackfill` —— 本地会话日志没有命中时
  回源 `get_group_msg_history`，按房间去重落盘并供检索
- **群日报（B1，默认关）**：`dailyReport` —— 每天定时发当天条数/活跃人/金句，
  空数据不发
- **人物侧写（B2，默认关）**：`memory.profiles` —— 每回合在证据前加当前发言人的
  3–5 行侧写（5 分钟缓存）
- **黑话词典（B4，默认关）**：`learn.slang` —— `qq_learn_word` / `qq_slang`
- **兜底链（B5，默认关）**：`stt.serverFallback` 走协议端语音转文字；
  `imageRecognition.serverOcr` 注册 `qq_read_image_text`
- **知识库增强（B6，默认关）**：`kb.rerankWeight` 二阶重排、`kb.ingestUrls`
  网页抓取入库（SSRF 守卫）
- **知识库（P0–P2）**：工作区 `inbox/`、`downloads/`、`kb/raw/` 的文档被增量摄取
  （sha256 判变、串行队列、单文件失败不影响整轮）；原生解析 md/txt/html，
  PDF/Office/图片走可选的 Docling sidecar（`kb.doclingUrl`，没配时图片直接跳过）
- **标题感知分块**：按 Markdown 标题分段，块带标题路径、行号与页码；超长段按上限
  拆分并保留重叠，单行超长时按字符硬切。旧块归档（软删除）而不是直接删
- **`qq_kb_search` 工具**：只读检索用户资料，返回带
  `[知识库·标题·标题路径·第 N 段]` 出处的原文；不传 query 时列出当前房间可见的目录
- **混合检索**：中文二元组 + IDF（标题命中加权）+ 向量余弦（复用记忆的 embed 服务
  与 `vec.bin` 格式），`kb.vectorWeight` 调权重
- **集合可见范围**：`kb.scopes` JSON 把集合绑定到房间；别的房间连候选都进不来
- **每回合知识库证据**：`kb.injectTop` / `kb.injectChars`；与记忆证据分两段，
  都没命中时组包与从前逐字节一致
- **后台「知识库」页**：文档清单（状态/块数/大小/失败原因）、扫描进度、块预览、
  移除/恢复、重建向量、集合可见范围一览；设置表单直接改 `kb` 段
- **记忆候选 → 技能草稿**：后台「记忆审核」页对候选点「写成技能」，写入技能待审区
  （带来源 metadata），确认后才启用
- **KB 评测**：`npm run eval:kb`（合成 16 题，hit@1 / hit@5 / MRR / p95；`--enforce`
  当回归门槛）。文档见 [docs/knowledge-base.md](docs/knowledge-base.md)
- **落雪（LX Music）音源**：`music.lxSources`（JSON 数组）配置远程音源脚本，点歌时
  先进音源解析播放直链，再退回网易云。脚本跑在受限 `vm` 上下文里（无 `process`/
  `require`/`fetch`，只有走 HTTP 闸门的 `lx.request`，禁 eval、带执行超时）；
  默认空 = 不启用
- **点歌默认发语音条，文件由开关控制**：`qq_send_music_card` 不再发官方音乐卡片
  ——SnowLuma 的签名服务已下线，回退卡片在现行 QQ 上只显示「发送者版本过低，
  无法展示内容」（SnowLuma #365）。现在解析 → 下载 → **默认发语音条**；
  后台「点歌发文件」（`music.sendFile`，默认关）打开后改发音频文件
  （文件名带歌名/歌手）。`qq_send_music_voice` 始终发语音条

- **技能系统（P0–P2）**：磁盘上的 Agent Skills 目录包（`<dshHome>/channel-qq/skills`），
  接进宿主的 `skill` 目录与 `/名字` 触发；新增 `qq_skill` 工具按房间列出/加载
- 技能可见范围：`all` / `dm` / `groups` / `rooms` / `none`，可叠加「仅管理员」与停用；
  **每次加载/触发现算**，改完下一回合生效。宿主目录只收全局可见的技能，受限技能
  走 `qq_skill`，避免描述泄露到每个房间
- 后台「技能」页：列表（含待审与坏文件原因）、新建/编辑、启停、删除、URL/粘贴导入；
  导入一律先进 `.staging` 待审区，确认后才转正
- 技能脚本：`skills.allowScripts`（全局）+ `channel-qq.scripts`（单个技能）双开关
- 技能使用计数：加载 / `/名字` 触发分别记，后台列表直接看；计数在
  `<dshHome>/channel-qq/skills-stats.json`，不写回 SKILL.md
- 导入支持 GitHub 目录链接（`…/tree/<ref>/<path>`，递归下载，上限 200 个文件）
- **本机 embed 服务可离线安装**：`install.sh` 从 ModelScope 的 Qdrant ONNX 包预置模型，
  新增 `--model-path` / `DSH_EMBED_MODEL_PATH`（HF 不可达时不再卡在下载）
- **发送侧健康探测**：后台只读路由 `/api/healthz`（仅 loopback），内部一次
  `get_status` 往返、不产生消息；返回 socket 状态、online/good、延迟与最近收帧时间

- **自动换血（会话体积看门狗）**：按模型声明的上下文窗口，`tokens ≥ 窗口 × 0.85`
  时自动备份历史、释放会话、写续接种子；排在宿主压缩之后兜底
- **连续 400 主动换血**：订阅 `agent/error`，10 分钟内同类上下文错误 2 次即换血
  （30 分钟冷却），比体积看门狗更快
- **会话体积曲线**：看门狗每轮写 `session-size.jsonl`，后台「指标」页画 sparkline
- **供应商保存自动补上下文长度**：没填时按内置目录（models.dev）补
：从网关 `/v1/models` 拉模型列表、每个模型可填上下文长度/最大输出、
  内置 models.dev 模型目录（`assets/model-context.json`，`node scripts/update-model-catalog.mjs` 更新）
- **默认供应商切到本机 8317（workbuddy）**，模型 `deepseek-v4.1-flash-1017`（窗口 1M）

- **每包注入运行环境事实**：模型/图片能力/上下文窗口 + 「历史里相反的说法作废」，
  防止模型把旧环境结论（例如「看不到图」）当事实自我强化
- **无人值守防挂起**：安装 `bubblewrap` 修好 bash 沙箱后端；persona 增加
  「不要请求 sandbox_permissions / 用 write 工具写文件」的规则
- **回合卡死看门狗**：`maxTurnMinutes`（默认 10）——回合超过该时长仍未结束就强制换血。
  无人值守时宿主的沙箱升级审批没人应答，会永久挂住该房间（2026-10-21 群会话卡死 5 小时）。
  修法是把 `permission` 预设的 `workspace-write.approval` 设为 `never`——**不要**改
  approval 的全局 policy，否则 permission-presets 匹配不到预设、channel-qq 无法启动
- **定期换血**：`maxAgeDays`（默认 7 天，0 关闭），按 `session-reset-state.json`
  里每房间的上次换血时间判断
- **激进房间**：`strictRooms` + `strictThresholdRatio`（默认 0.6），图片/工具多的
  房间更早换血
- **换血种子提示补记**：默认种子要求先检查重要结论是否落到 `MEMORY.md`/`memory/`
- **管理员 `/换血` 指令**：私聊发送即换血（确定性处理、不经模型），历史先备份

### 修复

- **表情包打标看不到图**：视觉消息用了 OpenAI 的 `image_url` 形状，而宿主
  `llm.stream` 只认 `{type:'image', attachment}`（附件先经 `attachments.saveImage`
  落盘）。模型收到的消息里没有图，回一句「未收到图片」，于是整库 67 张的标签
  退化成「疑问/无语/尴尬」，`qq_send_sticker` 按情绪搜不到任何合适的。现在改走
  附件，并按**文件头**判断媒体类型（`.png` 里装 GIF/WebP 的情况很常见，声明错
  会被宿主拒绝）；推理模型不输出 JSON 时从散文里抠描述（两轮尝试），占位标签
  （`情绪1`）在读取时清掉
- **后台「全部重新打标」**：表情页新增按钮，对全库逐张重跑视觉打标（后台执行、
  进度写日志），用来修复历史脏标签；「扫描新图」不再谎称会刷新标签
- **表情包发送失败**：`CHANNEL_QQ_NAPCAT_ROOTS` 里声明了 `~/.dsh/...`，但
  容器用户读不到 `/root`（700），路径直传 `EACCES`。现在 **≤256KB 的文件一律
  base64 内联**（表情包/短语音都走这条），不再依赖"配置说能读"；顺带修了
  Windows 盘符被冒号分隔符拆开的解析 bug

- **向量索引批量重建被回合超时误伤**：`memory.vectorTimeoutMs` 的 800ms 是"别拖住
  一回合"的上限，却也被夜间重建与知识库首次索引复用——每批 16 条长文本经常超过
  1s，于是每批都判超时、一条也写不进去（线上 97 条记忆块长期补不上、KB 向量为空）。
  重建改用独立的宽超时适配器（15s），查询路径仍是 800ms
- **知识库向量重建把"全部失败"当成"没有变化"**：一条都没嵌成功时提前返回、既不
  写文件也不记日志，看起来像向量检索没开。现在只在**确实没有缺失块**时提前返回，
  失败会如实报告并留下"下次重试"的状态

- **多模态模型被声明成纯文本**：`workbuddy/deepseek-v4.1-flash-1017` 的
  `input` 只写了 `text`，入站图片在预检里被替换成「图片」占位。已补 `image`；
  供应商页的模型行新增「图」勾选，保存时还会按 models.dev 的能力表自动补
- 日志页在 360/414px 下横向溢出：错误聚合标题行不换行、聚合行的长片段没有
  `min-width:0` / `overflow-wrap`。两处 CSS 已修，线上只读巡检 0px 溢出。

- 技能仓库默认放在 `dshHome` 而不是工作区：工作区对模型可写，而技能正文会进系统
  提示——放在那里等于给注入留一条持久化后门
- `qq_memory_search`：深召回工具——在工作区 md 的 600 字原文块里搜，一次 3–8 条，
  带文件与行号出处、跨房间（`memory.v2` 关着时返回「未启用」而不是报错）
- 夜间 `memory.chunks`（03:50）：工作区 `memory/`、`knowledge/`、`learning/` 的 md
  切块入索引，幂等、旧块归档不删
- 后台「记忆」页的**索引状态卡**：结构记录 / 原文块 / 向量各多少条、多少条参与检索
- 知识抽取器（地址 / 模型 / API Key）可在后台配置，留空回退环境变量
- 手写 JSON 的配置项（事件书等）多了「格式化」按钮
- 后台「音乐」页：曲库账号（网易云 / 酷狗）扫码登录、登录态、清除登录、搜索自检；
  二维码在浏览器本地生成，登录 key 不出本机。酷狗 API 地址进配置（`music.kugouApiBase`）

### 变更

- **默认协议端从 NapCat 换成 SnowLuma**（Docker 镜像内置 Linux QQ + Xvfb + noVNC）：
  固定 `NapCat v4.15.0 + QQ 3.2.21` 后仍被腾讯按客户端指纹静默风控（`1006514 网络连接异常`，
  能收不能发）。模板见 `deploy/snowluma/compose.yaml`；NapCat 保留为回滚方案。

### 修复（2026-10-19 第二轮排查，按模块）

**配置 / 数据安全**
- **主群号存成字符串导致一串比较恒假**：schema 把 `primaryGroup` 声明成字符串，而消费方全是
  `chatId === primaryGroup` 的严格比较 ⇒ 偷表情包、主群专用回复、按群覆盖全部静默失效。
  改为 `number`，并在 `resolveConfig` 里按 schema 做**无损类型归一**（数字串→数字、
  `"true"/"false"`→布尔、数字数组逐项归一）。
- 好感度 `book(NaN)` 会把分数写成 NaN → JSON 变 `null` → 重启后**整份状态（分数+全部事件史）被丢弃**：入口直接拒绝非有限数。
- 歌单读失败被当成空歌单、紧接着写回 `[]`（主动破坏数据）：读失败直接报错中止，`list` 不再重写文件。
- 口癖库读盘失败后仍会写盘（把文件抹成空数组）：读失败后本次运行拒绝写盘；`groupId: null` 不再被洗成 `0`。
- 语录写入失败被吞、工具仍回 `ok:true`：工具路径改为失败即抛错（自动收录仍尽力而为）。

**隐私 / 安全**
- 私聊生图省略 `target` 时会发进主群：只有 `isGroup=true` 才回落到主群，否则报错要求补 target。
- 审批分级可被 `
m`、`rm --recursive --force` 绕过（判成 L0 直接执行）：归一化补上长选项与命令前转义。
- 审批并发批准两次会产生幽灵令牌：读改写加文件锁；回执改为**发送成功才删**（失败保留重试）；
  回执发给全部管理员（旧实现只发 `admins[0]`）；管理员名单改为**实时读取**（撤权立即生效）；
  群里发「待批/批准」不再回复（旧行为等于告诉任何群友这里有审批后门）；补申请/批准/拒绝的审计日志。
- `applyPatch` 跳过 `__proto__`/`constructor`/`prototype`（原型污染，HTTP 面有校验，公共函数仍需自保）。

**功能全废 / 静默失效**
- `qq_search_history` 的正则锚在整段开头，而真实入站包是多行的 ⇒ **永远返回空**。改为逐行找聊天行，并剥离昵称前的不可见控制符。
- 旧名改写会二次替换自己产生的文本（`qq_remind_at` → `（action=add）（action=add_at）`）：改为一次扫描 + 查表。
- RSS 水位线假设 feed 一定新→旧：升序 feed 会永久丢新条目、反复重推历史。按发布日期判方向。
- 后台「重建会话」把 UUID 会话（Web/自动化）当 QQ 房间列出 ⇒ 41/45 条无效：只列 `qq-*`；重建返回真实文件数（旧字段是 0/1 标志）。
- 风控回执把"加权条数"说成"条数"（复读按双倍计），照着调阈值只会越调越偏：回执同时给原始条数与加权数。
- 表情包「随机兜底」只在最新 200 张里挑：新增全库随机。

**静默失败 / 资源**
- 音乐发送绕过限流队列（且卡片发送没 await）：统一走 `out.push`；临时音频在 `finally` 里清理（发送失败也不留垃圾）。
- 音乐两个实现（面板/工具）在没配工作区时写到不同目录：统一兜底目录。
- TTS 超过 800 字只写日志、不回告模型：结果里带 `truncatedFrom`，工具返回 `note`。
- 提醒：一次性提醒触发后永不清理（文件无界增长）→ 保留 7 天后清理；`tick` 加互斥（send 超过 30s 会重复推送）。
- 配置保存先改内存后写盘（写盘失败时进程/磁盘/热重载三方差且无日志）：改为**先落盘、成功后才改内存**，失败回滚并记日志。
- 工具区同步 / 切换日说明：投递有失败时不再记账（失败者永久收不到），最多重试 3 次。

**已核实但未改**（报告标注弱/复现不了）：表情包多行绘制实测正常（3 行都画出）；
`tierOfSession` 只管 `qq-` 会话是设计边界；`learn/quotes/reminders` 的 live 字段读的是同一个
配置对象引用，不需要 `watches`；RSS `add/remove` 的持久化需要把配置存储接进工具层，留待下一轮。
### 修复

- **记忆证据从未注入**（三处叠加，2026-10-19 线上实测发现）：
  ① `inbound` 在装载表里早于 `memory`，注入面在 apply 时取到 `undefined` 就此定死 →
  改为每次组包现查；② 私聊路径直接提交 `composeDm` 的渲染结果，真正装证据的
  `compose()` 从没跑过、算好的召回被整个丢掉 → 召回改由组包器自己算；
  ③ `qq-tools` 没监听 `tools.v2` / `memory.v2`，后台标着「自动重载」却要重启
- **原文块会吃满注入预算**：一块约 400 字，挤进 600 字预算后整回合只剩一条证据
  （实测 recall 反而归零）→ 检索器加 `accept` 过滤、服务层排除 `isChunkRecord`，
  原文块只对深召回工具可见
- embed 服务默认地址从 `17861` 改为 `8801`（与 `install.sh`、systemd 单元一致）
- **网易云搜索从未搜到过歌**：`/api/search/get/web` 现在返回加密串，解析出来恒为空 →
  改用 `/api/cloudsearch/pc`，并兼容两套字段名（`ar`/`dt` 与 `artists`/`duration`）
- **酷狗自建 API 一直被 HTTP 闸门拦下**（本机地址被判为内网/保留地址）→ 显式放行；
  连不上时给出"先起 KuGouMusicApi"的说明，而不是 `fetch failed`
- 人格页异步加载回来得比导航晚时抛 `Cannot set properties of undefined` → 加渲染代数
  守卫，`setNote` 对已卸载节点静默返回

### 文档

- `docs/memory.md`：注入与深召回的分工表、首次建索引的一次性引导、状态改为"默认关、线上已开"
- `docs/deployment.md` §13 重写：改用仓库自带的 `deploy/embed-server/install.sh`，
  补 `MemoryMax=1500M` 与两个实测坑、一次性引导、会话原件验收命令
- 发布与配置：写明 `prune` 是手动的、`rollback` 只回代码（配置/记忆/会话另有备份）

### 计划中

- 记忆检索接入向量服务后复测 60 题基准（当前 recall@8 = 0.14，门槛 0.85）
- 群聊准入的模型判定（等真实流量后再定）

## [0.1.0] - 2026-10-18

首个公开版本。

### 新增

- OneBot v11 / NapCat 接入：群聊、私聊、图片、语音、文件、引用回复、戳一戳
- 工具面：83 个细粒度工具；`tools.v2` 合并为 17 个动作组
- 群聊准入（`planner`）：被叫必回、其余看情况、别的 bot 与纯表情挡下
- 长期记忆：日记 → 结构化记录 → 检索；夜间巩固、遗忘曲线、DIGEST
- 主动行为（`proactive.v2`）：事件书驱动巡逻、早报、主动私聊
- 管理后台：26 个页面，配置热生效、审计、会话重建、模型供应商管理
- 模型供应商：三种协议 + 自定义请求头 + 五档连通性实测
- 审批网关：L0–L3 分级、一次性令牌、IM 远程批准（`待批 / 申请 / 批准 / 拒绝`）

### 工程

- 门禁：类型检查、481 项测试、分层规则、体积棘轮、golden 快照
- 发布：`deploy/release.mjs`（验签 + 原子切换 + 一条命令回滚）
