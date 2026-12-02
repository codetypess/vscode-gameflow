# Prototype UI and Layout Baseline

Date: 2026-11-18
Status: Implemented prototype subset

## Components

UIList 的“渲染项”名称区域单击聚焦，右侧拾取图标打开选择器。模板名与拾取图标之间的打开按钮进入引用画板，跨文件由 VS Code 打开对应编辑器并定位画板。画布层级导航右侧的“返回之前的原型”逐次恢复来源画板、选中节点和视角。[引用原型导航](prototype-reference-navigation.md)

页面属性在“页面名称”与“基础属性”之间提供独立的“导出名称”一行，与其他输入对齐，保存为可选 v2 `page.exportName`。Enter/失焦提交时去除首尾空白，保留大小写，Escape 恢复，留空移除字段；旧文档不自动填充。修改显示名称、根类型或几何不联动导出名，整页复制保留；支持普通保存、重载及撤销/重做。生成或同步写出预制体前，当前原型及其引用的画布、列表项模板均须填写导出名称。缺少时停止导出，并逐一提示原型的页面名称。详见 [页面导出名称](page-export-name.md) 和 [预制体导出校验](required-prefab-export-name.md)。

底部添加菜单和层级树右键提供 16 种原型节点：自由容器、横排、竖排、网格、面板容器、文字、图片、按钮、输入框、列表、复选框、单选框、单选组、进度条、滑块、下拉框。旧矩形节点继续兼容读写和渲染。菜单显示中文名与括号内的 LayaUI 类名，底部菜单不显示快捷键列。`shared/ui-components.ts` 定义类型、中文名、目标 LayaUI 类及能否包含子节点。新 UIButton 默认只有按钮根，UILabel 可通过添加子节点按需创建、删除；无 text 时不显示节点名，UIButton 自身不渲染 text，文案仅由独立 UILabel 表达；自带示例直接更新，不进行旧文档自动转换。容器能力与是否自身绘制分别描述，不根据 UIBox 继承关系推断。

画布根类型包括堆叠界面 (UIStack)、顶层界面 (UITop)、场景界面 (UIScene)，三种界面新建默认尺寸均为 750×1334；组件画板 (UIBox) 初始为 320×240。添加菜单上方“添加到画布”包含四种根类；下方控件区另保留自由容器，仅在页面内启用并添加子容器。UIBox 画板可用于 ItemRender 设计，双击编辑内部节点。UIView 是基础类，不作为可选根类型；默认新建 UIStack。页面属性的“页面类型”位于身份与 ID 下方、“页面名称”上方，可改根类型；面板不再显示“页面形式”，已有 screen/modal 数据保持读写兼容，改类型不改写该标记。改类型保留 ID、内容和几何，复制保留类型并生成新 ID。层级树根和属性身份显示实际根类。当前页面可导出目标自定义 UI 类的 `.lh`；运行时层级管理及 ItemRender 业务绑定仍由目标项目负责。详见 [页面属性字段精简](page-inspector-fields.md)。

页面属性的“根节点布局”支持配置六项相对父容器的约束及像素/百分比单位，保存为 `page.layout`，仅接收 ConstraintLayout 字段。新启用项默认 0，取消写 null，单位切换保留输入数字。UIStack、UITop、UIScene 用原型设计外框作为预览父容器，解算页面相对位置和双边拉伸尺寸。子控件基于解算后的页面尺寸排布，导出的 Prefab 保存页面原始尺寸和根约束。详见 [原型设计外框](prototype-design-frame.md)。

“根节点布局”下方的“绑定关系”分组使用两个只读输入框，依次显示当前页面的 PSD 路径（相对于画布文件目录）和预制体路径（相对于预制体导出根目录）。路径可选中复制，未绑定项显示“—”。在 VS Code 中，点击框内右端的方框向右上箭头图标可在系统文件资源管理器中选中绑定文件。详见[页面属性中的绑定关系](page-inspector-bindings.md)。

控件状态通过属性面板编辑，包括勾选/禁用、数值范围、方向、输入占位/密码/字数、下拉选项和文字换行/溢出/垂直对齐。画布预览不执行游戏业务事件；Prefab 同步/导出从画布底部工具栏触发。新 UIList 使用当前文件或其他 GameFlow 的 UIBox 画板作为 CellPrefab。原型按模板自然尺寸、滚动方向、换行数和间距，在内容视口内生成可编辑的画板引用子节点。调整视口时按同级顺序保留已有行及其覆盖，并在末尾增删。Laya 导出和双向同步跳过这些示例行。详见[列表视口中的示例实例](list-cell-instances.md)。UIList 的 `cellPrefab` 引用独立 `.lh` 的 UUID；普通画布引用同样生成独立 `.lh`，页面实例使用 Laya `_$prefab` UUID，不把编辑器临时展开的源子树写入页面。同步两侧分别读取原型和引擎模板。旧静态列表可继续编辑，绑定模板时可撤销地替换旧子项。

UIImage 可选 `sliceResource` 绑定实际切图；普通图片缺省 fill，显式 contain/cover 保留。切图九宫格按实际产物尺寸重建，支持重复，小于两侧之和时优先保留前侧边界且不扩大目标。资源自然尺寸进入 measured 布局及反向编辑，移动保留尺寸来源，缩放按现有尺寸模式固化宽高。锚点、约束、重挂接、复制及组件提取使用同一几何输入。画布资源模式直接复用这些布局与绘制；独立运行预览及其临时控件状态、尺寸会话已移除。详见 [画布预览与 Prefab 动作归位](canvas-prefab-action.md)。

文字区统一提供 B/I/U/S（加粗、斜体、下划线、删除线）四个独立样式开关，按钮间隔 1px 紧凑排列，不提供字重下拉框；B 读取 fontWeight>=600，开启/关闭写入 700/400，其他样式使用可选布尔 style.italic/underline/strikethrough，缺省 false。“对齐”行分为水平左/中/右与垂直上/中/下两组，共六个图标，分别沿用 style.textAlign 与 widget.valign；每组独立高亮并提供提示。UILabel 默认左/上，其他文字节点沿用已有默认值，移除组件设置中的重复垂直对齐下拉框。组合样式及两轴对齐同步画布、保存与撤销；锁定/继承锁定禁用。详见 [文字样式与对齐](text-formatting-controls.md)。

新 Slider、CheckBox、Radio 创建真实图片部件与独立说明文字，`widget.skinNodeId` 显式引用直接子节点；可从属性面板绑定或清空。Slider 根管理滑块位置，按变换后的滑块跨度计算行程，横向向右、纵向向下增长；坐标、相对约束和直接拖动停用，尺寸和变换可编辑，派生位置不保存。CheckBox/Radio 的选中状态只控制皮肤显隐，原 hidden 值保留，解除绑定恢复其含义；受控皮肤的图层显示按钮禁用。隐藏标记继续参与测量，禁用不自动降低透明度。无图片的模板部件以独立节点自身填充展示，支持普通图片替换。

