# 原型块引用、缓存同步与多源 PSD 合并

Status: Draft
Date: 2026-11-30
Scope: 页内容器块引用（本地实体缓存节点 + `blockSync` 三方同步）、破坏性结构变更感知与审阅、基于块来源的多源美术 PSD 整组合并，以及对应 CLI / Agent 装配链路

## 1. Context

在当前 GameFlow 工具链中，原型、PSD 切图与 Laya 预制体已经围绕单页面建立了完整闭环，但在实际游戏研发中存在典型的「策划视角」与「工程视角」错配。以 [排行榜-线框版.gameflow.json](../../sample/排行榜-线框版.gameflow.json) 为例：

- **策划评审稿需要多态平铺**：为让评审直观看到 4 个榜种 × 本服/跨服以及每日刷新后的空态，原型画布上平铺了 9 张独立的 `UIStack` 画板（`UIRankExploreLocal` ～ `UIRankMineCross` 与 `UIRankBossEmpty`），外加 4 个复用的 `UIBox` 组件画板和 4 个外部模块入口画板。
- **程序工程稿需要单页 Tab 结构**：运行时这 9 张界面实际是 **1 个主页面**（例如 `UIRank.lh`），通过顶部的 `排行范围` 与底部的 `榜种页签` 两个 `radioGroup` 切换显隐与刷新数据；`当日空榜` 是主页面内默认隐藏的容器；只有可独立复用的条目、领奖台卡片或重型异构子面板才拆分为独立 `.lh`。
- **美术协作与切图边界**：美术不执行手工切图，而是参照策划原型中有视觉差异的画板（如 1 份正常态 + 1 份空态 + 组件）制作美术 PSD，并在工具内标注切图项、导出区域与九宫格，最终 PNG 切图与资源元数据完全由 GameFlow 自动产出。
- **资产归属铁律**：必须坚持 **「1 个工程页面 ↔ 1 份工程 PSD（`artPsd`）↔ 1 份预制体（`.lh`）」** 的单一归属原则，禁止单个页面或页面内的零散节点各自绑定多份不同 PSD，避免后期资产归属混乱。

如果让 AI 将策划平铺原型总结整理为程序使用的单页原型，同时希望保留上游策划原型与美术源 PSD 的可追溯关系，此前讨论并排除了三种不理想方案：

1. **纯热投影引用（类似现有 `prefab` 实例的只读展开）**：若程序页只保存对策划源块的虚拟投影，一旦策划删除或改型源块中的节点，程序本地节点会被静默破坏，直接影响 Laya 脚本引用与变量绑定；且虚拟投影 ID 难以与 `prefabSync`、`psdSync` 的真实节点三方基线共处。
2. **一页多 PSD 绑定**：让程序页面内每个节点分别指向不同美术 PSD，会导致同步目标分散、图集与资源归属不可控。
3. **两套完全断开的原型全靠 AI 反复重写**：首次生成可行，但后续需求变更会破坏已有 8 位稳定 ID、`prefabSync` 基线与美术图层映射，把确定性同步退化为概率性猜测。

因此，本方案引入类似 Notion 同步块的 **「块（Block）+ 块引用」**，但针对游戏工程安全要求采用 **「本地实体化缓存节点 + 来源与三方同步基线（`blockSync`）+ 显式风险感知审阅」** 模型：

- 块引用既用于策划原型内部跨状态页共享区块（如底栏、顶栏），也用于程序原型按块拼装单页 Tab 结构；
- 块引用本身就是确定性的来源映射，工具可据此将分散在多份美术源 PSD 中的对应图层组与 `.meta.json` 切图配置，整组合并生成程序页面唯一的工程 PSD；
- 所有上游结构变更（尤其是**删除、改型、换父**）绝不静默生效，必须经过可感知提示与人工审阅确认。

本方案若实施落地，将同步更新的编号基线为：[01-product-workspace.md](01-product-workspace.md)、[10-extension-architecture.md](10-extension-architecture.md)、[11-prototype-ui-layout.md](11-prototype-ui-layout.md)。

## 2. Goals

- 普通容器块导出到当前 `.lh`。组件实例也可以直接作为块根，`blockSync` 记录实例来自哪张源画板，`prefab` 指向定义其结构和外观的 `UIBox` 画板。导出沿用组件的 `_$prefab` 引用与实例覆盖。
- **本地缓存节点与运行期安全**：插入块引用时在目标页克隆生成拥有独立本地 8 位 Nano ID 的真实节点，并在块根记录 `blockSync`（来源定位、节点 ID 映射表与上次同步基线）；上游源文件修改、移动或删除绝不静默改写程序本地节点。
- **有感知的差异监测与破坏性变更护栏**：后台只读检测同文件及跨文件源块变动，对图层树和属性面板分级提示（已同步 / 常规更新 / 破坏性结构变更或冲突 / 源不可达）；对**源块删除、控件改型、换父**以及波及本地 `variableName`、控件绑定或 `prefabSync` 的变更给出强风险标注，且删除项绝不默认预选。
- 编辑器和 CLI 共用逐字段、逐子树的三方审阅。用户可以采纳来源、推回本地值或跳过。只有双方一致的同步项才推进基线。跨文件回写作为单笔事务提交，整块可显式解除关联。
- **基于块来源的多源 PSD 整组合并**：按程序页各块的 `blockSync` 定位对应源页面已绑定的美术 PSD 与 `.meta.json`，以主底板 PSD 为基础整组搬运差异块图层、内嵌智能对象及切图/区域/九宫格标注，合并生成并绑定程序页面的唯一工程 PSD，保持 1 页 ↔ 1 份 `artPsd`。
- **CLI 与 Agent 装配闭环**：在插件产物 CLI 中提供块插入、状态检查、同步、解绑及按块合并 PSD 命令，供 AI 总结策划原型后自动装配程序原型与工程 PSD。

## 3. Non-Goals

- 不替代现有的画布组件（`prefab`）、列表项模板（`list.cellPrefab`）或独立组件源 PSD 智能对象机制。
- 不允许一个程序页面在运行时或预览态同时绑定多份 `artPsd`；多源仅存在于「按块合并生成唯一工程 PSD」的构建/更新步骤中。
- 不做基于图像像素相似度、视觉位置重合或猜测重命名的自动配对；不做无确认的静默覆盖或静默删除。
- 首期不支持块引用内部再嵌套另一个 `blockSync` 块根（块内部允许正常包含 `prefab` 画布组件与 `list.cellPrefab` 列表模板，以避免多级块同步链产生歧义）。
- 多源 PSD 合并首期限定于**同画布尺寸（如 750×1334）与兼容色彩模式（8-bit RGB）下的整组原位搬运**，不做跨分辨率自适应重排，也不做 Photoshop 跨组剪贴蒙版、调整图层或复杂图层效果的近似重绘。
- 不自动生成游戏业务代码或 Tab 切换运行脚本；Tab 显隐与数据刷新仍由目标项目按变量名编写。

## 4. Current Behavior

当前仓库已具备以下基础件：

