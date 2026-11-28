# 随 VSIX 分发 PhotoCraft CLI

Status: Done

Windows x64 桌面用户安装 GameFlow 后即可离线渲染 PSD 复杂切图和可见性预览。现有 VSIX 白名单只包含插件代码、Webview 和 schema，宿主在配置路径、Windows 安装目录和 PATH 中都找不到 CLI 时会报告缺失。

## 分发与调用

- 继续生成通用 VSIX。打包阶段使用 PhotoCraft 0.23.1 官方 Windows x64 便携 ZIP，按发布资产的 SHA-256 校验，然后提取 CLI、许可证、字体授权及署名。开发构建可以使用本机 CLI。离线打包可以提供同一份 ZIP。
- 显式配置的绝对路径优先。Windows x64 扩展宿主接着查找 VSIX 内的 CLI，再沿用本机查找顺序。其他宿主继续使用对应平台的本机 CLI。
- 只改变桌面渲染器的来源。PSD 快照、命令参数和导出格式沿用现有协议。

## 验收

- 构建通用 VSIX，核对归档中的 CLI、许可证和署名，并验证内部更新工具可读取该包。错误摘要应中止打包。
- 在 Windows x64 上隔离 PATH 和默认安装目录，从打包产物运行真实 CLI，将仓库 PSD 的分组切图和可见性预览渲染为 PNG。设置一个无效绝对路径时仍返回配置错误。

## 验证结果

0.1.19 通用 VSIX 为 64,189,120 字节，内部更新工具成功读取。包内 CLI 与 17 份许可证、署名及通知文件逐一匹配官方便携 ZIP。损坏的缓存 ZIP 在解包前被 SHA-256 校验拒绝。

在 Windows x64 上解开 0.1.18 和 0.1.19 的 VSIX，各用独立的 VS Code 用户目录启动，`--extensionDevelopmentPath` 指向解开的 `extension` 目录，`--extensionTestsPath` 指向仓库的 `test/photocraft-vsix-smoke.cjs`。屏蔽本机 CLI 后，旧包复现「未找到 PhotoCraft CLI」。新包用示例 PSD 的「开始按钮」组生成两张不同的 960 × 640 PNG，显式指定无效路径时也按预期返回错误。429 项共享测试和 33 项分发测试通过。