RadioGroup 为可含子节点的容器，`widget.optionNodeIds` 保存同页 Radio 的有序引用及空槽，`selectedIndex=-1` 表示空选。面板提供成员添加、移除和选择，不提供上下移按钮；成员行按删除按钮、序号、节点引用排列，成员序号、“当前选项”下拉框及对应无障碍名称/提示统一从 0 开始，与 selectedIndex 一致。删除按钮默认隐藏，整行悬停或键盘焦点进入时显示，保留槽位避免跳动，锁定时禁用。“添加选项”按钮位于右侧节点引用列，与上方成员引用框左右对齐并同宽。同一成员不可重复或归属两个组。显示树移动不改变分组，数据层改成员顺序保持选中对象，移除成员保留其当前选择。整组复制重映射内部成员，外部引用清空，独立 Radio 副本保留显示的选择状态。

节点皮肤和 RadioGroup 成员使用统一引用框：单击聚焦，Delete / Backspace 清空引用（成员保留空槽）；方框指针图标、双击或 Enter / Space 打开树形选择弹窗。弹窗指明发起节点与属性，标记正在设置、当前绑定及待选节点，类型统一在标记右侧靠右显示；支持搜索、折叠和完整路径。无效候选保留层级但不可提交。确认或双击写入一次，取消/Escape 不修改；弹窗内键盘操作与画布隔离，焦点循环并在关闭后返回触发控件。详见 [节点引用选择](node-reference-picker.md)。

引用实例的属性覆盖保留行/字段标记和右键还原、应用操作；属性行及字段不展示覆盖详情的长悬浮提示，源值与本地值差异通过“覆盖属性”双栏浮层查看。

删除或移出皮肤、删除成员、改变节点类型时，同一事务清除失效关系；删除成员保留空槽并在必要时清空选择。涉及锁定关联节点的关系改写不提交。旧无 skinNodeId 的控件保留低保真显示，可通过“建立默认部件”显式转换，保留根 ID、原布局、状态和已有子节点。实际实现与验收见 [原型复合控件](prototype-control-parts.md)。

底部添加菜单将页面根和控件分别以紧凑单列展示，正常宽 225px，保留中文名称、类名和图标；窄视口按可用宽度收缩，菜单按实际可用高度限位并在必要时内部滚动。最左侧“直选模式”使用带点击射线的鼠标指针（Lucide `MousePointerClick`）；按钮控件使用圆角矩形内带三点的 `RectangleEllipsis`；自由容器使用四块错落排列的线框布局图标 `LayoutDashboard`，包括添加到画布的 UIBox 入口。控件图标在底部快捷入口、添加菜单、图层树、层级导航及图层菜单保持一致。

底部工具条的选中按钮（包括直选模式、虚线框及属性面板开关）使用主题主按钮亮色背景及对应前景色，悬停仍保留选中色，使开启状态与普通按钮清楚区分。控件快捷入口是立即执行的添加命令，不显示持续选中状态。

## Geometry

属性面板默认一个独立属性一行，最小值/最大值、描边宽度/圆角分别独占一行。普通输入、布尔属性、文字按钮、数值组合、滑块、padding 和容器对齐共用标签列和 7px 列间距。标签列至少 60px，随界面字号扩展到可单行显示五个汉字。布尔属性为左标签、右复选框。坐标/尺寸/变换等轴分量、padding 四边、布局约束图、样式/对齐/语法等具有组合语义的控件保留成组呈现，窄面板按组换行。详见 [属性面板行与列统一](inspector-property-rows.md)。

布尔属性 label 仅占文字列、间距与复选框所需宽度，右侧空白点击不切换属性；文字、复选框点击与键盘空格继续使用原生激活语义，锁定保护保持有效。该规则同样适用于控件部件的选中状态和文字换行，语法组保留紧凑排列。详见 [复选框点击范围](inspector-checkbox-hit-area.md)。

UILabel 的文字区支持可选 `widget.leading/letterSpacing`（有限正负数，默认 0）、wordWrap、五种 overflow（visible/hidden/scroll/shrink/ellipsis）及 HTML/UBB/模板开关。缺省 wordWrap=true、overflow=visible。新建及 PSD 同步的文字默认可以超出文本框绘制，显式溢出设置和祖先的裁剪边界生效。语法按项目 UILabel 源码顺序处理：模板变量替换，再 UBB 转 HTML，再解析文本段；UBB 单独开启即解释 HTML。模板变量为 JSON 标量映射，null/缺省关闭；`{name=default}`、缺失值及反斜杠转义与目标一致。行距、字距、富文本换行和溢出共用目标纯排版算法；shrink/ellipsis 同时考虑宽高，scroll 通过 widget.scrollX/Y 静态偏移。普通文字可多行编辑，Enter 换行、失焦或 Ctrl/Cmd+Enter 一次提交、Escape 恢复。新增字段支持保存、历史与引用实例覆盖/还原。HTML 只生成受控绘制元素，链接不跳转，内联图片在资产路径解析接入前使用尺寸占位。详见 [UILabel 文字属性与语法](label-text-properties.md)。

所有支持子节点的控件，其属性面板“容器布局”分区默认展开，并允许手动收起；复合控件与普通容器采用相同默认状态。

