# B站笔记 · dsh-bilibili-notes v0.1.4

在 DSH 中持续观察前台浏览器：打开 B 站课程视频后，先用「元数据预筛 + 开场讲解复核」判断是否为值得整理的课程，通过后才抓取完整讲解、弹幕与评论，按学科生成单视频知识笔记：本地保存一份单科（单视频）Word，同时通过内置的 FlowUs 官方 MCP 客户端写入 FlowUs 的「B站课程笔记」目录（每个视频一个页面）。同一视频不会重复处理，生成后会投递到一个新的 DSH 对话。

## 依赖

- `@escapekarma49/dsh-memory-evolve` 0.11.1：复用其 `SessionOrch` / `SessionOrchStore` 创建并校验投递会话；需要 `sessionEnabled: true`。未安装时自动投递阶段会失败并提示查找会话编排模块。
- FlowUs：使用官方托管 MCP 服务 `https://mcp.flowus.cn/message`（OAuth 2.1 浏览器授权），授权与 MCP 客户端已内置在本插件中，**不需要安装 FlowUs CLI、不需要安装 dsh-flowus**。
- 本地转写依赖系统 Python 的 `faster-whisper==1.2.1`；Word 生成使用 DSH 自带 Python 的 python-docx。
- `dsh-video-coursemap` 不是运行依赖，也不需要在 profile 中安装；旧版已从插件管理卸载，避免两个观察器重复处理同一课程。

## 安装（v0.1.4）

### 方式一：GitHub Release `.tgz`（推荐，无需 git / npm）

```powershell
dsh plugin --profile desktop add "https://github.com/xuleo1126/dsh-bilibili-notes/releases/download/v0.1.4/dsh-bilibili-notes-0.1.4.tgz"
```

也可以从 GitHub 仓库的 Releases 页面下载 `.tgz`，在 DSH 插件管理里选择本地插件/包安装。安装或更新后需要重启 DSH。

### 方式二：插件市场

在市场搜索 `B站笔记` 或 `dsh-bilibili-notes` 一键安装（市场索引收录后可用）。市场安装同样走 Release `.tgz`，不需要本机安装 git。

### 方式三：GitHub 源码（需要本机有 git）

```powershell
dsh plugin --profile desktop add github:xuleo1126/dsh-bilibili-notes
```

这种方式才能在插件目录用 `git pull` 更新源码；用 tgz/市场安装时，更新请重新安装新版本包。

## 配置（安装后必做）

插件包不再包含任何机器绝对路径。请在当前 profile 的 `cordis.patch.yml`（Windows 默认 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`）末尾加入：

```yaml
- id: dsh-bilibili-notes
  config:
    workspaceDir: 'D:\Study\Video notes'
    outputDir: 'D:\Study\Video notes\课程笔记'
    asrPython: 'python'
