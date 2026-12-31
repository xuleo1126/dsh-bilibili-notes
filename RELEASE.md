# B站笔记 发版与 Release `.tgz` 流程

目标：每次发版都提供可直接下载的 GitHub Release `.tgz`，让新电脑**不需要 git、不需要 npm 账号**也能通过 DSH 插件管理/命令行安装。

## 1. 发版前检查

- [ ] `package.json` 的 `version` 已递增（如 `0.1.3`），且没有 `"private": true`
- [ ] `package.json` 的 `files` 覆盖全部运行时文件（`lib`、`scripts`、`locale`、`docs`、`client.js`、`cordis.patch.yml`、`README.md`、`RELEASE.md` 等）
- [ ] `cordis.patch.yml` 不含机器绝对路径（`workspaceDir`、`outputDir`、`asrPython` 留给 profile patch 配置）
- [ ] 单元测试通过：`node --test test/unit.test.js`
- [ ] 代码已提交并推送到 `main`

## 2. 打包

```powershell
cd "I:\DSH project\Video notes\dsh-course-notes"
node --test test/unit.test.js
npm pack --pack-destination "I:\DSH project\Video notes\dist"
```

产物：`dsh-course-notes-<版本>.tgz`。可用 `tar -tzf <tgz>` 检查内容，确认没有 `.git`、`node_modules`、测试/临时文件。

## 3. 打 tag 并创建 Release

```powershell
git tag v<版本>
git push origin main
git push origin v<版本>
```

在 GitHub 仓库 Releases 页面新建 Release：tag 选 `v<版本>`，标题同名，上传第 2 步的 `.tgz` 作为资产；发布说明写主要变更。

## 4. 发布后验证

1. Release 资产可下载，`Content-Length` 非 0，SHA256 与本地文件一致。
2. 在干净目录用 tgz 安装验证（无需 git）：
   ```powershell
   New-Item -ItemType Directory C:\temp\bn-release-check -Force | Out-Null
   npm install --prefix C:\temp\bn-release-check --ignore-scripts "https://github.com/xuleo1126/dsh-course-notes/releases/download/v<版本>/dsh-course-notes-<版本>.tgz"
   Test-Path C:\temp\bn-release-check\node_modules\dsh-course-notes\lib\index.js
   ```
3. 确认更新检查可读取公开版本：`https://raw.githubusercontent.com/xuleo1126/dsh-course-notes/main/package.json`。
4. 通知/等待插件市场索引收录；之后可在市场搜索 `B站笔记` / `dsh-course-notes` 免 git 安装。

## 5. 常见问题

- 仓库私有：Release 资产对未登录用户不可访问，插件市场也无法抓取；发版前确认仓库 public。
- 忘了传 `.tgz`：市场会回退到 `github:` 地址，没装 git 的用户安装失败；补传资产即可。
- 版本号不一致：tag、`package.json` version、Release 标题和资产文件名四者必须一致。
- 更新提示读取的是 `main/package.json` 的 version；发版必须先把新 version 推到 `main`。