- `shared/ui-layout.ts` 按父局部坐标解析显式尺寸、内容测量和双边拉伸，再组合 `shared/ui-transform.ts` 的仿射矩阵。local 是布局矩形，absolute 是页面空间包围盒，corners 为变换后的四角；父矩阵包含祖先变换与静态滚动。所有视图及编辑操作使用同一算法，计算结果不写盘。
- 六项约束使用 null/缺省关闭，0 有效；单位 absolute 或 percent，10 代表 10%。位置优先 center、leading、trailing、原位置；双边独立决定拉伸尺寸。约束位置四舍五入，尺寸和流布局位置保留小数；无约束旧坐标保留。
- 父内容区扣除四边 padding。HBox 禁止子节点水平约束，VBox 禁止垂直约束；交叉轴的显式约束优先于对齐。justify 均分空间并忽略 gap。Grid 按最大子项宽高确定格子、支持横/纵优先与 wrapCount。隐藏节点仍参与布局，负间隔合法但测量结果不得为负。
- HBox/VBox 子节点的可选 `layout.crossAxisMode` 缺省或 `aligned` 时，无约束交叉轴遵循父容器对齐；`explicit` 时使用当前局部 frame 坐标。取消最后一个交叉轴约束写入 `explicit` 并保留坐标，重新启用约束清除该覆盖。主轴始终自动排布。换父级、根粘贴或切换父容器布局类型时清除覆盖，以沿用新父级的排布规则。
- 可选 `layout.positionOffsetX/Y` 为父空间位置补偿，默认 0，在基础布局或诊断回退后相加，不参与尺寸测量和流式占位。用于保持锚点编辑前后的视觉位置及约束逆算的精度，属性面板不单独显示。后续几何编辑与约束切换扣除补偿再逆算，并保留取整残差；换父级、根粘贴或切换父排布时由固化的局部坐标吸收并清除旧补偿。
- 内容尺寸按子项计算，按轴检查父子测量依赖。非法约束、负拉伸和过大 padding 显示节点诊断，失败轴用原始 frame 回退，文档仍可编辑。
- 可选节点 transform 包含 anchorX/Y（0～1，缺省 0）、scaleX/Y（缺省 1）、skewX/Y 及 rotation（度，缺省 0）。沿用 Laya 的 X 轴 rotation+skewY、Y 轴 rotation-skewX；pivot=anchor×解算尺寸，x/y 为父空间锚点位置，子局部原点仍在左上角。允许有限负缩放及零缩放。约束按有符号缩放长度计算，并补偿 pivot；拉伸尺寸除以 scale，零用 .01 替代。HBox/VBox 使用有符号缩放占位，Grid 使用绝对占位并补镜像与锚点，旋转与倾斜不影响排布占位。
- 文字尺寸采用确定性的低保真估算。UIImage 在「组件设置」中可开启「使用源尺寸」，按图片素材的自然尺寸计算宽高。双边约束优先生效，资源尺寸不可用时使用保存的宽高。主动关闭或手动调整宽高后将当前大小保存为显式尺寸。详见 [UIImage 使用源尺寸](image-use-source-size.md)。
- 容器裁剪使用祖先变换后凸多边形的交集；panel 默认裁剪，list 工厂默认开启裁剪。scrollX/Y 表达静态预览偏移。DOM 使用解算矩阵和逆变换到局部的裁剪多边形，隐藏像素不响应画布选中。不可逆变换隐藏像素与尺寸手柄，可从树选择并修改属性恢复。
- 不跨调用缓存可变页面对象；单次画布渲染复用其解析结果，以兼容现有操作的原地坐标更新。

## Editing

底部工具条提供默认关闭的“虚线框”开关。开启时为各层可见节点显示虚线辅助边界，包括文字、图片和列表。辅助框沿用节点变换与裁剪，不接收指针。按钮通过高亮和 aria-pressed 表示状态。切页、切换模式及刷新后恢复本机选择，选择 V、抓手 H 与空格临时平移继续可用。[虚线框](container-outline-toggle.md)

页面内维护独立于文档的容器编辑路径。默认关闭“直选模式”，画布单击把最深命中映射为当前层的直属子节点；当前容器自身背景、其他分支与画布空白取消选择。双击支持子节点的控件进入其子层（含空容器），文字/输入叶子双击仍聚焦文字属性。双击空白退一级并选中刚退出的容器；页根双击空白保持页内编辑。左上路径导航可进入任意祖先的子层，清空选择；图层树选择直接进入节点父层并选中节点，根选择返回页面层。相机不随层级跳转；退出/重进页面重置路径。结构编辑与撤销后跟随仍有效的选中节点父级，否则退至原路径最近的有效容器。详见 [画布编辑层级](canvas-editing-scope.md)。

底部工具条在虚线框之前提供“直选模式”开关，图标高亮和 aria-pressed 表示状态。开启时单击/双击使用实际命中的可见节点，可跨分支选择后代；容器背景可选自身，隐藏节点不可选，锁定保护保留。选择继续驱动父层路径、树定位、属性和选框；Ctrl/Cmd 可跨分支增减，Shift 只在目标父容器的可见直属节点中取范围。直选期间停用范围遮罩和前景提升，保持页面正常绘制和明暗；关闭恢复当前层规则。切换本身不改变选择、层级、工具、相机或内容历史；切页、切换模式及刷新后恢复本机选择。总览仍选择整页，新增/粘贴仍遵循当前层。详见 [画布直选模式](canvas-direct-selection.md)。

树与画布共享会话选择集合、主节点及范围锚点。单击替换，Ctrl/Cmd 点击增减，Shift 选择锚点到目标的连续区间，Ctrl/Cmd+Shift 追加区间；重复 Shift 保留锚点。树范围只包含当前展开且搜索可见的行，画布范围按当前层直属节点绘制顺序；锚点不可见时选择目标。多选时以最近公共父容器作为编辑层，每个可见节点显示选框，属性面板显示数量和名称，不提供单节点属性字段或缩放手柄。点击已选节点可拖动整组，轻点收为单选；修饰点击不启动拖动。空白/Escape 清空选择，层级导航重置选择；结构编辑清理失效 ID，不恢复历史选择集合。详见 [节点多选](node-multiselection.md)。

多选的方向键、画布拖动、树排序/改父级、Delete/Backspace、复制/粘贴与生成副本以一次内容事务执行；选中父子时后代不重复处理，复制森林共用 ID 映射保留内部引用。涉及锁定根、移动时不可逆父空间或受 Slider 管理的部件位置时拒绝整组操作；流式容器保持重排语义。右键已选行保留集合，复制/副本/删除针对整组，多选时禁用重命名与类型转换；多选快捷键粘贴使用当前编辑层。

进入容器层时，40% 黑色半透明遮罩压暗点阵背景、页面与其他节点分支，当前容器和后代在遮罩上方保持原有绘制（含祖先透明度、变换与裁剪）。每层始终使用同一遮罩强度，不按深度叠加；切层更新目标子树，页根移除。遮罩不接收指针，不遮挡导航、树、属性及工具条。顶部预留 48px 给路径导航，跟随面板在该区域下方限位。

属性面板只呈现属性，不放图层顺序、上移/下移和复制/删除操作。选中控件或总览中的页面后 Ctrl+D（macOS Cmd+D）生成副本，Delete/Backspace 删除；页内空选时这些快捷键不操作整页。页面内 Ctrl/Cmd+C/V 复制/粘贴子树，空选粘贴进入当前层，选中时仍按容器子级/叶子同级确定位置。底部添加菜单、常用控件图标和字母快捷键以单次命令向当前编辑层中心添加节点，连续添加按同级数量错位，创建后选中新节点；不再进入等待下一次画布点击的放置工具。锁定父层拒绝添加。画布右键新增仍使用右键页面坐标，经容器逆矩阵及滚动换算后放入当前层。图层树 F2 行内重命名。焦点位于输入字段时不触发节点快捷键。右键一级菜单集中编辑操作；新增与转换类型各用二级菜单承载 15 种控件，不再提供冗余的矩形选项。旧 rectangle 类型继续读写和渲染，新建列表的静态子项使用 panel。详见 [一段式节点添加](single-step-node-insertion.md)。