```

- `workspaceDir`：你的工作区；`outputDir`：笔记输出目录（`课程笔记`）。
- `asrPython`：本机装有 `faster-whisper` 的 Python 路径或命令名；DSH 自带 Python 也行（`C:\Users\你\.dsh\dsh-runtimes\...\python\python.exe`）。
- profile patch 的 `config` 会整体替换 bundle 行的 `config`（不是深合并），但未填写的字段由插件默认值补齐，所以一般只写上面几项即可。若 profile 里已有 `- id: dsh-bilibili-notes`，请合并到该条目而不是重复插入。
- 其它可选配置：`pollIntervalMs`（默认 8000）、`stablePolls`（默认 2）、`minClassifyConfidence`（默认 0.6）、`screeningSeconds`（默认 300）、`flowusEnabled`（默认 true）、`flowusRootTitle`（默认 `B站课程笔记`）、`updateCheck`（默认 true）。

## 使用

1. 在 DSH「设置 → B站笔记」点击「连接 FlowUs」，在浏览器确认授权。授权令牌只保存在本机 `~/.dsh/course-notes/flowus-oauth.json`（`DSH_HOME` 可覆盖），不会写进插件或迁移包。
2. 确认 FlowUs 中存在目录页面「B站课程笔记」（已在 FlowUs 创建好；标题可通过 `flowusRootTitle` 配置）。插件只查找它，不会重复创建根目录。
3. 打开开关（默认开启）后，用受支持的浏览器播放标准 B 站视频页。支持 Chrome、Edge、Chromium、Brave、Vivaldi、Opera、Firefox 系（Firefox/LibreWolf/Waterfox/Yandex）、360 系列、QQ 浏览器、搜狗浏览器、傲游、UC 浏览器、夸克等（取决于浏览器是否通过 UIA 暴露地址栏）。当前台视频稳定两个观察周期后进入处理。
4. 设置页可查看状态、暂停/恢复、立即检查、重试失败任务和重新授权 FlowUs。对话里可用 `video_notes_status` 和 `video_notes_check`（只额外观察一次，仍遵守去重与退避；可传指定 `url`）。

## 版本与更新提示（v0.1.2 起）

- 设置页「B站笔记」显示当前版本号，并提供「检查更新」按钮。
- 插件启动约 4 秒后自动检查一次 GitHub `xuleo1126/dsh-bilibili-notes` 的 `main/package.json` 版本，之后默认每 6 小时检查一次（`updateCheckIntervalMs` 可配置）；若远程版本高于本机，会在设置页和 `video_notes_status` 中提示「发现新版本」并给出仓库链接。
- 优先读取公开的 `raw.githubusercontent.com` 清单；若公开源不可用（例如仓库被设为私有或网络受限），则回退为用本机 Git 凭据执行 `git fetch origin main` 并读取 `FETCH_HEAD:package.json`，不读取、不打印、不保存任何令牌。回退模式要求插件目录保留 `.git`、配置了 `origin` 且本机 Git 凭据可用（`GIT_TERMINAL_PROMPT=0` 防止卡在交互登录）。
- 插件只提示更新，不会自动下载或安装；源码安装的可 `git pull` 后重启 DSH，tgz/市场安装的请从 Releases 下载最新 `.tgz` 重新安装后重启 DSH。检查失败只会在设置页显示原因，不影响笔记功能。

## 课程判断（v0.1.1 方案 C）

1. **元数据预筛（规则）**：明显过短（默认不足 30 秒且无教学特征），或分区为音乐/娱乐/生活等且标题、简介、标签都没有教学特征时直接忽略，不调用模型、不抓字幕/转写。
2. **开场讲解复核（模型 + 真实内容）**：其余视频会先取公开字幕；没有字幕时用 faster-whisper 只转写开头 `screeningSeconds`（默认 300 秒）作为样本，并附少量评论样本。模型结合元数据与开场讲解判断 `isCourse`、给出 0~1 的 `confidence` 和理由；有实际讲解时以讲解内容为主要依据，标题/分区只作辅助；若标题像教程但实际在带货或闲聊，会判为非课程。
3. **阈值**：`minClassifyConfidence`（默认 0.6）。判为非课程或置信度低于阈值的记录标记为 `ignored`，不会抓取完整资料、不会生成 Word/FlowUs 页面，也不会创建投递会话；忽略理由保存在状态中，设置页可看到。
4. 拿不到字幕且转写失败时降级为元数据 + 评论样本判断，提示词要求结论更保守并说明依据。判定通过后才收集完整讲解、弹幕与评论并生成总结。

## 输出

**FlowUs**（每个视频一个页面，直接挂在「B站课程笔记」下）：

```text
B站课程笔记
├─ 视频标题 A（单视频知识笔记）
├─ 视频标题 B（单视频知识笔记）
└─ ...
```

页面正文与 Word 结构一致：一句话摘要、核心知识、知识地图、弹幕与评论中的关注点、资料范围与限制、来源；并保留学科、UP 主、时长/分P、关键词、整理时间等元数据。页面创建使用幂等键并回读校验；`library.json` 中保存 `flowus.pageId`，重试不会重复建页。

**本地**（只保留单视频 Word，不再生成学科学习手册和课程总览）：

- `课程笔记/单科笔记（单视频）/<BV号>-p<分P>/知识笔记.docx`：该视频的单科 Word 笔记；
- `课程笔记/.course-notes/`：状态、学科、`library.json`、证据快照、日志、已发布的 FlowUs pageId；
- 升级前的 `单节/`、`学科/`、`课程总览.docx` 保持原样，不删除；旧 16 篇笔记已通过补传脚本写入 FlowUs。

**新会话投递**：Word 校验并写入 FlowUs 后，复用 `dsh-memory-evolve` 的 `SessionOrch` 新建标准会话，要求 `present` 本地单科 Word，并在回复里附上 FlowUs 页面链接；通过新会话 `snapshotEvents()` 的 `deliverables/presented` 确认 Word 已交付，失败会重试同一会话。文档生成或 FlowUs 写入失败时保留已完成部分并自动重试。

## 数据来源与降级

视频信息通过 BV 号精确读取。有公开字幕时用字幕；没有时尝试用本机 faster-whisper 对公开音轨做离线转写（临时音频在转写完成后删除，不读取浏览器 Cookie）。开场短转写只用于判断，完整转写用于后续总结。再结合公开可取得的弹幕与评论样本。任何数据缺失都会记录在笔记的「资料范围与限制」里，不会用猜测补齐；完全拿不到讲解资料时仍可能生成，但会明确标注证据不足。弹幕和评论只作为观众观点，不作为课程事实。

## 补传与维护脚本

- 授权：`node scripts/flowus-auth.mjs`（等价于设置页「连接 FlowUs」）。
- 补传历史笔记：`node scripts/backfill-flowus.mjs --output <课程笔记目录>`；支持 `--limit N`、`--key BV...:p1`、`--dry-run`，默认从 `课程笔记/.course-notes/library.json` 读取未发布或未校验的课程，逐篇写入 FlowUs 并回读校验。

## 边界

「实时」指持续观察并在稳定确认后立即整理，不提供边播放边显示的逐字摘要；每节课只生成一次。模型生成结果需以原视频和原始资料为准。只处理前台受支持浏览器的标准 B 站视频页（`bilibili.com/video/BV…`，按 BV 号与分 P 去重），不处理直播、番剧、B 站课堂或后台标签。

本 bundle 的自动观察/笔记产品思路参考已安装的 `dsh-video-coursemap`（MIT，`https://github.com/linner1224/dsh-video-coursemap`）及其安装版 2.0.0；FlowUs OAuth/MCP 协议细节参考了 `dsh-flowus`（Apache-2.0，`https://github.com/BlkSword/dsh-flowus`）。未直接改写 profile 中的原插件包。换电脑请参考工作区根目录的 [MIGRATION.md](../MIGRATION.md)。