- **画布整页引用与覆盖**：[shared/canvas-instances.ts](../../shared/canvas-instances.ts) 与 [canvas-instance-editing.md](canvas-instance-editing.md) 实现了跨文件 `prefab` 整页引用、组合投影展开、局部覆盖及单笔多文档应用；[src/canvas-reference-controller.ts](../../src/canvas-reference-controller.ts) 负责依赖闭包加载、未保存源文档优先读取与文件监听。
- **三方同步引擎与审阅窗**：[shared/page-sync.ts](../../shared/page-sync.ts) 与 [shared/prefab-sync.ts](../../shared/prefab-sync.ts) 实现了基于稳定 ID 与上次共同基线的树/属性三方比较；[webview/editor/page-sync-dialog.tsx](../../webview/editor/page-sync-dialog.tsx) 与 [webview/editor/prefab-sync-dialog.tsx](../../webview/editor/prefab-sync-dialog.tsx) 提供了统一的节点树 + 双画板 + 右栏决策同步弹窗。
- **预制体导出与节点过滤**：[shared/prefab-export.ts](../../shared/prefab-export.ts) 与 [shared/prefab-node-export.ts](../../shared/prefab-node-export.ts) 已支持 `hidden` 导出为 `visible: false`、`exportEnabled: false` 跳过分支、以及自动排除 `UIList` 托管示例行。
- **单源 PSD 保真写回与组件智能对象**：[shared/psd-sync-binary.ts](../../shared/psd-sync-binary.ts) 的 `preservePsdArt` 与 [webview/runtime/sync-psd-copy.ts](../../webview/runtime/sync-psd-copy.ts) 可原样保留单份 PSD 中未修改图层的原始二进制记录与压缩通道；[webview/runtime/component-psd.ts](../../webview/runtime/component-psd.ts) 支持组件源 PSD 作为智能对象嵌入父 PSD。
- **产物 CLI**：[src/cli/main.ts](../../src/cli/main.ts) 提供画布检查、组件提取/解绑、PSD 生成/绑定/同步与预制体导出/同步命令。

当前存在的 4 个核心缺口：

1. **缺少页内容器级「块引用」**：任何跨页复用子树都必须先提取成独立 `UIBox` 画板，同时强行产生独立 `.lh` 与组件 PSD，导致策划多态页里的普通区域（顶栏、底栏、领奖台、空态容器）无法轻量化复用与拼装。
2. **跨页复制即失联**：手工或由 AI 将策划页节点复制到程序页后，节点身份与上游策划原型彻底断开，上游增删改无法被程序感知。
3. **缺少从多份美术 PSD 合并唯一工程 PSD 的通路**：`preservePsdArt` 仅接受单一 `source: Uint8Array`，无法按节点来源把不同美术源 PSD 的完整图层组和 `.meta.json` 切图配置合并为程序页唯一的 `artPsd`。
4. **缺少 AI 工程化拼装的 CLI 入口**：Agent 只能直接写整份 JSON 或调组件命令，缺乏确定性的块插入、块差异检查与多源 PSD 合并命令。

## 5. Proposed Behavior

### 5.1 概念分层：画布组件 vs 块引用

在编辑器、文档和 Agent 技能中建立清晰边界：

| 维度 | 画布组件（已有 `UIBox` 画板 + `prefab`） | 块引用（新增：页内容器子树 + `blockSync`） |
| --- | --- | --- |
| **定位** | 独立可复用资产（对应独立 `.lh` 与组件源 PSD） | 页面局部拼装区块（类似 Notion 同步块，带本地缓存） |
| **源头形态** | 独立 `UIBox` 画板 | **原位留在源页面内**的合法容器节点 |
| **目标页存储** | 仅存引用与 `instanceEdits` 差异（运行时组合投影） | **完整实体化为本地真实节点**，块根附加 `blockSync` 基线 |
| **源变动时的行为** | 视图立即跟随源更新 | **不静默改动本地节点**；提示差异并在审阅后按决定同步 |
| **导出 Laya `.lh`** | 父页写 `_$prefab: uuid` | 普通容器内联。带 `prefab` 的块根和后代按原组件实例导出 |
| **关联美术 PSD** | 独立组件源 PSD，父 PSD 中为嵌入式智能对象 | 作为多源 PSD 合并来源，按完整图层组搬入工程页唯一 PSD |
| **典型示例** | `UIRankChampion`、`UIRankMedalist`、`UIRankRow`、`UIRankListCell`、大型异构 Tab 子面板 | `榜种与范围`、`前三名展示区`、`第4名起·排行视口`、`当日空榜`、`底栏导航`、带 `prefab` 的 `本人排行·固定` |

### 5.2 源块资格与命名沟通原则

- **无需繁琐注册表**：同一文档或外部 `.gameflow.json` 中，任意满足自包含校验的容器节点（`container` / `hbox` / `vbox` / `grid` / `panel`）均可作为源块被引用。
- **自包含合法性校验**可复用 `canvasExtractionIssue` 中适用于块的边界检查。
  - 目标节点必须存在且为支持普通子节点的容器类型（`container` / `hbox` / `vbox` / `grid` / `panel`）；
  - 容器形态的 `prefab` 实例根可以直接选用，连同 `prefab` 和 `instanceEdits` 一并引用。排除 `list` 托管项及其后代、已关联的块根，以及会形成嵌套 `blockSync` 的选区。
  - 节点及其后代之间不得存在跨越块边界的控件引用（`widget.skinNodeId`、`widget.textLabelNodeId`、`widget.optionNodeIds` 必须全部闭合在块内，否则拒绝引入并标出具体冲突节点）；
  - 源块内部可以正常包含 `prefab` 画布组件引用与 `list.cellPrefab` 列表（包括其视口示例行），引入时作为块内容一并处理。
- **图层名沟通 + ID 桥梁**：界面展示、AI 总结说明及与美术/程序的沟通优先显示清晰可读的块名/图层名；内部同步配对和冲突消解严格以 `documentId + pageId + nodeId` 稳定身份为权威，绝不按名称模糊猜测覆盖。
- 程序原型按块组成。引用一个块即引入它在源画板上的整棵子树。同一目标画板只能引入同一份源内容一次。用 `documentId + pageId + nodeId` 识别源画板上实际摆放的节点，插入、粘贴或重新定位时检查新旧块所含的源节点是否重复，命中时提示并定位已有块。例如 `UIRank` 已引用「前三名展示区」，其中的「冠军」已随块引入。不同画板可各引用一次。同页独立摆放的「亚军」和「季军」可共用一个 `prefab`。

### 5.3 插入块引用（生成本地缓存节点）

1. **编辑器入口**：
   - 进入页面编辑后，底部添加菜单与图层树/画布右键菜单提供 **「插入块引用…」**（本文件）与 **「引用其他画布中的块…」**（跨文件，复用现有文件选择器与依赖登记）。
   - 选择源文档与源页面后，展示该页中满足自包含校验的容器树（非法容器置灰并显示禁用原因），确认后插入当前编辑层。
2. **本地实体化规则（单笔可撤销事务）**：
   - 深克隆源块根及其全部合法后代节点，写入当前页面 `page.nodes`；
   - 为克隆出的每个本地节点分配文档级唯一的新 8 位 Nano ID，并重写内部 `parentId` 以及 `skinNodeId`、`textLabelNodeId`、`optionNodeIds`；
   - **变量名处理**：源块中若包含 `variableName`，在目标页无冲突时保留，冲突时按现有复制规则追加数字后缀（或在 CLI 装配参数中允许显式指定是否继承源变量）；
   - **嵌套外部引用路径换算**：若源块内节点带有 `prefab` 或 `cellPrefab`（且为画布引用而非磁盘 UUID），其 `source` 自动按目标文件所在目录重新计算相对路径，确保跨文件引入后组件引用不失效；
   - 按源块在源画板内的位置及定位约束原位插入。目标有父容器时换算到该父容器坐标。后续移动进入块同步审阅。块根的默认 `hidden` 由目标页指定并用于生成工程 PSD 和 `.lh`。
   - 在本地块根节点上写入 `blockSync`，记录源块地址、初始 `localId ↔ sourceId` 映射及当前一致的共同基线快照。