原型画板也提供编辑器右键菜单。总览命中画板时可进入编辑、重命名、生成副本、删除和新建画板。总览空白提供新建画板、从 PSD 导入原型及适应画布。页内节点复用图层菜单及锁定/继承保护，遵循逐层或直选命中，右键已选成员保留多选。页内空白清空节点选择但保留当前层，粘贴/新增使用该层；菜单新增按右键页面坐标换算父变换和滚动，并保留同级插入顺序。菜单提供适应画布、返回上一级/总览，支持 Escape、外部点击及画布上的 Shift+F10/菜单键。关闭恢复画布焦点；重命名对话框支持 Enter/Escape、非空去空格提交及焦点循环。右键不放置、拖动或缩放，面板及工具条不会误触画布菜单。详见 [画板右键菜单](canvas-context-menu.md)。

位置、尺寸、锚点、缩放、倾斜、旋转，以及网格间距和滚动复用 NumericPropertyRow：左侧名称、右侧 1～2 个带轴前缀的数值框，支持独立禁用与范围、精度、Enter 提交、Escape 恢复和完整无障碍名称，适配 280px 属性面板。数值框聚焦全选，便于直接替换。属性面板不提供父容器下拉框，调整父子层级使用树拖动。

页面和控件的位置/尺寸组统一命名“基础属性”。控件在旋转下方通过 SliderPropertyRow 编辑不透明度：本地 shadcn/ui Radix 滑块配数字框，范围 0～1、步长 .01、最多两位小数且不补零。滑块拖动/点击/键盘实时同步数字及画布；数字沿用 Enter/失焦提交、Escape 恢复、越界钳制。锁定及继承锁定同时禁用两种输入。沿用 style.opacity、父子叠乘和现有样式事务/保存/撤销，不在外观组重复显示，也不增加页面根不透明度。

填充、描边、文字颜色和页面背景的原生取色器在一次操作内只产生一次文档编辑：连续 input 更新字段及画布的临时颜色预览，原生 change 结束取色并提交最终值，失焦/卸载兜底且不重复提交。开始前后颜色相同则不写历史；再次打开独立计次。一次 undo 恢复开始前颜色（包括 transparent），一次 redo 恢复最终色。预览覆盖绑定具体页面、节点和单个属性，不写入文档、保存数据或宿主队列；外部颜色更新及锁定清理过时草稿。颜色文本框仍在 Enter/失焦时独立提交。详见 [取色历史边界](color-picker-history.md)。

带设计外框的页面在总览的「原型属性」中设置外框画布位置和尺寸来源。总览和页内均可设置页面局部位置和原始尺寸，约束控制的轴显示只读解算值。独立 UIBox 画板在总览编辑画布坐标，页内以只读 0/0 显示根位置。子控件使用父局部坐标。

工作台默认前景图按游戏界面的设计外框铺在页面内容上方，保留透明度并跟随外框位置和缩放。画布控件沿用原有命中。总览预览和 PNG 快照按页面与前景图外框的并集合成，预览缓存纳入前景图来源、文件字节数、修改时间和相对几何。[默认前景图](workbench-prototype-foreground.md)

属性顶部身份信息合并成一行，左侧为中文类型及括号类名（如 `横排容器(UIHBox)`），右侧为稳定 ID，去掉独立的“控件”字样；页面同样显示 `页面(UIStack)` 等类型与 ID。窄面板优先保留完整 ID，左侧超长时省略并提供完整提示。

控件显示名称的字段名为“名称”，其下“变量”编辑独立的可选 v2 `variableName`。变量使用便于 JS/TS 代码生成的 ASCII 标识符：以字母、`_` 或 `$` 开头，后续允许数字；禁用 ECMAScript/严格模式保留字、字面量及 `eval`/`arguments`。同页变量名区分大小写且不可重复，不同页面可相同。输入去除首尾空白，留空删除该字段；非法/重名草稿显示内联提示并阻止提交。Enter/失焦提交有效值，Escape 恢复已保存值；锁定节点禁用。名称、变量和 ID 相互独立，普通编辑、类型转换及身份迁移保留变量。复制/粘贴子树在目标页面给冲突变量追加 `2`、`3` 等后缀；复制整页保留变量名。旧节点不自动生成变量；页面属性不增加此字段。

图层树搜索只影响当前页树视图：名称、已保存的变量名、稳定 ID、中文/内部组件类型及 Laya 类名按去除首尾空白后的子串匹配，忽略大小写，隐藏/锁定节点也参与。变量缺省时仍按其他字段匹配，变量搜索不改变变量本身区分大小写的命名/唯一性规则。匹配节点及其祖先保留原顺序和缩进；搜索折叠状态与普通树分开维护，清空恢复原折叠状态。搜索不改变文档、历史或当前选择，搜索期间禁用树拖动，保留其他节点操作。输入框中的 Escape 仅清空搜索，不触发画布取消选择。

原型层级树进入页面时只显示直属节点，容器默认收起；普通视图仅记录显式展开 ID，新建/复制/粘贴的容器也默认收起。手动箭头可开合；画布定位内部节点只展开祖先路径，搜索独立展开匹配路径，清除恢复普通状态。主动新增子节点、粘贴或拖入时展开目标容器以显示结果。离开再进入/刷新恢复默认，不写文档或历史；属性面板分区的默认展开规则独立。详见 [层级树默认收起](layer-tree-default-collapse.md)。

图层树在节点名称旁以紧凑等宽字体标签显示已保存的变量名；无变量时不占位。名称/变量过长时在行内省略，完整名称可在属性面板查看，变量标签悬停可查看完整变量名。节点名称不显示拼接来源路径及操作说明的悬浮提示。变量编辑、清空和撤销/重做后标签随文档状态同步更新，点击变量标签同样选中节点。

原型图层树行的基础左留白为 8px，每级缩进 10px，普通树和搜索结果沿用同一缩进规则。行尾隐藏与锁定按钮紧邻排列，按钮之间不额外留白。

原型图层树展开组的原行随滚动按层级吸顶，离开子树时由子树底部推走。最多吸顶三层，且吸顶区不超过滚动视口高度的一半。普通树和搜索树采用同一交互，画布定位和键盘焦点考虑吸顶行占用的空间。详见 [图层树粘性滚动](layer-tree-sticky-scroll.md)。

画布直接选中控件时，图层树展开该节点的全部祖先，并以最小纵向滚动让对应行完整可见；重复点击同一控件也会重新定位，已可见则不滚动。若当前搜索排除了目标，先清除搜索；目标仍在结果中则保留搜索并展开路径。定位只响应画布选中请求，不因普通重渲染、手动滚动或折叠持续追踪；不抢焦点、不改变画布视角或文档历史。缩放手柄和抓手平移不触发定位。画布有效 pointerdown 在提交原输入编辑后接管键盘焦点，聚焦不滚动，不增加 Tab 顺序入口；方向键微调时树行仅保留选中背景。键盘通过 Tab 访问树按钮仍显示原焦点提示。详见 [画布键盘焦点修复](canvas-keyboard-focus.md)。