## 安装/升级排查

| 现象 | 原因 | 解决 |
| --- | --- | --- |
| `ERR_PNPM_GIT_RESOLVE_FAILED` / `git` 不是内部或外部命令 | 用了 `github:` 安装但本机没有 git 或在 PATH 中 | 改用方式一的 Release `.tgz` URL，或在插件管理中安装本地 tgz |
| 装完看不到「设置 → B站笔记」或两个工具 | DSH 对插件模块有缓存，未重启 | 完全退出 DSH 后重启，刷新页面 |
| 设置页提示 FlowUs 未授权 | 新电脑还没授权，或令牌过期 | 点击「连接 FlowUs」完成浏览器 OAuth 授权；令牌只保存在本机 |
| 笔记生成到错误目录或找不到模型/转写 | profile 未配置 `workspaceDir` / `outputDir` / `asrPython` | 按上面「配置」在 profile `cordis.patch.yml` 添加 `- id: dsh-bilibili-notes` 的 config |
| Word 生成失败（python-docx） | 系统 Python/DSH Python 缺 python-docx | 使用 DSH 自带 Python，或 `python -m pip install python-docx` |
| 本地转写失败 / 只用字幕 | 未安装 faster-whisper 或缺模型 | `python -m pip install faster-whisper==1.2.1`；首次会下载 small 模型 |
| 设置页「检查更新失败」 | 访问不了 GitHub 或公开清单不可用且本机没有该仓库的 git 凭据 | 检查网络；或改用 tgz 手动更新。测试连接：`https://raw.githubusercontent.com/xuleo1126/dsh-bilibili-notes/main/package.json` |
| 旧插件 `dsh-video-coursemap` 仍显示或想启用 | 与 B站笔记功能重复，已不再需要 | 在插件管理中卸载它；不要同时开两个观察器 |
| 更新后旧进程仍显示旧版本 | DSH 主进程未完全重启 | 退出托盘/全部 DSH 进程后重新打开，再刷新设置页 |
