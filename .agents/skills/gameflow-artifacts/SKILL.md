---
name: gameflow-artifacts
description: 使用 GameFlow 插件 CLI 处理已保存的画布和产物。当用户要求生成或绑定 PSD、从 PSD 导入画板、切图、导出或绑定 Laya 预制体、同步原型与美术或预制体、保存画板快照、提取组件时使用。
---

# GameFlow 产物

在源码仓库使用 `node dist/gameflow.js`，尚未构建时执行 `npm run build`。在安装了插件的策划项目中，用 `code --locate-extension codetypess.vscode-gameflow` 得到插件目录，调用该目录下的 `dist/gameflow.js`。仅在项目需要安装本技能时执行 `skill-install --project <项目目录>`。

以下 PowerShell 示例共用同一个入口。Node 需要 20.19 或更新版本。渲染使用本机 Edge／Chrome，可用 `GAMEFLOW_BROWSER` 指定浏览器可执行文件。复杂图层使用插件的 PhotoCraft 解析路径，可用 `GAMEFLOW_PHOTOCRAFT` 指定程序。

```powershell
$pluginDir = code --locate-extension codetypess.vscode-gameflow
$cli = Join-Path $pluginDir 'dist/gameflow.js'
node $cli --help
node $cli canvas-inspect --doc '大厅.gameflow.json'
node $cli psd-generate --doc '大厅.gameflow.json' --page '大厅' --out '美术/大厅.psd'
```

CLI 操作磁盘上已保存的文件。用 `canvas-inspect` 查画板名、ID、导出目录、绑定与节点 ID。同名画板用 ID 消歧。每个命令的 `--help` 给出参数。成功时 stdout 的 JSON 含实际变更的绝对路径 `files`，失败时检查退出码和 stderr 的 `error`。

| 用户请求 | 命令与关键参数 |
| --- | --- |
| 新建原型／策划画布 | `canvas-create --out FILE.gameflow.json`，策划画布加 `--planning` |
| 复制画板、保存原型 PNG | `page-duplicate --doc FILE --page PAGE`、`page-png --doc FILE --page PAGE --out SNAPSHOT.png` |
| 存为画布组件、解除原型组件绑定 | `component-extract`、`component-unbind`，传 `--doc FILE --page PAGE --node ID`，递归解绑加 `--recursive` |
| 将实例属性应用到源组件 | `component-apply --doc FILE --page PAGE --node ID` 返回字段与源文件，添加 `--apply` 提交，可用 `--selection JSON` 选定属性 |
| 从 PSD 新建可编辑画板 | `psd-import --doc FILE --psd SOURCE.psd` |
| 生成并绑定 PSD | `psd-generate --doc FILE --page PAGE [--out OUTPUT.psd]`，引用组件所需的配套 PSD 随同生成 |
| 绑定或重绑已有 PSD | `psd-bind --doc FILE --page PAGE --psd SOURCE.psd` |
| 查看图层、保存切图配置 | `psd-inspect --psd SOURCE.psd` 返回 `config`；将该对象保存为 UTF-8 JSON，编辑对应图层的 `config`、图集或独立目录后执行 `psd-config --psd SOURCE.psd --settings SETTINGS.json` |
| 导出带配置的 PSD 副本 | `psd-embed --psd SOURCE.psd --out COPY.psd` |
| 导出切图 PNG、九宫格和来源清单 | `psd-slices --psd SOURCE.psd --resources DIR`，读取相邻的 `.meta.json`，也可用 `--settings` 指定配置 |
| 设置预制体导出名称与目录 | `page-export-settings --doc FILE --page PAGE --directory ui/lobby --name Lobby`，目录属于画布文件，名称属于画板 |
| 导出 Laya 预制体 | `prefab-export --doc FILE --page PAGE --prefabs PREFAB_ROOT --resources IMAGE_ROOT`。画板及引用模板须有导出名称。命令生成 `.lh`、所需模板和资源，并记录绑定 |
| 绑定或重绑已有预制体 | `prefab-bind --doc FILE --page PAGE --prefabs PREFAB_ROOT --target ui/lobby/Lobby.lh`。目标是根目录下与画板身份及根类型匹配的文件 |
| 比较、双向或单向同步 | `psd-sync --doc FILE --page PAGE`，或 `prefab-sync --doc FILE --page PAGE --prefabs PREFAB_ROOT --resources IMAGE_ROOT` |

重复 PSD 身份可用 `psd-inspect` 查 `sourceKey`，再用 `psd-config --psd SOURCE.psd --new-layer KEY` 为指定副本分配新身份。PSD 同步可用 `--pairs JSON` 指定图层 ID 到原型节点 ID 的配对。

同步默认输出差异及两侧的值。按用户指定的方向加 `--direction push`（从原型写出）或 `--direction pull`（从 PSD／预制体更新原型），执行写入加 `--apply`。双向合并按差异的 `suggested` 处理，用 `--choices FILE.json` 给未决项指定决策，如 `{"节点ID/text":"proto"}`。`proto` 表示原型侧，`psd` 表示外部文件侧（也用于预制体），`skip` 保留差异。PSD 推送可用 `--out COPY.psd` 命名同步副本，画板随之绑定副本。用户要求覆盖已绑定的 PSD 时，以该源路径作为 `--out` 并加 `--force`。首次预制体输出使用 `prefab-export`，更新已有目标使用 `prefab-sync`。

交付时根据命令的 `files` 给出文件位置。绑定和同步后读回 `canvas-inspect` 确认目标。