直接从树用鼠标选择也阻止名称按钮的默认取焦，并聚焦无外框的树面板，选择后可直接方向键移动、Delete/Backspace 删除。修饰选择仅在 pointerdown 处理一次，click 不再次切换集合；鼠标打开菜单关闭后回到树面板，键盘菜单保留原按钮焦点。输入字段继续使用自己的键盘编辑行为。

节点复制捕获独立子树快照，剪贴板仅限当前编辑会话，可跨页粘贴。粘贴目标与新增一致；根节点使用复制时解算的局部 frame 加 16px 偏移，清除六项旧父约束并固化尺寸，子节点保持局部数据，全部身份重新分配。空剪贴板和锁定目标禁用粘贴。重命名提交去除首尾空白的非空名称，Enter/失焦提交、Escape 取消。类型转换保留 ID、名称、层级、样式、内容及子节点，复用容器切换的约束规范化；仅在缺省时补上目标文字/widget 默认值。有子节点不能转为叶子类型，存在锁定直属子节点时也不能转换。单个普通 UIBox 可“存到画布”；引用节点提供“编辑源组件”，可展开并添加本地子节点；继承节点的结构和类型受保护。

控件属性面板的六项约束用 checkbox 和方位示意图表达。勾选/取消时从当前解算几何换算同轴全部有效偏移，保持位置与尺寸；取消的字段写 null，最后一个约束取消后保留当前局部坐标，解除双边拉伸后固化当前尺寸为显式尺寸。父容器内容区与 Padding、像素/百分比单位都参与换算；自动排布管理的轴和锁定节点禁用。只为启用项显示数值偏移输入：上/垂直居中/下位于图示右侧，左/水平居中/右位于图示下方，输入框中心对齐对应引导线并使用固定方向槽位；保留完整无障碍名称和悬停说明。正常 280px 面板完整显示，过窄时图示局部横向滚动。“尺寸来源”通过 ReadOnlyPropertyRow 显示并排 W/H 两个只读框，保留宽度来源/高度来源无障碍名称；行标签 48px、控件高 25px，约束单位使用同样的列宽/高度并与输入左边缘对齐，行距 8px。该紧凑样式不影响其他下拉框。“内边距”使用 U/R、D/L 两行紧凑数字框，裁剪开关标为“裁剪内容”。流式容器对齐使用水平/垂直图标组；两端分布仅出现在 HBox 水平轴和 VBox 垂直轴。

位置、尺寸、六项约束偏移、Padding、间距与静态滚动数值使用整数显示，直接输入提交时四舍五入；节点/页面拖动、缩放和方向键编辑的变化坐标/尺寸取整。图示、单位和逆向偏移换算保留必要内部精度，以保持百分比定位与布局几何；旧文档不批量重写，未修改的输入失焦不将内部精度覆盖为显示整数。布局解算仍允许自动排布及旧文档产生的小数几何。

锚点、缩放、倾斜与旋转最多显示两位小数，不补尾零（0、1、0.5、1.25）；步长 .01，直接提交最多保留两位。矩阵及自动换算保留内部精度，未编辑的输入失焦不覆盖原精度。编辑锚点通过 `setNodeAnchor` 将 pivot 的变化经节点线性矩阵换算为父空间坐标补偿，使节点、后代及兄弟的视觉位置/尺寸不变；自由轴写 frame，布局/测量管理的轴写 positionOffset。解算 X/Y 与空心圆更新，锚点与坐标在同一事务保存和撤销。底层文档直接设置锚点仍遵循 Laya 语义。空心圆无填充，保持屏幕像素大小，不随缩放/倾斜变形。选框沿变换后四边，用 outline 避免边框推偏手柄中心；锚点与重合的矩形手柄中心一致。拖动经父矩阵逆变换，尺寸手柄经节点逆矩阵换算局部尺寸并保持对边，直接操作仍遵循整数几何规则，可能有取整偏差；锚点补偿保留精度，不走整数取整。不提供鼠标旋转手柄。

自由节点拖动写 x/y；有约束时写对应偏移，拉伸缩放更新边距。主轴拖动重排兄弟，主轴方向键逐项排序；交叉轴有约束时更新约束，显式交叉轴更新局部 frame。切换布局清除新排布禁止的约束，并固化原拉伸尺寸。锁定节点不可直接编辑。

换父级先解析视觉矩阵与局部尺寸，移除旧约束，固化尺寸；自由父级通过相对仿射矩阵分解保持视觉形状（含滚动），必要时写 skewX，流式父级遵循新顺序。不可逆目标父级拒绝移动且不改变兄弟顺序。子树复制深拷贝 layout/widget/transform，生成新 ID 并重写内部 parentId。所有变化继续经过宿主文档事务及 undo/redo。

## Persistence and Sample

新文件使用 schemaVersion 5；v1/v2/v3/v4 读取和无编辑往返保留原字段/版本/ID，首次有效编辑在同一事务升级到 v5，可撤销。可选 page.rootType 接收 UIStack/UITop/UIScene/UIBox，缺省按 UIStack 显示但不在解析时补写字段。v1 不接收 rootType、新增节点类型及 layout/widget/variableName/transform；v2 校验新增字段和取值。transform 缺省值不在读取时补写，未知字段、非有限数值和越界 anchor 在 codec/协议边界拒绝。变量语法、保留字及版本限制在 JSON Schema 与共享校验中保持一致；共享校验额外拒绝同页变量重名，包含两个字段位置。变量与变换通过现有宿主事务保存及撤销；画布组件源目录使用独立消息，不进入文档事务。

页面根 layout 同样仅限 v2：六项约束接受有限数字或 null，单位 absolute/percent；拒绝其他字段及错误对象/类型。JSON Schema 与共享验证约束一致，旧页面读取不补写布局默认值。

页面根与所有控件在整份文档内共享唯一 ID 空间，包括独立 UIBox 画板。v1/v2 均在共享运行时校验中拒绝跨页面、根与控件、同页控件重号，错误包含 ID 和两个位置；解析/序列化/协议校验不自动分配或修复歧义身份，名字相同不构成冲突。新身份采用 8 位小写字母/数字 Nano ID，首位允许数字。未带 `elementIdScheme: "nanoid-8"` 的旧文档首次进入编辑会话时，独立迁移事务统一重分配页面/控件 ID、更新引用并记录标记；v1 在同一事务升级，可撤销。迁移完成后普通编辑及保存保持 ID，详见 [nanoid-element-ids.md](nanoid-element-ids.md)。

