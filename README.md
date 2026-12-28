# 随堂记 · dsh-course-notes

在 DSH 中持续观察前台浏览器：打开 B 站课程视频后，自动整理可获得的讲解、简介、弹幕和评论，按学科写入 Word 知识笔记与学习手册，并经 `dsh-memory-evolve` 投递到一个新的 DSH 对话。同一视频不会重复处理。

## 依赖插件

随堂记不打包依赖插件，需要先在同一个 DSH profile 中安装并启用 `@escapekarma49/dsh-memory-evolve`。`package.json` 固定声明依赖版本 `0.11.1`：随堂记复用该版本 `lib/session-orch.js` 提供的 `SessionOrch` 与 `SessionOrchStore` 来创建新会话并投递笔记。未安装依赖时，自动投递阶段会失败并提示「找不到 dsh-memory-evolve 的会话编排模块」。

还要保留 `cordis.patch.yml` 中对 `dsh-memory-evolve` 的配置（`sessionEnabled: true`）。`dsh-video-coursemap` 只是设计思路的参考来源，不是运行依赖；配置中禁用它的观察器，是为了在它已安装时避免与随堂记重复处理同一课程。

## 使用

安装该本地 bundle 后，在 DSH「设置 → 视频课程笔记」查看状态和暂停/恢复；在设置页打开开关（默认开启）后，用 Chrome / Edge 等受支持的浏览器播放 B 站视频。当前台视频页持续稳定两个观察周期，后台开始整理。

也可以在对话里使用 `video_notes_status` 和 `video_notes_check`。`video_notes_check` 只额外观察一次，仍走同一去重与退避规则。

输出位于配置的 `outputDir`（当前工作区的 `课程笔记/`）：

- `单节/<BV号>-p<分P>/知识笔记.docx`：单节笔记、知识地图和讨论焦点；
- `学科/<学科>/学习手册.docx`：从全部已确认课程重建的学科知识地图与笔记；
- `课程总览.docx`：学科总览；
- `.course-notes/`：内部状态、证据快照、运行日志。

所需配置在 `cordis.patch.yml`（换机器时按本机路径修改）。默认只识别 `bilibili.com/video/BV…` 标准视频页，前台浏览器标签页；多 P 用 URL 的 `p` 参数区分。首版不处理直播、番剧、B 站课堂或后台标签播放。

## 数据来源与降级

转写默认用本机 CPU 的 faster-whisper `small` 模型；若在插件目录提供 `.deps/cuda` 的 CUDA 运行库，也可把 `asrDevice` 设为 `auto` 后用显卡。

视频信息通过 BV 号精确读取，不用标题搜索。有公开字幕时用字幕；没有时尝试用本机 faster-whisper 从公开音轨做离线转写（临时音频在转写完成后删除，不读取浏览器 Cookie）。再结合公开可取得的弹幕与评论样本。任何数据缺失都会记录在笔记的「资料范围与限制」里，不会用猜测补齐；完全拿不到讲解资料时仍可能生成，但会明确标注证据不足。

需要 DSH 默认模型可用；转写需要本机 `python` 中安装 faster-whisper，Word 生成需要 DSH 捆绑 Python 的 python-docx。若转写不可用，会降级为只用可取得的字幕或文本资料。

## 投递

笔记与手册通过 Word 校验后，应用复用 `dsh-memory-evolve` 的 `SessionOrch` 新建标准会话（同一份安装代码、同一份会话记录目录），要求它在对话框中 `present` 这两个 Word 文件。应用通过新会话的 `snapshotEvents()` 确认 `deliverables/presented` 包含两个文件后才算投递完成；失败会重试同一个会话。Memory Evolve 的「会话编排」（sessionEnabled）由 bundle 配置打开。结构化课程状态由本应用文件保存，记忆不承担数据库职责；新会话可正常用 memory 记录学习进展。

## 边界

「实时」指持续观察并在稳定确认后立即整理，不提供边播放边显示的逐字摘要；每节课只生成一次。模型生成结果需以原视频和原始资料为准。

本 bundle 的自动观察/笔记产品思路参考已安装的 `dsh-video-coursemap`（MIT，`https://github.com/linner1224/dsh-video-coursemap`）及其安装版 2.0.0；未直接改写 profile 中的原插件包。原 `dsh-video-coursemap` 轮询行由本 bundle 禁用，避免两个观察器重复生成。

换电脑时请参考工作区根目录的 `MIGRATION.md`：复制应用与 `课程笔记`（包括隐藏的 `.course-notes`），再修改新路径并重新安装本地插件。
