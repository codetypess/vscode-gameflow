# 随 VSIX 分发 PhotoCraft CLI

Status: Superseded

当前分发规则见[单独安装 PhotoCraft CLI](external-photocraft-cli.md)。

Windows x64 桌面用户已可用内置 CLI 离线渲染 PSD 复杂切图和可见性预览。现有打包脚本和 VSIX 白名单仅包含 Windows x64 CLI，宿主也仅在 Windows x64 上查找内置 CLI。因此 macOS 宿主在 PATH 中没有 CLI 时会报告缺失。

## 分发与调用

- 通用 VSIX 同时分发 PhotoCraft 0.23.1 的 Windows x64 与 macOS Universal CLI。打包脚本校验两个官方 ZIP 的 SHA-256，提取 CLI 和随附的许可证、通知及署名。离线打包可用 `dist/` 中的官方 ZIP 缓存。
- 显式配置的绝对路径优先。Windows x64、macOS arm64 和 macOS x64 扩展宿主接着查找 VSIX 中适用的 CLI，再走本机查找。macOS 打包时赋予 CLI 执行权限，宿主可为 ZIP 解包后丢失权限的内置 CLI 恢复所有者执行位。

## 验收

- 构建通用 VSIX，核对两个平台的 CLI、许可证和署名，并验证内部更新工具可读取该包。错误摘要应中止打包。
- 用独立 VS Code 测试配置隔离 PATH 和 Windows 默认安装目录，从打包产物运行真实 CLI，将仓库 PSD 的分组切图和可见性预览渲染为 PNG。设置无效绝对路径时仍返回配置错误。
- 核对 macOS CLI 同时包含 arm64 和 x86_64，运行 macOS 测试时先清除测试安装副本的执行位，验证宿主能恢复权限并渲染。

## 验证结果

Windows x64 初次内置时，0.1.19 通用 VSIX 为 64,189,120 字节，内部更新工具成功读取。包内 CLI 与 17 份许可证、署名及通知文件逐一匹配官方便携 ZIP。损坏的缓存 ZIP 在解包前被 SHA-256 校验拒绝。

在 Windows x64 上解开 0.1.18 和 0.1.19 的 VSIX，各用独立的 VS Code 用户目录启动，`--extensionDevelopmentPath` 指向解开的 `extension` 目录，`--extensionTestsPath` 指向仓库的 `test/photocraft-vsix-smoke.cjs`。屏蔽本机 CLI 后，旧包复现「未找到 PhotoCraft CLI」。新包用示例 PSD 的「开始按钮」组生成两张不同的 960 × 640 PNG，显式指定无效路径时也按预期返回错误。429 项共享测试和 33 项分发测试通过。

加入 macOS CLI 后，通用 VSIX 为 184,159,663 字节，内部更新工具成功读取。Windows 和 macOS 的 CLI 与各自的 17 份许可证、署名及通知文件均与官方 ZIP 一致。损坏的 macOS 缓存在解包前被拒绝。

Apple Silicon 上使用同一冒烟测试复现旧构建的 CLI 缺失，再从 VS Code 安装新包，清除测试副本的执行位并隔离 PATH。扩展恢复权限，成功生成分组切图和可见性预览，显式指定无效路径也按预期返回错误。通过 Rosetta 运行 x86_64 CLI 同样生成了示例 PSD 的 PNG。34 项分发测试通过。共享测试通过 440 项，排行榜 Prefab 导出用例在当前变更及基线均失败。