`sample/ui-components.gameflow.json` 包含自适应背包和游戏设置；浏览器 `?sample=ui-components` 使用独立 localStorage key，避免覆盖原有预览文档。PSD 切图绑定与装载见运行预览规格，当前页面可生成并绑定原型 PSD、选择美术 PSD 并导出 Prefab。页面独立保存 PSD 相对路径及身份，切换美术模式无需打开该 PSD 工作区。

## Reusable Canvas Components

`page.componentRootId` identifies an extracted UIBox definition root. Save-to-canvas accepts only one unlocked ordinary UIBox with positive resolved dimensions; contained nodes may have any supported type. It clones and remaps the subtree into a transparent board to the right, normalizes definition-root placement and leaves one linked instance retaining the original ID, affine placement and constraints. Cross-boundary skin/radio references block extraction. The operation is one undoable edit and preserves the camera. New/pasted content defaults inside the definition root; its root type cannot be converted, and moving children cannot create root siblings. Root duplication creates content inside the existing root; whole-board duplication remaps componentRootId. Deleting a definition/root leaves references visibly invalid.

The board root and `componentRootId` remain separate internal identities but form one external semantic root. The component source layer tree aliases its root row to the component root and lists the component root's children directly, matching composed instances. Prefab export keeps the board ID, export name and UIBox type, promotes exportable component-root properties onto that record, and emits the component root's children directly; root placement and variable markers do not move onto the Prefab root. Prefab sync projects a flattened record back onto both internal identities. A legacy two-root Prefab is offered as one explicit component-root-structure migration. Save-to-canvas never creates a wrapper for an otherwise invalid root: only UIBox is accepted, and rejection names the actual target class.

Instances retain `prefab: { source, documentId, pageId }`, type container, independent explicit/constrained dimensions, placement transform, identity, visibility/lock and optional opacity. In v5, `instanceEdits.overrides` stores target + field-level set/unset; `additions` stores full owned nodes with scoped parent/before anchors and optional scoped control references. Source roots alias the instance root. Unmodified properties follow the source, while explicit false/0/null/empty values and unset remain local until reverted. Temporary display IDs never become serialized targets. Any legal canvas root can be referenced; applying synthetic-root properties requires an actual writable component root, otherwise the UI reports why the mapping is unavailable.

Layers, canvas, breadcrumbs and Inspector share the composed tree. Inherited nodes use theme-aware reference colors, reference boundaries have a package icon, locally overridden nodes have a dot, and current-layer additions overlay a small “+” on their type icon. Ordinary additions retain ordinary color. Source-owned additions in an outer instance are inherited, without a current-layer plus. Color and accessible names convey separate source/override/addition states; authored artwork colors are unchanged.

Property rows and actual changed fields show local markers with local/source values and source location. Right-click and Shift+F10 provide property/group/node revert/apply, with explicit coupled geometry/range fields. Bulk apply lists targets, paths and proposed values. Revert deletes only the selected current-layer overrides and exposes the latest source; additions and native instance placement remain. Apply writes the direct source definition, including its nested instance layer or real additions, and cleans only promoted overrides. Bindings to current-instance-only additions cannot be promoted. Read-only/missing/stale sources retain all local data. Default browser menus are suppressed throughout layer/Inspector panels while their editor menus remain available.

The Inspector reference header is one compact row: linked source name, Edit and Override Properties. A thin theme-colored divider below the reference section separates it from ordinary name/variable properties. Source paths and ownership details use tooltips; source errors retain a compact indicator. Override Properties opens a two-column panel by default: modified nodes with node/all checkboxes on the left, the active node's property checkboxes and source-to-local values on the right. Choices persist across node navigation, initially select all, and expose coupled geometry/range fields together. Revert Selected and Apply Selected act on the exact checked target/field list in one transaction, preserving unchecked overrides and all additions. Zero selection disables both actions; no overrides shows an empty state. The panel already reviews the source and differences, so applying from it does not repeat the same review in another dialog. Field context menus retain their existing review behavior. The panel stays inside the viewport and preserves both columns in narrow windows.

Inherited deletion/cut/type/reparent/order changes are rejected for every normal edit transaction; mixed protected selections reject atomically. Owned instances and local additions can be deleted. Local additions support ordinary content editing, same-owner movement/order, copying and eligible UIBox extraction. Ordinary subtrees moved into an instance become owned additions. Cross-instance moves remain rejected. Sibling before anchors retain source order; invalid anchors diagnose and temporarily append, missing parents retain recoverable subtrees in a repair group with reattach/copy/delete actions and cycle prevention.

Variables use one scope per reference boundary: the root belongs to its parent scope, descendants/additions to their containing instance. Skin/radio bindings resolve through scoped targets and retain direct-child/type/membership rules. Whole-instance copies preserve linkage and rekey owned additions; inherited ordinary copies are snapshots, retaining nested reference boundaries. Source rename/reparent retains stable addresses; missing/replaced identities never match by name.

`sample/canvas-reference-demo.gameflow.json` remains a v4 compatibility fixture. `sample/canvas-instance-demo.gameflow.json` demonstrates cross-file A/B inheritance, A's local text and a local close button; `sample/canvas-instance-local-demo.gameflow.json` includes the source board for same-file apply. Browser queries `?sample=canvas-instances` and `?sample=canvas-instances-local` use separate storage. See [canvas-instance-editing.md](canvas-instance-editing.md) for validation and native-host history coverage.

## 图片资源模式与交付