3. **克隆后编辑自由度**：
   - 本地缓存节点完全按普通节点参与选择、拖动、属性编辑、变量设置、撤销/重做、保存重载、Prefab 导出与同步、PSD 导出与同步；
   - 块内新增控件或修改参与同步的字段都会产生待处理差异。程序页专用控件放在块外。块根的目标页专属字段见 §6.2。

### 5.4 有感知的差异监测与分级风险提示

编辑本地块、打开文档、刷新依赖或监听到源文档变更（含未保存编辑）时，后台只读计算每个块的状态。检查本身不产生 dirty 或撤销记录。

| 状态等级 | 触发条件 | 图层树与属性区表现 |
| --- | --- | --- |
| **已同步（`synced`）** | 双方所有参与同步的字段和节点结构一致 | 块根显示链接图标 |
| **常规更新（`outdated`）** | 任一侧有普通单边属性变更、新增节点或同级重排 | 块根标黄，显示待处理数量及变更方向 |
| **破坏性变更 / 冲突（`warning`）** | 任一侧删除、改型、换父、移出块，控件绑定目标变更或失效，或双方把同一字段改成不同值 | 块根标红，属性面板列出受影响节点与风险 |
| **源不可达（`broken`）** | 源文件缺失、读取失败、`documentId` 不符、源页面或源块根被删除、或源块失去自包含合法性 | 块根行显示断链图标；本地节点完全保留可编辑，属性面板提供「重试 / 重新定位源块 / 解除关联」 |

**程序运行风险强化标注**：在计算 `warning` 级别变更（尤其是源块删除、改型、换父）时，自动检查对应本地节点是否具备以下特征并在审阅列表显式标注风险标签：

- **已设程序变量**：节点或待删后代带有 `variableName`（提示“删除可能破坏脚本变量引用”）；
- **已关联 Laya 预制体**：当前页面存在 `prefabSync` 且该节点在已同步预制体基线中（提示“同步后需重新审阅 Laya 预制体并检查脚本/组件挂载”）；
- **存在局部控件绑定**：该节点正被同页或块内其他控件作为 `skinNodeId` / `textLabelNodeId` / `optionNodeIds` 引用。

**入口与导航**：
- 选中本地块根时，属性面板顶部复用单行引用来源栏（参考 [canvas-instance-editing.md](canvas-instance-editing.md)）：左侧为源块名链接（点击跳至源页面并选中源块，沿用 [prototype-reference-navigation.md](prototype-reference-navigation.md) 返回栈），右侧提供 **「同步块」** 与 **「更多（重新定位源块 / 解除关联）」**。
- 当页面内任意块处于 `outdated`、`warning` 或 `broken` 状态时，总览画板标题状态图标区与页内顶栏状态区显示聚合块同步图标，点击可选择具体块进入审阅。

### 5.5 块同步审阅弹窗（三方比较与逐项决定）

点击「同步块」打开审阅弹窗，直接复用 [page-sync-dialog.tsx](../../webview/editor/page-sync-dialog.tsx) 与 [prefab-sync-dialog.tsx](../../webview/editor/prefab-sync-dialog.tsx) 的共享窗体、拖拽调尺寸、节点树、双侧画板预览与逐项决定交互：

1. **三栏布局**：
   - **左栏（节点树）**：展示「上次基线 ∪ 本地缓存块 ∪ 源块」的完整合并树，标出显示名、本地 `variableName` 及差异符号（新增绿 `+`、删除红 `−`、修改黄 `~`、高危红 `!`）。
   - **中栏（双画板预览）**：左侧为「本地块」、右侧为「源块」，共用相同缩放尺度并支持双侧点击直选；顶部提供「当前 / 同步后」预览切换，勾选决定后实时刷新「同步后」效果。
   - **右栏（逐项决策与风险详情）**：展示每项变更的「上次同步值 / 本地现值 / 源块现值」，以常显互斥单选项列出本轮操作与「本轮跳过」。
2. **合并与默认预选规则**：

| 相对于 `blockSync` 基线的变化 | 默认预选与说明 |
| --- | --- |
| 源块修改普通同步属性，本地未改 | 推荐「采纳源块」。块根在画板内的位置和定位约束参与比较 |
| 本地修改同步属性，源块未改 | 标出本地变更，可选「推回源块」「还原为源值」或「本轮跳过」 |
| 双方将同一字段改成相同值 | 该项已一致，提交同步时记录共同值 |
| 双方将同一字段改成不同值 | 不预选方向。展示上次共同值和双方现值，可选「采纳源块」「推回源块」或「本轮跳过」 |
| 源块新增节点（含整棵新增子树） | 整棵新增子树计为一项，预选「补入本地」（自动分配本地 8 位 ID 并重写内部绑定与嵌套组件相对路径） |
| 仅本地块内新增节点 | 提示补回源块、删除本地新增项或跳过。程序页专用节点可移到块外 |
| **一侧删除节点** | 展示受影响的后代、变量及绑定。用户可以把删除应用到另一侧、从仍存在的一侧恢复节点，或跳过。删除默认不预选 |
| **两侧节点类型不同**（如 `text` 与 `button`） | 保留配对，不预选方向。用户选择把本地改成源类型、把源改成本地类型或跳过。预演列出子树、变量及绑定影响 |
| **源块移动父级**（仍在本块内） | 若本地未移动且无绑定冲突，列为结构待确认（标明原父级 → 新父级），建议同步并提示风险；若双方移动到不同父级，列为冲突由人决定 |
| **源块移出块外** | 对本块等价于「源块删除节点」，执行同等级强风险保护 |
| 控件绑定目标变更或失效 | 列出控件与变更前后的绑定目标，必须显式决定。CLI `--safe-only` 同样跳过该项 |
| 块内嵌套 `prefab` / `cellPrefab` 更换目标 | 先规范化相对路径再比较；目标变化时列为属性差异待确认 |

3. **预演与提交**：
   - 点击「预演应用」展示本轮应用明细：本地节点增删改列表、将被删除的 `variableName` / 关联风险二次确认项、源块反向写回清单（如有）及跳过项。
   - 确认提交后：
     - 仅修改本地时作为一次可撤销事务提交。逐项检查结果，双方一致才推进该项基线。跳过或未解决的项保留原共同值和配对，保存重开后仍提示。
     - 若包含「本地 → 源块」反向回写，复用 [canvas-instance-editing.md](canvas-instance-editing.md) §6.5 的多文档版本校验与单次 `WorkspaceEdit` 原子提交，一次撤销/重做同时恢复双侧；源文档只读或浏览器外部导入快照时禁用反向回写选项并提示原因。
   - `psdSync`、`blockSync`、`prefabSync` 各自维护两端的共同基线。例如位置上次都为 `20`，美术位置 `40` 已同步至程序原型，而预制体独立改为 `60`。预制体审阅展示 `20 / 40 / 60`，由用户选定方向。采纳 `60` 后，原型与源块的位置差异由下一次块同步提示。

