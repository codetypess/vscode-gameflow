# 单独安装 PhotoCraft CLI

Status: Done

内置 Windows 和 macOS CLI 后，通用 VSIX 达到约 176 MiB，每次更新插件都会重新下载 CLI。PhotoCraft 官方提供独立发行包，用户可为扩展宿主安装所需版本。

## 分发与调用

- 打包阶段构建插件和 Webview。VSIX 白名单排除历史构建留下的 PhotoCraft CLI、许可证和 ZIP 缓存。内部分发继续使用单个通用 VSIX。
- 扩展宿主优先使用 `gameflow.photoCraftCliPath` 指定的绝对路径，留空时在 Windows 查找默认安装目录，然后从 PATH 查找。macOS 及其他宿主直接查找 PATH。缺少 CLI 时提示单独安装并配置路径。

## 验收

- 在没有 PhotoCraft 缓存的目录构建通用 VSIX，验证内部更新工具可读取且文件小于 3 MiB。打包白名单测试应覆盖本地存在旧 CLI 或 ZIP 缓存的场景。
- 从精简包启动独立 VS Code 配置，隔离机上的 CLI。缺少 CLI 时应提示配置。通过路径设置及 PATH 分别调用外部 CLI，验证 PSD 分组切图和可见性预览。无效的显式路径优先返回错误。

## 验证结果

在无 CLI 缓存的目录生成了 1,868,981 字节的通用 VSIX，归档中没有 PhotoCraft 文件，内部更新工具可读取。34 项分发测试通过，包括本地留有旧二进制和 ZIP 的情况。

在 macOS 上从 VS Code 安装精简包后，缺少 CLI 时显示独立安装提示。通过绝对路径设置生成了分组切图和可见性预览，通过 PATH 也成功渲染分组切图。无效的显式路径优先报错。用精简包强制覆盖同版本旧包后，安装目录中的内置 CLI 已清除。
