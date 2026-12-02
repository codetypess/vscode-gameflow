# 编辑画板时的 PSD 加载遮罩

Status: Done
Date: 2026-12-03
Scope: 原型工作区进入画板编辑后的资源展示

## 1. Context

用户进入绑定 PSD 的画板编辑时，在 PSD 尚未加载完成前会看到基础图片占位符，要求使用 loading 遮住。

## 2. Goals

- 进入编辑立即覆盖尚未准备好的画板，显示居中的加载指示。
- 等待当前绑定 PSD 读取、图层切图生成及画板图片加载完成，再露出控件树。
- 返回总览、换页或加载失败时，及时移除对应遮罩。

## 3. Non-Goals

不改变 PSD 读取协议、缓存、文档持久化、总览位图生成及逐槽位图片回退规则。

## 4. Current Behavior / Root Cause

`CanvasBoard` 进入编辑后直接输出 children，跳过总览的位图加载状态；`pagePreviewBlocked` 只阻止未准备好的预制体模式。原型资源模式在 `usePagePsds` 尚未返回资产时就绘制基础控件。资产 ready 后，`useRuntimeResources` 仍需异步生成图层图片，`NodeView` 在此期间标记 `data-resource-status="loading"` 并显示原型回退。编辑路径没有消费这两类等待状态。

代码证据：`webview/editor/canvas-board.tsx` 的 editing 分支，`webview/runtime/page-psd.ts` 的绑定键和 loading/deferred/ready/error 状态，以及 `webview/runtime/node-image.ts` 的 pending 回退。图片身份修复、PSD 绑定匹配和真正缺失的图片均不能解释“加载中露出占位”的时间窗口。

## 5. Proposed Behavior

编辑画板有当前 PSD 读取请求或尚未准备好的图像时，以不透明 loading 覆盖实际画板区域。控件树保持挂载以继续生成资源；遮罩拦截画板上的点击、双击及右键操作。顶栏和画板外工具继续可用。错误是终态，不能使 loading 永久保留，后续沿用既有回退或资源错误提示。

## 6. Design

- 复用 `previewPageInputs` 收集当前页及本地列表模板的 PSD 绑定，按当前 binding key 消费已有状态。缺少状态、loading、deferred 都属于等待，ready/error 终止该绑定的等待。
- 画板组件负责消费最终 DOM 的资源状态、旧导入预览加载标记和 img 的 complete 状态；通过布局阶段检查、MutationObserver 和 load/error 事件更新遮罩。仅编辑路径启用观察，退出时清理。
- loading 使用主题背景和进度色，支持减少动态效果偏好；不使用固定延时或复制一份 PSD 加载状态。

## 7. Implementation Plan

1. 用受控宿主响应复现：PSD 请求未返回时进入编辑，当前实现没有遮罩。
2. 绑定状态连接到编辑画板，加入最终图片准备状态的遮罩。
3. 运行浏览器回归和构建，补充基线与验证结果。

## 8. Testing Plan

浏览器专项通过真实 PSD Worker 解码与控件树验证：延迟宿主 load、延迟图层图片 onload、延迟 stat/deferred 读取、加载失败后退出 loading、返回和换页清理、已缓存 PSD 再进入、未绑定页正常显示。检查遮罩覆盖范围、命中拦截、最终 PSD 像素及文档不被修改。运行生产构建及现有 PSD 导入/资源状态相关回归。

验证结果（2026-12-03）：新增 `test/page-edit-loading-browser.cjs` 在修复前因未出现加载遮罩失败，修复后无 stat / 有 stat 两条路径均通过，涵盖读取与图片解码失败终止 loading、缓存重进、外部失效、换页及零文档编辑。检查最终 PSD 像素为预期 RGBA，已目视检查 `dist/verification/page-edit-loading/` 的加载和就绪截图。`npm run build`、现有 `page-art-state-browser.cjs`、`psd-prototype-import-browser.cjs`（合成及真实 PSD、完整层级资源匹配）、`page-snapshot-browser.cjs` 均通过，`git diff --check` 通过。

## 9. Acceptance Criteria

- 未完成 PSD 读取和图层图片生成时编辑区始终由 loading 覆盖。
- 最终图片就绪后遮罩自动消失，显示实际 PSD 像素。
- 读取失败及图片失败不会造成永久 loading；已准备好的页不会因其他页请求而被遮住。
- 返回总览和换页后没有残留的遮罩或观察器影响，原型文档不产生额外编辑。
- 专项回归及生产构建通过。

## 10. Risks and Rollback

观察范围限于当前编辑画板的资源标记、src 与子树，避免监听布局样式。失败继续遵循既有回退。回滚画板遮罩及等待状态连接即可，不涉及持久化迁移。