### 5.6 解除关联（Unsync）与重新定位

- **解除块关联**：在块根右键菜单或属性面板「更多」中执行，单笔可撤销事务仅删除该节点的 `blockSync` 字段。所有本地缓存节点、变量名、布局及该页的 `artPsd` / `prefabSync` 绑定原样保留，零迁移成本。
- **重新定位源块**：当源文件移位、源页重组或原源块被误删重建时，允许重新选择目标源块。新源块先按原 `sourceNodeId` 匹配，未命中项再按「同父级 + 同类型 + 同名」给出候选配对并在同步审阅中显式确认，绝不自动覆盖本地节点。

### 5.7 基于块来源的多源 PSD 整组合并（保持 1 页 ↔ 1 份 `artPsd`）

美术在源 PSD 及相邻 `.meta.json` 维护图层、切图区域与九宫格。程序页的工程 PSD 和 `.meta.json` 都由 GameFlow 按块引用关系生成。排行榜的正常态和空态共用程序页上的一份底栏。

1. **入口**：
   - 工作台：当前页面存在有效 `blockSync` 块时，底部「更多」菜单提供 **「从源块合并生成 PSD…」**（若当前页面已有绑定 `artPsd`，显示为 **「按源块重新合并 PSD…」** 并先弹出差异与覆盖确认）。
   - CLI：`psd-merge-blocks` 命令（支持 `--dry-run` 预检）。
2. **合并前预检与规划**：
   - **整份画布 ID 预检**适用于每次普通 PSD 生成、按块生成和重新生成，包括仅生成某张画板的请求。画布与 CLI 共用文档级元素 ID 检查，覆盖所有画板、其拥有的节点及实例内新增节点。即使重复 ID 位于其他画板，也须在写出 PSD、配置或更新绑定前停止。画布列出重复 ID 和全部位置，提供「修复 ID」。GameFlow 分配唯一 ID，更新可确定的引用和同步映射。旧引用有多个候选时由用户指定。修复后重新检查整份画布，取消或仍有冲突时不生成。已有冲突的文档也要能进入修复入口。
   - **块来源检查**按 §5.2 核对目标画板上各块包含的源节点。发现重复时，列出重复节点以及引入它的两个块，由用户选择保留哪一个。CLI 返回冲突位置，`--force` 也须通过预检。
   - **收集来源**。读取各源页当前绑定的 PSD 和对应源 `.meta.json`。
   - **位置差异可只读预演**。即使用户在同步时跳过了块的位置差异，画布仍可对照显示程序原型的当前位置和按美术源 PSD 原位复制后的预计位置。CLI `--dry-run` 返回同一块的两组画板坐标。预演仅在内存中计算，保留该项上次同步的共同值，下次同步仍提示。
   - **选定主底板 PSD**：默认选用覆盖本地节点数最多（或按用户在合并弹窗/CLI 参数显式指定）的源页面 `artPsd` 作为主底板，继承其画布宽高、色彩模式、ICC 与文档级图像资源；
   - **规格校验**：校验所有参与合并的源 PSD 均为受支持的 8-bit RGB、同画布尺寸（与程序页面设计宽高一致），且各自无重复的 GameFlow 图层身份问题（`identityProblems` 为空）；
   - **按块根定位**。优先按 `metadata.prototype` 或源页 `psdSync` 配对定位完整图层组，组件实例可命中单个智能对象。普通美术稿沿用[页面 PSD 图层约定](page-psd-layer-conventions.md)。找不到块根的对应层或出现多义时列出位置。列表按视口整组搬运，托管示例行按既有列表元数据识别，无需逐行匹配原型节点。
   - **跨边界依赖检查**：检查从非主底板源 PSD 搬运的容器组，确认其内部不存在引用组外底层的剪贴蒙版（`clipping`）、跨越分组作用域的调整图层，或无法保真的全局图层块；存在时明确报出具体图层名，要求先在 Photoshop 中收拢到该组内后再合并；
   - **切图配置冲突预检**：将各源 `.meta.json` 中落入被搬运块的 `SliceConfig` 汇总到目标图集命名空间下，调用 [shared/psd-export.ts](../../shared/psd-export.ts) 检查非共享导出名碰撞，碰撞项在预演中列出。
3. **组装写出与绑定规则**：
   - **块间叠放顺序由程序画板决定**。生成和重新生成时，按 `UIRank` 画板的图层顺序放置每个完整块。块内沿用美术源 PSD 的图层顺序。PSD 图层树与整图合成预览都应呈现画板指定的遮挡关系。
   - **二进制原样搬运**：扩展单源 `preservePsdArt` 为多源搬运——主底板保留的块及各增量源 PSD 搬入的块，均直接复制原始图层二进制记录与压缩像素通道，不通过通用渲染器降损重建美术像素；
   - **状态可见性对齐**：每个目标块对应的顶层分组或组件智能对象，按程序页本地块根的 `hidden` 设置 PSD 图层可见性（例如 `当日空榜` 在程序页中为 `hidden: true`，写入 `UIRank.psd` 时顶层分组即置为隐藏），并仅基于可见层重建目标 PSD 整图合成预览，确保打开 `UIRank.psd` 看到的默认画面整洁无叠影；
   - **组件智能对象**沿用[组件源 PSD 规则](psd-component-sources.md)。对不同对象的内嵌文件 ID 碰撞，画布列出来源，用户点「处理」后由工具分配目标文件 ID 并更新 `placedLayer.id`。同一共享组件的内容若相对共同基线发生冲突，则由用户选版本。跳过后保留差异，下次继续提示。
   - **本地新增节点补位**：程序页在块外自己新增的普通控件（不在任何 `blockSync` 下），使用现有 `generatePrototypePsd` 按原型内置资源生成占位图层并按节点树顺序插入；
   - **目标图层身份**。为目标 PSD 分配唯一 `nativeId` 和稳定的 GameFlow `layerId`。已有原型关联改指程序页本地节点并保留 `slot`。列表行保留 `listCellIndex`，把 `listNodeId` 改指目标列表，原有裁剪、相对位置和智能对象一起复制。纯美术子层保留独立图层身份。
   - **`.meta.json` 切图配置无损迁移**：将美术在各源 PSD 上已经标好的 `enabled`、`variableName`、`shared`、`composite`、`region`、`nineGrid` 按 源 PSD 身份和 `sourceLayerId` 对应的 `targetLayerId` 迁移写入与目标 PSD 同目录相邻的 `<目标名>.meta.json`，美术无需重新标注；
   - **位置差异可留待生成后处理**。即使跳过了位置同步，画布和 CLI 仍可按美术源 PSD 的位置原位生成或重新生成工程 PSD。生成后以一次可撤销原型编辑绑定目标 `artPsd`。仅对已一致的项记录共同值，保留程序原型的当前位置和待处理差异，下次同步继续提示。
4. **从源稿重新生成**
   - 每次读取源 PSD 和源 `.meta.json` 的最新内容。即使只调整了源九宫格，重生成也要更新工程配置。已有目标 PSD 和对应图层沿用稳定身份。
   - 意外遇到目标 PSD 被外部替换时，提示路径并沿用已有另存或取消机制。日常美术修改在源稿完成。

### 5.8 排行榜端到端样板路径