- UIBox 只处理结构、布局、裁剪、显隐和变换，不再绘制 fill、border、radius。自由容器的“外观 / 添加背景图片”每次添加一个普通 UIImage 子节点；流式容器的底图作为普通外部图片单独安排，不引入专用背景角色。旧样式字段可读写，但不用于外观绘制。
- 图片槽位沿用普通属性的标签列，使用 27px 高的紧凑资源框，内含小缩略图、资源名、右端选择图标和框内清空入口；窄面板内保持选择图标可见，长名称省略。未设置图片时统一显示“无 (Image)”，不绘制左侧占位图标，保留右端选择图标。该选择器只在原型模式出现。页面已绑定 PSD 时，每个图片槽位的选择器下方增加「PSD 图片」只读输入框，显示匹配切图的文件名，悬停显示完整相对路径；按钮三态分别显示，未绑定页面不增加此行。预制体模式使用只读字段显示 PSD 切图的实际导出名，完整相对路径作为悬停提示。
- UIImage 的「组件设置」提供「颜色」取色和十六进制输入，默认白色。画布逐通道着色并保留原透明度，预制体按 Laya `color` 属性导出和同步。详见 [UIImage 颜色](image-color.md)。
- UIImage 使用 `image: ImageSlot | null`；UIButton 使用独立 `normalSkin`、`selectedSkin`、`disabledSkin`。ImageSlot 记录内置 ID 或自定义 PNG 快照，以及可选 PSD art 引用；两种原型来源互斥，显式 null 表示留空。新按钮只填 normal，状态优先级 disabled > selected > normal，未配置可选态回退 normal，已配置但坏掉的图片报错。
- 画布提供原型 / 预制体两个资源模式。底部工具栏按直选、虚线框、资源模式组、添加菜单、常用控件、分隔线、更多菜单排列。「更多」提供从 PSD 导入原型、PSD 切图、生成和绑定、「PSD 同步」「预制体同步」和「单向同步」子菜单。四个方向依次显示为原型 → 预制体、预制体 → 原型、原型 → PSD、PSD → 原型；不提供从 PSD 跳过原型直接到预制体的单向操作。详见 [画布同步菜单](canvas-sync-menu.md)。导入可在总览直接使用。切图、生成、绑定及同步按当前编辑或选中的页面操作，未选择时置灰，处理中禁用。资源模式组位于添加入口左侧；底部不提供属性面板显隐按钮。每次打开或重新加载编辑器默认选中原型资源。原型模式逐控件优先使用该页面绑定且唯一匹配的 PSD 图层；缺失、歧义、加载中或失败时沿用原型内置、自定义及导入图片，按钮按原型状态回退，整页不被 PSD 状态遮挡。预制体模式下，页面尚未绑定时，在画板内显示“生成 PSD”“绑定 PSD”入口，页内编辑不显示原型内容但保留节点命中几何并支持选择；加载中或失败时显示页面级状态和恢复入口。普通画板使用完整状态卡，短画板改用单行紧凑状态栏，更窄时用带提示和可访问名称的图标按钮，操作入口不得因完整卡片等比缩放而不可辨认；预制体模式只装载磁盘资源。资源显示模式仅在当前编辑器会话生效。右上角不提供独立运行预览或 Prefab 动作。
- 实际切换原型 / 预制体时清空节点单选、多选及拖拽预览，关闭节点上下文菜单；保持当前页面、页内编辑位置、相机和层级位置。点击当前激活模式只刷新资源并保留选择，操作不写入文档。详见 [资源模式切换选择](resource-mode-selection.md)。
- 内置 PNG 原图、PSD 切图和预制体导出文件都使用 `_builtin_` 文件名前缀。画布按素材 ID 引用内置图片，旧版导出路径可通过资源清单解析。
- 合并原型预览以父级路径和图层名匹配控件，按 PSD 图层身份取图。未启用导出的像素层也可预览。切图导出按最终相对 PNG 路径复用资源。详见 [页面 PSD 图层约定](page-psd-layer-conventions.md)。
- 内置默认图片 `image/default` 是一张 64×64 的普通 PNG，所有布局尺寸共用 `builtin/image/_builtin_default.png`。左上角的 40×36 像素为固定区域，32×28 的原版山景图标距顶部和左侧各 6 像素，其余纯色区域随控件延展。画布、PSD、Prefab 和预制体模式共用普通九宫格绘制器；布局尺寸变化不生成尺寸专用 PNG。美术资源沿用自身的填充和九宫格配置。详见 [默认图片九宫格资源](default-image-nine-grid.md)。
- 内置库包含 69 张真实 PNG：按钮、填充/描边色块与圆形、默认图片、28 个图标、单选/复选部件、滑块和两种进度部件。选择面板保留按钮 / 色块 / 圆形 / 图标 / 单选/复选五类，沿用现有弹窗主题，默认 960×680px，可从四边和四角拖动调整大小并在本机恢复上次尺寸。常规最小 360×300px，小视口优先适配并保留四周 16px 边距；自动适配不覆盖尺寸偏好。分类切换及搜索不改变弹窗尺寸，仅资源网格滚动。详见[资源窗口尺寸](builtin-image-picker-size.md)。纯色色块与描边色块默认上下左右 6px 九宫格。内置按钮采用无高光的纯色填充与描边，保留圆角和九宫格。
- 图片资源选择器在五个内置分类之后提供“自定义”。工作台设置可选择或清空一个本机来源目录，不要求创建项目；递归浏览其 PNG/JPG/WebP/GIF，按相对名称搜索，提供刷新与未设置、空目录、读取失败状态。所选图片随原型保存，替换目录不改变已有图片；图片及按钮三态共用选择、清空与撤销，保留美术关联。自定义图片按普通静态图生成 PSD，Prefab 优先使用绑定美术，无绑定时导出自定义快照。详见 [自定义图库](custom-image-library.md)。
- Radio/Checkbox 保留底框与选中标记图片，`skinNodeId` 控制标记；UILabel 独立。Slider 轨道和滑块是图片。ProgressBar 的 `widget.mode` 为 horizontal/circular，`skinNodeId` 为不带相对约束的直接 UIImage 子节点，横向按比例改变宽度，圆形保持整图并按顺时针扇区绘制；模式、数值及引用均持久化。
- ComboBox 可通过 `widget.textLabelNodeId` 引用直接 UILabel 子节点显示选项；背景与箭头普通图片手动添加。UITextInput 独立创建，不自动包装。图片槽位、进度模式和文本引用均支持实例覆盖、复制重映射、保存及撤销。
- 生成原型 PSD 时按钮是组，状态图片分别叫 @normal / @selected / @disabled，UILabel 是独立文字层。图层元数据保留原型文档/页面/节点/槽位身份；页面按同名控件组及直接子层标记匹配槽位，同名 UIImage 切图或同名组下的 @image 对应图片。旧 PSD 可沿用内嵌身份。详见[页面 PSD 图层约定](page-psd-layer-conventions.md)。生成成功即绑定该页面；绑定与槽位关联进入同一撤销事务。桌面端使用 PhotoCraft 渲染所选复杂图层或组。组内可见图层一起导出，文字可直接放入目标组。绑定页的合并原型预览使用该页文件的切图草稿、导出区域和九宫格，在控件实际尺寸绘制。整页美术对照显示 PSD 保存的合成图。详见[复杂切图与原型预览](psd-photocraft-slices.md)。
- Prefab 导出按槽位优先采用绑定美术，无绑定时采用内置。预制体 UUID 写入相邻的 `.lh.meta`。Prefab 图片和 PSD 切图均在 `.png.meta` 写入 UUID 与九宫格，同时更新来源清单。已有导入信息按字段合并，沿用有效 UUID 并保留其他引擎设置。预制体审阅支持单独应用导入信息的变化，生成的皮肤引用使用磁盘 UUID。详见[预制体与图片导入信息](laya-export-metadata.md)。
- 「预制体同步」按当前切图配置对照已有 UIImage 的贴图与 UIButton 的三态图片，包括复合控件的图片子节点。每个槽位可单独更新或跳过，更新后使用切图的磁盘 UUID。[重新切图后的预制体图片引用](prefab-image-slot-sync.md)
- Laya 管理预制体的 `_$var`。GameFlow 生成节点和实例覆盖时省略该字段，比较时忽略它，更新已有节点时保留目标文件中的值及存在状态。[预制体同步](page-prefab-sync.md)
- 控件属性的「导出节点」在「变量」下方独立成行，默认勾选。关闭后，左侧图层树将该节点及其后代置灰，预制体导出、依赖收集与预制体同步预览省略该分支。已存在的目标分支在确认应用时移除，原型中可继续编辑该分支。[控件导出开关](prefab-node-export-toggle.md)
- 失效引用触发“有资源缺失，是否继续导出？”，列出节点/槽位/路径，允许取消或仍然导出。继续保留坏引用并跳过坏图片，空槽位与未配置可选态不误报。预制体模式使用原型结构装载磁盘图，并不检查实际 `.lh` 层级。

