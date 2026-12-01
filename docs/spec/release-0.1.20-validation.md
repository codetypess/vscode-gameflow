# 0.1.20 发布验证

Status: Done
Date: 2026-11-30
Scope: 发布检查中的两个既有测试修正与新版本验证。

## Root Cause

当前源码的共享测试有 443 项通过、一项失败。排行榜导出用例假设 UIRankListCell 中引用 UIRankRow 的实例已经带有空文字覆盖，但现行示例该实例的 overrides 为 []。导出器正确保留无覆盖引用，因此不会生成 _$child，测试在查找预置空覆盖时发生 TypeError。应由测试显式设置其要验证的空文字边界条件，继续验证实际 Laya 覆盖记录和重导出保留 runtimeOnly 的语义。

分发检查的实际 VSIX 已包含 manifest.icon 指定、且 .vscodeignore 显式允许的 assets/extension-icon.png；测试允许清单未包含这一个图标，导致正确产物被拒绝。

分发测试还误把内部 dependencies:false 选项传给 VSCE 公共 listFiles API；该 API 会基于 packageManager 覆盖它，导致不必要的依赖扫描和临时目录测试长时间不结束。源码确认其 None 分支才对应正式打包的 --no-dependencies，测试改用公开的 PackageManager.None。

## Changes and Boundaries

用户要求测试不能依赖外部文件。两个实例覆盖用例改用同一个纯内存最小场景：条目模板、含空文字覆盖的列表项模板、带本人文字/可见性覆盖的主页面；测试不再读取排行榜示例。给包检查加入精确图标路径，并要求该文件确实入包；两处 listFiles 调用使用与生产打包相同的无依赖枚举。产品代码、示例文件和导出规则不变。保留现有源码中用户未提交的 prototype-block-sync 草案。

## Verification and Acceptance

- [x] 原排行榜导出用例通过，仍验证本人文字/可见性、空文字、覆盖更新/撤销和运行时字段保留。
- [x] 分发检查只允许预期图标，其余产物排除规则继续执行。
- [x] 完整共享和分发回归通过，产物 CLI 检查通过，生产构建和 VSIX 身份验证通过。
- [x] 发布 0.1.20，并验签线上 metadata 和回读下载摘要。

结果：444 项共享测试、34 项分发测试和 1 项完整 CLI 产物流程通过，类型检查和正式生产打包通过。两个实例覆盖用例只构造内存场景，未读取排行榜示例。已核对 VSIX 中扩展宿主、CLI、Webview 入口、图标和随包技能与构建输出一致，且不含 PhotoCraft 二进制或 ZIP 残留。

codetypess.vscode-gameflow@0.1.20 已发布，stable metadata revision 42。安装包大小 1885680 bytes，SHA-256 a5c3d292ee67db9837e9ee2620d4e3decd7ed3fd377a8d7a2f87c224c0b78357；公开下载与本地摘要和大小相同。完整构建、回归与在线验证记录位于 dist/release-0.1.20/。

## Risks and Rollback

测试修正不进入运行包。发布保持标准不可变版本和单插件元信息流程，出现校验失败则不更新 stable；历史包保留。