以 [排行榜-线框版.gameflow.json](../../sample/排行榜-线框版.gameflow.json) 为例，完整落地流程如下：

1. **策划原型（平铺评审）**。保留 9 张 `UIStack`。需要共享的区块可以从其他状态页引用。参与同步的 `selectedIndex`、示例文案或位置若不同，在审阅时逐项处理。
2. **美术出稿与标注**：美术仅需针对有视觉差异的策划页制作 2 份页面 PSD（`探索度·本服.psd`、`世界首领伤害·空态.psd`）及 4 份组件源 PSD（`冠军展示位.psd`、`亚季军展示位.psd`、`排行条目.psd`、`滚动列表项.psd`），在切图工作区标好切图开关、导出区域与九宫格。
3. **AI 按块拼装程序原型**：AI 总结策划原型，通过 CLI `block-insert` 生成程序工程文档（含 1 张 `UIStack` 主页面 `UIRank` + 复用原有 4 个 `UIBox` 组件）：
   - `UIRank` 通过 5 个块引用引入 `探索度·本服` 的 `榜种与范围`、`前三名展示区`、`第4名起·排行视口`、`本人排行·固定`、`底栏导航`；
   - `本人排行·固定` 直接取自源画板上已摆放的 `UIRankRow` 实例。块根同时保存 `blockSync`、`prefab` 和已有的 `instanceEdits`。
   - 通过第 6 个块引用引入 `世界首领伤害·空态` 的 `当日空榜`，并将本地块根设为 `hidden: true`；
   - 程序在本地缓存节点上直接配置 `variableName`（如 `tabScope`、`tabKind`、`podiumBox`、`rankList`、`emptyBox`、`selfRow`）并导出/双向同步唯一的 `UIRank.lh`（加 4 个子组件 `.lh`）。
4. **一键按块合并唯一工程 PSD**：运行「从源块合并生成 PSD」或 `psd-merge-blocks`，以 `探索度·本服.psd` 为主底板，原位搬入 `世界首领伤害·空态.psd` 的 `当日空榜` 分组（置隐藏）与切图配置，生成 `UIRank.psd` + `UIRank.meta.json` 并绑定为 `UIRank` 的唯一 `artPsd`；切图使用生成的工程配置，Prefab 同步独立审阅双方的差异。
5. **后续迭代感知**：若策划后续在 `探索度·本服` 中删掉或改动了某控件，程序打开 `UIRank` 时对应块立即标红提示具体受影响的节点与 `variableName`，由程序审阅确认保留或同步，绝不静默影响运行。

## 6. Design

### 6.1 数据模型与持久化契约

在 `shared/model.ts` 中为 `GameFlowNode` 增加可选字段 `blockSync`，沿用 `schemaVersion: 5` 的向后兼容可选字段扩展策略（与 `artPsd`、`prefabSync`、`exportEnabled` 一致，不破坏旧文档读取；同时更新 `schemas/gameflow.schema.json` 与 `validateGameFlowDocument` 双端强校验）：

```ts
export interface BlockReference {
  /** 相对于当前 .gameflow.json 的源文件路径；空串表示同文件。 */
  source: string;
  documentId: string;
  pageId: string;
  /** 源页面内作为块根的容器节点 ID。 */
  nodeId: string;
}

export interface BlockSyncBase {
  version: 1;
  origin: BlockReference;
  /**
   * 上次同步达成一致时的节点基线快照（复用 SyncNode 结构）：
   * - node.id    = 当前页面中的本地缓存节点 ID（localNodeId）
   * - node.layer = 对应源块中的源节点 ID（sourceNodeId）
   * - 根的 parent 为 ""，根位置取画板内坐标，其余节点取块内几何。
   */
  nodes: SyncNode[];
  /**
   * 最近一次生成工程 PSD 时采用的来源及目标身份。
   * sourceMetaHash 单独跟踪源切图配置，缺少 sidecar 时记 null。
   */
  psdMerge?: {
    targetPsdId: string;
    targetPsdHash: string;
    sourcePsdId: string;
    sourcePsdHash: string;
    sourceMetaHash: string | null;
  };
}

// GameFlowNode 新增字段
export interface GameFlowNode {
  // ...现有字段
  blockSync?: BlockSyncBase;
}
```

**持久化与校验约束**：

- **宿主节点约束**。`container` / `hbox` / `vbox` / `grid` / `panel` 可携带 `blockSync`，包括已有 `prefab` 的容器。禁止挂在列表托管项或另一块根的后代上，同一目标画板须满足 §5.2 的来源唯一性。
- **字段完整性**：`origin.source` 使用现有 `isCanvasReferenceSource` 校验；`origin.documentId` / `pageId` / `nodeId` 为非空受限字符串；`nodes` 复用 `validSyncBase` 同款节点数组合法性校验（含长度上限 5000、无重复 `id`、无重复非空 `layer`、有效 `properties` 与块同步的 `undecided` 白名单，覆盖类型和结构差异），且必须包含 `id === node.id` 的块根条目。
- **复制 / 粘贴 / 删除 / ID 迁移行为**：
  - **整页复制**。保留各块的源地址和源节点身份。用同一张本地 ID 映射表更新新页的节点、父子关系、控件及实例内部引用，以及基线 `nodes[].id`、`nodes[].parent` 和属性中以本地 ID 表示的绑定。清除副本的 `psdMerge`。已同步的画板复制后仍应显示已同步。
  - **块根子树复制/粘贴**。仅在目标画板尚未引用该来源时创建关联副本，使用整页复制相同的重映射规则。命中已有来源时定位已有块并停止粘贴。
  - **删除块根**：随节点一并删除 `blockSync`，不影响源块。
  - **删除块内单个本地节点**：保留块根的 `blockSync`（及其基线中的该节点记录），下次比较时自然识别为「本地已删除、源块未改」，不误报为源块新增。
  - **旧文档 ID 迁移**。迁移本地 ID 及其引用时使用与整页复制相同的映射规则。同文件来源还应更新 `origin.pageId`、`origin.nodeId` 和基线中的源节点 ID。

### 6.2 共享块同步引擎（`shared/block-sync.ts`）

新建纯函数模块 `shared/block-sync.ts`，完全不依赖 DOM 或 VS Code API，供 Webview、Extension Host、CLI 与单元测试共用：

1. **坐标与属性归一（消除伪差异）**：
   - 块根的 `hidden` 由程序原型决定。根的 `exportEnabled`、`locked`、`variableName` 沿用目标页设置。这些字段不进入块根同步比较。
   - 根本身的画板内位置、尺寸和定位约束参与比较。子节点在块内比较几何，避免整块平移后每个子节点都报位移。根位置及布局约束的同步须换算到接收方父容器，预览和提交使用同一布局结果。
   - **完整原型属性投影**：复用并扩展 [shared/prefab-sync-properties.ts](../../shared/prefab-sync-properties.ts) 的 `prototypeNodeProperties`，补充块同步特有的原型字段：
     - 内置图片槽与资源槽（`image.builtin` / `normalSkin.builtin` / `selectedSkin.builtin` / `disabledSkin.builtin`）；
     - 节点自身样式（`style.fill` / `borderColor` / `borderWidth` / `radius` / `fontWeight`）；
     - 嵌套组件与列表模板引用（`prefab`、`cellPrefab`、`instanceEdits`），比较前先经 `resolveCanvasSource` 规范化为同一相对源键再判等，避免跨文件相对路径写法差异引发误报。