底部「更多」菜单首项为「从 PSD 导入原型…」。选取本地 PSD 后创建并打开新画板，按文件尺寸、图层顺序和层级生成可编辑的容器、文本和图片。图片只保存内置素材 ID，无法验证内置来源时使用默认占位图。文字使用可编辑文本。VS Code 与 CLI 将 PSD 复制到画布目录，遇到同名时自动编号，并将新画板绑定到该副本。详见 [从 PSD 导入原型](psd-prototype-import.md)。

PSD 点文本按有效排版框定位并保留显式换行，自动换行关闭。PSD 段落文本使用有效段落框自动换行。

美术模式在对应控件显示切图、导出区域及九宫格。旧版导入页可读取已保存的绘制信息，也可从匹配的绑定源或同目录同名 PSD 恢复。详见 [旧版 PSD 导入页的组件绘制](psd-import-preview-fidelity.md)。

「PSD 切图」排在导入入口之后。未选中页面或当前页面未绑定 PSD 时，该项置灰。总览选中或正在编辑的页面已绑定 PSD 时，点击后在当前工作台显示该文件的图层与切图配置。再次进入同一文件时保留当前图层和编辑状态。

切图图层树与原型列表同序，每组从上到下列出底层至前景。每行右端的眼睛控制当前画布上的可见性，左侧复选框控制导出。关闭分组会隐藏子树，再次打开时恢复各子层原有的显示状态。画布选层和轮廓遵循有效可见性。[PSD 图层可见性](psd-layer-visibility.md)

总览画板与页内空白处的右键菜单均提供 PSD 切图、生成、绑定、PSD 同步及预制体同步，分别作用于右键命中的画板和当前编辑的画板。两处沿用底部「更多」的启用条件。底部「更多」中的「PSD 同步」和「预制体同步」行末的图钉可分别开启和取消。开启的动作以图标显示在「更多」左侧，顺序与菜单一致。本机记住固定选择，快捷图标沿用对应菜单项的可用条件。

「更多」、总览中画板的右键菜单和原型编辑内空白处的右键菜单均提供「解除 PSD 绑定」「解除预制体绑定」。已有对应绑定时可用，选择后显示画板名称和绑定文件，用户确认才提交到当前编辑范围的撤销历史。PSD 解绑清除该页的 PSD 同步基线和对应的槽位美术关联，预制体解绑清除该页的预制体同步记录。详见[解除画板绑定](page-artifact-unbind.md)。

在 Git 或 SVN 工作副本内的原型文件中，总览画板、页内空白及控件的右键菜单提供「查看修改」。窗口复用同步审阅布局，以本地版本库基准对照当前编辑器中的画板并显示只读差异。[画板查看修改](page-version-changes.md)

GameFlow 打开/恢复均先显示原型画布。打开 PSD 切图只进入切图工作区；恢复和重新装载 PSD 数据不切换工作区。切图会话不代表页面关联，不新增或改写 artPsd，不自动保存 GameFlow；仅页面显式“绑定 PSD”或“生成 PSD”建立可撤销关联，随后按正常流程保存。示例与生成脚本默认未绑定。

页面可选 `artPsd: { source, documentId }` 属于 v5。文件路径相对 GameFlow 目录，允许父目录路径，也可带 `#分组/智能对象` 指向内嵌 PSD。手动绑定或重新绑定时，选完文件后在工作台弹窗左侧浏览图层树，右侧预览当前选择。弹窗默认选中「整个 PSD」，也可改选可读取的内嵌智能对象。图层树的悬浮滚动条在滚动时出现，停止后淡出。弹窗可拖动边缘和角调整尺寸，宽高保存在本机，并按可用视口显示。原生保存重开按绑定自动加载，另存为重算相对文件路径。多页按各自绑定来源隔离，即使导出路径相同也分别预览。浏览器在当前会话缓存选择的文件，刷新后提示重新绑定。详见 [画板绑定 PSD 智能对象](psd-smart-object-binding.md)。

生成页面 PSD 时，内置图层记录素材 ID、尺寸和像素指纹。切图时对比实际像素、内置资源版本与切图几何。相符时引用同一内置 PNG，变更的图层按 PSD 导出规则处理。缺少指纹的旧 PSD 继续按美术切图处理。详见 [PSD 内置图识别](psd-builtin-slices.md) 与 [资源模式](prototype-art-prefab-resource-modes.md)。

选中页面后，「更多 → 预制体同步」可首次生成并记录共同版本。目标已存在时读取真实 `.lh` 并打开预制体同步窗。按稳定身份比较当前工作副本与目标文件；凡属性面板可编辑且 Prefab 导出契约具有明确 Laya 往返表达的页面尺寸、结构、文案、几何、变换、布局、文字样式和控件设置，都逐字段采纳。双画板使用同一个原型设计画布尺度，两侧预览都可直接点击控件选中同步节点，目标根尺寸变化作为属性差异显示。预制体专属组件可定位查看，保留目标节点上原有的脚本、未知字段及无法反解的资源引用。[预制体同步](page-prefab-sync.md)

图层右键「原型组件」提供「解除当前等级的原型组件绑定」和「解除全部（包含嵌套）原型组件绑定」。单选未锁定的页面直属本地引用根可操作；当前等级保留嵌套引用，全部递归实体化。保留根身份和当前内容，为实体子节点分配持久 ID 并重映射控件引用，作为一次可撤销编辑。源缺失、失效编辑或作用域冲突时原子拒绝，详见 [图层原型组件解绑](layer-prefab-unbinding.md)。
画布实例的属性覆盖随 Laya Prefab 引用导出。实例引用模板的 UUID，子控件通过模板内稳定 ID 或嵌套实例路径接收覆盖。详见 [Prefab 引用生成](prefab-reference-generation.md#13-实例属性覆盖2026-11-27)。

整页图片及 PNG 快照序列化时过滤 XML 禁止的不可见控制字符，避免 PSD 文本使整个 SVG 解码失败；不修改原文档或文字字段。

合并入口、逐槽位回退与缓存验收见 [合并原型与 PSD 预览](merged-prototype-psd-preview.md)。