2. **三方比较与配对逻辑**：
   - 以 `blockSync.nodes` 中的 `id (localId) ↔ layer (sourceId)` 为权威配对表，将源块树投影到同一 `SyncNode[]` 命名空间，调用 [shared/page-sync.ts](../../shared/page-sync.ts) 的 `compareTrees` 逻辑（并扩展处理类型变更与跨边界移动）：
     - **节点类型变更检测**：配对成功的同一 `sourceNodeId` 若 `source.type !== local.type`，输出专门的 `kind: "edit", field: "type"` 破坏性变更项，不再继续对其旧类型专属字段生成误导性属性补丁。
     - **节点删除与风险评估**：源块中缺失但基线和本地仍存在的节点，生成 `kind: "delete"` 变更项，`suggested` 强制为 `undefined`（绝不预选删除），并附加 `risks: BlockRisk[]`：
       - `variable-affected`：该节点或后代存在 `variableName`；
       - `prefab-synced-affected`：所在页面 `page.prefabSync?.nodes` 中包含该本地节点或后代；
       - `control-ref-affected`：该节点被页面内其他未删除节点的 `widget.skinNodeId` / `textLabelNodeId` / `optionNodeIds` 引用。
   - **块同步状态聚合**：
     - 源不可解析 / 源块不满足自包含 → `broken`；
     - 任一侧删除、改型、换父、控件绑定变更或失效，或双方改出不同值 → `warning`。
     - 其余未决差异（包括仅本地新增、单边修改、同级重排）→ `outdated`。
     - 双方所有参与同步的项一致 → `synced`。
3. **应用与基线更新**：
   - **保留配对与历史**。逐字段和逐子树检查两端实际结果，只有一致项才刷新基线。跳过删除或改型时保留原配对与共同值。无共同基线的新增项保持单边新增，下次仍显示。恢复被单边删除的节点时重建其配对，确认双方都已删除后清除对应基线。
   - **确认删除本地**：按现有 `removeNode` 语义连带清理其子孙及同页失效控件引用（涉及锁定节点时拒绝整笔提交并说明）。
   - **补入源块新增子树**：为新增子树分配新本地 8 位 ID，重写内部 `parentId` 与控件引用，将嵌套 `prefab`/`cellPrefab` 相对路径重算至目标文件上下文，并把新配对写入更新后的 `blockSync.nodes`。
   - **反向应用计划（`planBlockPushToSource`）**：对选中的“本地 → 源块”变更，参照 `planCanvasApply` 计算目标源文档的精确候选编辑与来源内容指纹（`canvasFingerprint`），校验跨块绑定合法性后由宿主单次事务提交。

### 6.3 依赖加载、宿主事务与协议扩展

- **依赖闭包加载**：在 [shared/canvas-references.ts](../../shared/canvas-references.ts) 的 `loadCanvasSources` 中补充扫描 `node.blockSync?.origin.source`，使 [src/canvas-reference-controller.ts](../../src/canvas-reference-controller.ts) 自动纳入源块文件监听、未保存源文档优先读取、只读标记与 64 源文件上限保护。
- **循环与边界保护**：块引用写入的是本地静态副本而非递归渲染投影，因此天然不会触发无限渲染递归；但在「双向推送」与「按块合并 PSD」时仍限制最大跨文件深度并检查自引用（禁止源块直接指向自身或自身后代）。
- **最小协议扩展（`shared/protocol.ts`）**：
  - 仅本地采纳块同步：复用现有 `replaceDocument` 普通文档事务（与 PSD/Prefab 同步一致），无需新增写协议；
  - 含「本地 → 源块」反向回写时：新增受控消息 `applyBlockSync`（携带 `requestId`、`baseVersion`、目标文档候选内容、反向 `BlockApplyRequest` 及 `expectedSources` 指纹），宿主复核双端文档版本与来源指纹后使用单次 `WorkspaceEdit` 原子提交，失败不产生单边修改；
  - 多源 PSD 合并：在现有 `pagePsd` 协议或独立 `mergeBlockPsd` 受控请求中，由宿主按已登记 `CanvasSources` 读取源页面显式绑定的源 PSD 与 sidecar 字节（Webview 禁止传入任意磁盘路径），完成合并规划与确认写盘。

### 6.4 多源 PSD 整组合并设计

1. **多源二进制组装器（`shared/psd-block-merge.ts` + 扩展 `shared/psd-sync-binary.ts`）**：
   - 将 [preservePsdArt](../../shared/psd-sync-binary.ts) 的单源通道/记录复制逻辑泛化为多源表驱动的 `assembleMultiSourcePsd`：
     - 输入：主底板 PSD 字节与 `ParsedPsd`、目标有序图层装配计划（每项声明来自哪份源 PSD 的哪个 `nativeId` 或来自新生成占位模板、目标 `hidden`、目标 `nativeId`、重写后的 GameFlow `shmd/gflw` 元数据、以及若为智能对象时重映射后的 `LinkedFile.id` 及对应的 `placedLayer.id`）、以及合并后的全局 `lnk2 / lnkD` 文件表；
     - 输出：完整保真的目标 PSD `Uint8Array`（保留主底板 Header 与 Image Resources，剔除旧缩略图 `1033`/`1036`，写入重新合成的默认可见态整图位图）。
   - **智能对象 `lnk2` 合并**。按块来源识别对象，按内容摘要复用相同的内嵌文件。已确认的文件 ID 修复同时更新文件表和图层放置块中的文件引用 `placedLayer.id`。`placedLayer.placed` 表示置入实例身份。重生成沿用已确认的映射。
   - **跨组依赖预检**：在进入二进制组装前，使用 `readPsd` 与 `parsePsdBinary` 扫描拟从非主源搬运的分组：
     - 若组内首层存在 `clipping: true`（剪贴向组外下方图层）、或组内包含影响外部的调整图层、或源 PSD 存在 `hasOnlyEmbeddedFileBlocks === false` 的不支持全局块，明确报错并列出具体图层，阻止失真输出。
2. **`.meta.json` 切图配置迁移（`shared/psd-block-merge.ts`）**：
   - 用源 PSD 身份和源 `layerId` 定位输入图层，为每个实际搬入的目标层记录对应 `targetLayerId`。重生成沿用已有映射。
   - 迁移每个搬入图层原有的 `SliceConfig`（`enabled`、`name`、`variableName`、`shared`、`composite`、`region`、`nineGrid`）；
   - 目标 PSD 文档配置（`atlasName`、`independentDirectory`）默认沿用主底板配置或按目标文件名规范化，随后用 `shared/psd-export.ts` 校验同目录下是否存在非共享导出名碰撞，冲突在合并预演阶段显式报告。
3. **重新生成**
   - 每次读取当前源 PSD 字节与源 sidecar。记录 `sourcePsdHash` 和 `sourceMetaHash`，任一变化均刷新对应块及配置。
   - 复用目标 `documentId` 及各图层 `layerId`。用 `targetPsdHash` 识别目标文件意外变化，并按 §5.7 处理。

### 6.5 渲染、编辑器 UI 与 CLI 集成

- **Webview 状态与弹窗**：
  - `webview/editor/block-sync-dialog.tsx`：复用 `sync-tree.tsx`、双侧 `SyncPreview` 与 `use-sync-dialog-size.ts`，增加高危删除/改型/变量风险标识条、双向选择和跳过项；
  - `webview/editor/layer-row.tsx` 与 `webview/editor/inspector.tsx`：在块根行追加紧凑状态图标，在属性面板顶部追加单行块来源区与快捷同步/解绑按钮；
  - `webview/editor/canvas-export-actions.tsx`：在「更多」菜单接入「从源块合并生成 PSD…」。 普通 PSD 生成与按块生成均接入 §5.7 的画布 ID 检查和「修复 ID」入口。
- **CLI 命令扩展（`src/cli/`）**：
  - `block-insert --doc <target> --page <targetPage> --source-doc <src> --source-page <srcPage> --source-node <nodeId> [--parent <parentId>] [--hidden]`
  - `block-status --doc <target> [--page <targetPage>]`（输出每个块的 `status`、变更计数与 `risks`）
  - `block-sync --doc <target> --page <targetPage> --block <localBlockId> [--decisions <json>] [--safe-only] [--apply]`。默认预演。`--safe-only --apply` 仅采纳来源侧的无风险新增和普通属性更新。两端共用画布风险判定，输出每个跳过项的原因；控件绑定 A 改 B 即使只有源侧修改也须显式决定。
  - `block-unbind --doc <target> --page <targetPage> --block <localBlockId>`
  - `psd-merge-blocks --doc <target> --page <targetPage> --out <target.psd> [--base-block <localBlockId>] [--dry-run] [--force]` 预演和写出共用普通 PSD 生成的整份画布 ID 检查，也检查目标页是否重复引用同一来源。CLI 以非零状态报告阻断项。
- **Agent 技能更新**：在 `.agents/skills/gameflow-artifacts/SKILL.md` 补充上述 CLI 命令文档，并新增或扩展策划稿转工程稿的装配指导，明确「组件 vs 块」拆分准则与排行榜样板范式。

## 7. Implementation Plan

### Phase 1：数据模型、校验与本地块实例化（`shared/`）
- 在 `shared/model.ts` 与 `schemas/gameflow.schema.json` 增加 `blockSync` 字段定义与完整校验（含容器限制、防嵌套、ID 唯一性、复制/删除/ID 迁移规则）。 实现跨画板 ID 诊断和画布显式修复，接入现有普通 PSD 生成入口。
- 实现 `shared/block-sync.ts` 的 `canReferenceAsBlock`、`instantiateBlock` 与相对路径换算。
- **退出条件**：共享单元测试覆盖合法/非法源块校验、本地 ID 重分配、内部控件绑定重映射、嵌套 `prefab`/`cellPrefab` 跨文件相对路径换算、复制/粘贴/整页复制/迁移及 Schema 校验全部通过。

### Phase 2：三方比较、风险评估、源监听与审阅 UI（`shared/` + `src/` + `webview/`）
- 在 `shared/block-sync.ts` 完成块局部坐标投影、全属性比对、删除/改型/换父及变量/`prefabSync` 风险计算、`applyBlockSync` 与 `planBlockPushToSource`。
- 扩展 `loadCanvasSources` 与 `CanvasReferenceController` 纳入 `blockSync.origin.source` 依赖加载、未保存源优先和跨文件反向应用事务。
- 接入插入块引用菜单、图层树分级状态图标、属性面板块来源栏、解除关联/重新定位与 `block-sync-dialog.tsx` 审阅弹窗。
- **退出条件**：共享测试、宿主适配器测试与浏览器 E2E 测试通过，验证同/跨文件块插入、实时只读感知（不产生 dirty）、源删除默认不预选且标出 `variableName`/`prefabSync` 风险、双向采纳、跳过并重开后差异仍可见、反向推回单笔撤销及解除关联。

### Phase 3：CLI 块命令与排行榜原型样板验证（`src/cli/` + `sample/`）
- 实现 `block-insert`、`block-status`、`block-sync`、`block-unbind` CLI 命令。
- 使用 CLI 基于 [排行榜-线框版.gameflow.json](../../sample/排行榜-线框版.gameflow.json) 装配出一份单页 Tab 程序原型样例（1 张 `UIRank` + 4 个原有 `UIBox` 组件），验证导出单一 `UIRank.lh`（含隐藏 `当日空榜` 与独立组件 `_$prefab` / `cellPrefab`）及 Laya 预制体双向同步零差异。
- **退出条件**：CLI 集成测试与排行榜样板导出/同步回归通过。

### Phase 4：多源 PSD 二进制整组合并、`.meta.json` 迁移与绑定（`shared/` + `webview/runtime/` + `src/`）
- 扩展 `shared/psd-sync-binary.ts` 并实现 `shared/psd-block-merge.ts`：多源图层记录/通道搬运、`lyid` 重排、`shmd/gflw` 目标节点重绑定、`lnk2` 智能对象表合并去重、跨组依赖预检及 `.meta.json` 切图/区域/九宫格迁移与重名检测。
- 接入宿主合并读写、工作台「从源块合并生成 PSD…」入口、整份画布 ID 预检与 CLI `psd-merge-blocks` 命令。
- **退出条件**：共享测试、真实 PSD 二进制往返解析测试、CLI 与浏览器端到端合并测试通过，验证合并后 PSD 切图配置完整迁移、默认隐藏组不污染合成图、切至「美术 PSD / 预制体」模式可正常出图与同步，且跨组剪贴蒙版与重名导出能准确拦截。

### Phase 5：技能同步、全量回归与编号基线更新
- 更新 `.agents/skills/gameflow-artifacts/SKILL.md` 及原型装配指南。
- 同步更新受影响的编号基线 [01-product-workspace.md](01-product-workspace.md)、[10-extension-architecture.md](10-extension-architecture.md)、[11-prototype-ui-layout.md](11-prototype-ui-layout.md) 及 [docs/spec/README.md](README.md)。
- **退出条件**：`npm test`、`npm run check`、`npm run build`、宿主/浏览器/CLI 专项回归与 `git diff --check` 全部通过。

## 8. Testing Plan

- **共享模型与同步矩阵测试（`test/`）**：
  - 源块资格覆盖普通容器及带 `prefab` 的组件实例根。叶子、列表托管项、跨块控件绑定及嵌套 `blockSync` 给出具体原因。
  - 同页第二次引入、粘贴或重新定位到已有来源时定位已有块。「前三名展示区」与其「冠军」无论先引入哪个，第二次插入都应提示「冠军」已被包含。独立摆放且共用 `prefab` 的「亚军」与「季军」可分别引入。不同画板可各引用一次。复制含三级父子关系与控件绑定的已同步画板后，两页均为 `synced`，修改源块时两页分别提示更新。覆盖跨文件 `prefab`、`cellPrefab` 换算及删除、撤销和 ID 迁移。
  - 逐项验证单双边修改、同值收敛、不同值冲突、增删、改型、换父、整块移动及同级重排。块内仅本地新增在重开后仍提示，块外专用控件独立保留。验证 `20 / 40 / 60` 位置冲突、块根显隐由目标页决定、跳过仍有差异，以及已采纳项独立收敛。
  - 反向应用计划：单文件合并与跨文件单笔事务、版本/指纹失配拒绝、只读源禁用、本地跨块绑定拒绝推回。
  - 绑定由 A 单边改成 B 时，编辑器与 CLI 均要求审阅。混合一项普通属性更新执行 `--safe-only --apply`，验证仅普通项生效，绑定项返回跳过原因，下次仍出现。
- **多源 PSD 合并测试（`test/`）**：
  - 在程序原型中将块移到 `x = 120`，美术源 PSD 中该块仍在 `x = 20`。跳过位置同步后预演，核对界面和 CLI 均可辨认当前值 `120` 与预计出图值 `20`。关闭预演后检查 PSD、sidecar、绑定与同步基线均无写入，再次同步仍显示位置差异。
  - 沿用上述位置差异执行正式生成及重新生成，读回工程 PSD，验证块在 `x = 20`、程序原型在 `x = 120`。保存重开后同步仍提示这项差异，双方位置调为一致后提示消失。
  - 从两份 PSD 各取一个可见块，使两块局部重叠。保持主底板与输入文件读取顺序固定，只在 `UIRank` 交换两个块的前后顺序后重新生成。读回两次产物，核对目标分组顺序及重叠处像素随画板顺序反转，并核对各分组内的图层次序与源稿一致。
  - 以两份真实分层 PSD（主底板 + 增量空态源，含文字层、位图层、组件智能对象及相邻 `.meta.json` 的九宫格与自定义导出区域）测试合并产出；
  - 用 `parsePsdBinary` 与 `ag-psd` 读回生成文件，核对未改通道字节、隐藏块、目标 `nativeId` 唯一性、节点及槽位关联。排行榜视口内保留示例行智能对象、行序号及裁剪，`listNodeId` 指向目标列表。
  - 校验 `.meta.json` 的 `enabled`/`region`/`nineGrid`/`variableName`/`shared` 迁移正确且 PNG 导出产物与源一致；
  - 仅改源 sidecar 的九宫格后重新生成，验证目标配置更新且图层 ID 稳定。构造两份文件 ID 相同、内容不同的组件，处理后分别读取其内嵌文件，核实各自像素与来源一致。
  - 校验重合并复用 `documentId` 与 `layerId`、目标 PSD 被外部修改时触发防覆盖拦截、跨组剪贴蒙版与非共享同名导出被准确阻断。
  - 在非目标画板制造重复原型 ID。UI 与 CLI 的普通生成、按块生成和重新生成均应报告两处位置，PSD、sidecar 及画板绑定均不写入。取消修复仍阻断，显式修复及处理歧义引用后复检通过才生成。另测本地 ID 都唯一但目标页重复引用同一源块的情况。
- **宿主与浏览器回归**：
  - VS Code Adapter / 原生宿主：源文档未保存修改即时触发块状态变化；源文件删除显示 `broken` 但本地节点仍可导出预制体；多文档反向推回单次 undo/redo 同时恢复两边；
  - 浏览器 E2E：插入块、修改源块触发黄/红角标、打开同步审阅弹窗核对左右预览与风险标签、验证源删除项初始未勾选、全部差异解决后角标归绿、解除关联后仅移除 `blockSync`。
- **端到端样板验证**：
  - 使用 [排行榜-线框版.gameflow.json](../../sample/排行榜-线框版.gameflow.json) 跑通“策划 9 页 → 块装配单页 `UIRank` → 合并 2 份源 PSD 为 `UIRank.psd` + `UIRank.meta.json` → 导出唯一 `UIRank.lh` + 4 个组件 `.lh` → 双向同步零差异”。

## 9. Acceptance Criteria

1. 在画布和 CLI 中，可将同文件或跨文件页面内任意满足自包含校验的容器节点作为块插入目标页；插入后在目标页生成独立本地 8 位 ID 的真实节点并记录 `blockSync`，源块内已有控件绑定与嵌套 `prefab`/`cellPrefab` 保持有效。
2. 源块文件发生未保存编辑或磁盘变更时，目标页在**不修改文档、不触发 dirty** 的前提下更新该块的只读状态；常规更新标黄，涉及**删除、改型、换父或冲突**标红，并在波及本地 `variableName`、`prefabSync` 或控件绑定时显式列出风险。
3. 源与本地按共同基线逐项审阅，收敛项才更新该项基线。跳过位置、改型、删改、绑定或块内新增后，保存重开仍显示差异。`--safe-only` 与画布的风险分级一致。双侧预览与提交一致，单次撤销完整恢复。
4. 普通块内联，带 `prefab` 的块根与后代保留组件实例身份。解除整块关联仅清除 `blockSync`。目标页默认隐藏的块在工程 PSD 和预制体中均默认隐藏。
5. 对包含多源 `blockSync` 块的程序页执行「从源块合并生成 PSD」或 `psd-merge-blocks`，产出并绑定唯一一份工程 PSD 与相邻 `.meta.json`。主底板与增量块图层二进制保真，隐藏块顶层分组默认隐藏，智能对象 `lnk2` 完整可用，美术原有切图、区域、九宫格标注完整迁移。产物可直接用于美术 PSD 和预制体模式。两端原本一致时再次 PSD 同步为零差异；有跳过的位置差异时也可成功生成，下次同步仍列出该项。
6. 任一画板有原型 ID 冲突时，编辑器与 CLI 的所有 PSD 生成入口都报告位置并阻止写出。显式修复并通过全画布复检才可继续。目标页重复引用同一源块时须选定保留的实例。缺少块根对应层、跨组剪贴蒙版、不支持的全局块及非共享同名切图按预检结果阻断。
7. 排行榜样板通过端到端验证：原 9 张平铺 `UIStack` 收敛为 1 份可同步的 `UIRank.lh` 与 1 份 `UIRank.psd`，且在策划源块修改或删除节点时程序侧准确感知风险。 「本人排行 · 固定」直接作为组件实例块根，底栏只引用一次，源九宫格单独更新可传递到工程配置。
8. 全套共享测试、类型检查、生产构建及新增宿主/浏览器/CLI 回归全部通过。

## 10. Risks and Rollback

| 风险 | 缓解措施 |
| --- | --- |
| **整块移动产生大量子节点误报** | 在画板坐标系记录块根位置，在块内比较子节点。单独审阅根位置和约束。 |
| **上游源块大改导致节点映射大面积断裂** | 本地始终持有完整真实缓存节点，源失联不影响运行与导出；提供「重新定位源块」与「解除关联」，并强制人工确认破坏性变更。 |
| **多源 PSD 合并遇到高级 Photoshop 特性失真** | 首期严守同画布尺寸、整组原位搬运与 `hasOnlyEmbeddedFileBlocks` / 跨组剪贴蒙版校验；超出保真边界的图层明确提示在 Photoshop 中收拢后再合并，绝不宣称无损强行导出。 |
| **仅更新源切图配置后工程页沿用旧九宫格** | 每次重生成读取源 sidecar，并分别比对源 PSD 与配置指纹。 |
| **大画布跨文件监听引起性能抖动** | 复用 `CanvasReferenceController` 的 50ms 防抖与 `epoch` 取消机制；后台状态计算仅遍历含 `blockSync` 的块根，不重复全量解析未引用页面。 |

**回退策略**：`blockSync` 是附加在容器节点上的纯可选元数据，目标页的节点本身均为标准本地真实节点，合并产出的工程 PSD 与 `.meta.json` 及导出的 `.lh` 也完全遵循现有标准格式。若需回退或停用本特性，移除块同步入口与 `blockSync` 元数据即可，已生成的程序原型、工程 PSD 与 Laya 预制体均 100% 保持完整可用，无需任何数据降级迁移。
