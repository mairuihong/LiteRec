# 更新日志

轻录 LiteRec 使用「主.次.修订」三段版本号，条目按版本从新到旧排列，当前版本 0.7.5。
每条写做了什么、解决了什么问题，能带上实测数字的就写在条目里。

## 0.7.5

- 收起态（迷你条）在倒计时与录制时间后显示当前录制目标：单屏 `屏N`、跨屏 `跨N屏`（如 `00:03 · 屏2`、`3 秒 · 屏2`、`00:03 · 跨2屏`），空闲/写盘/完成态不显示。实现：`src/main/index.ts` 的 `targetOf()` 返回值新增 `short` 字段，经 `rec:start` 的 `target.short` 传给 `src/renderer/src/recorder.ts` 的 `updateMiniLabel()`；`src/renderer/src/env.d.ts` 的 `StartPayload.target` 同步加可选 `short`。
- 文档同步：`docs/01-功能与设计.md` 4.4 节改成实际尺寸 148×30（截图 296×72）与新的收起态文案；`docs/bar-mini.png` 换成带 `00:03 · 屏1` 的录制态截图；各文档版本号推进到 0.7.5。
- 控制条右侧图标组新增「缩小为小条」按钮（`#btn-collapse`，minimize-2 样式 SVG），位于分隔线右侧第一位，点击调用 `window.api.setMini(true)` → `applyMini(true)`，与托盘菜单「收起控制条」效果一致；收起态下该按钮随分隔线/最小化/设置/退出一起隐藏（`body[data-mini='1']`）。为腾出位置，`src/main/index.ts` 的 `BAR_W` 由 416 改为 442、`BAR_W_REC` 由 496 改为 522（各 +26 DIP）。
- 空闲控制条跟着「默认录制方式」切换：全屏档首位「全屏」主色 + 热键牌 `Ctrl+Alt+F`，框选档首位「框选」主色 + 热键牌 `Ctrl+Alt+R`（被占用时同样显示 `×`）；`src/renderer/src/recorder.ts` 的 `refreshConfig()` 按 `cfg.defaultMode` 重排两个按钮（`insertBefore`）、切换 `.primary`、更新热键牌与占用状态。`src/main/index.ts` 的 `config:set` 存盘后向控制条广播 `config:changed`，preload 新增 `onConfigChanged`，`recorder.ts` 监听后立刻重跑 `refreshConfig()`，无需重启。
- 收起态空闲文案不再固定写 `Ctrl+Alt+F 开始`，改为跟随设置里的「默认录制方式」：全屏档显示 `全屏 · Ctrl+Alt+F`，框选档显示 `框选 · Ctrl+Alt+R`（`src/renderer/src/recorder.ts` 的 `updateMiniLabel()` 按 `cfg.defaultMode` 选模式并用 `hkText(mode)` 取热键）；`refreshConfig()` 末尾补调 `updateMiniLabel()`，设置保存后立即生效。
- 截图刷新：`docs/bar-idle.png`（884×80）、`bar-recording.png` / `bar-full.png` / `bar-pick.png` / `bar-countdown.png`（1044×80）；`docs/01-功能与设计.md` 4.4 / 4.5 节的尺寸、图标说明与截图尺寸同步。
- 默认帧率由 60fps 改回 30fps、默认码率由 8Mbps 改为 6Mbps：`src/main/config.ts` 与 `src/renderer/src/settings.ts` 的默认值、`src/renderer/src/recorder.ts` 的兜底值（`8_000_000`→`6_000_000`、`60`→`30`）、设置页码率初始文案与 `docs/01` / `docs/02` / `docs/05` 同步；已有配置文件里保存过的值不受影响（用户本机 `LiteRec.json` 已同步改为 fps 30 / bitrateMbps 6）。
- 文档与源码行号重新对齐：`docs/01`、`docs/02`、`docs/04`、`docs/README.md` 中因 0.7.5 改动偏移的 `路径:行号` 全部按当前源码重算；修正 `docs/01` 第 6 节「设置默认落盘」的旧口径（0.7.2 起默认不写文件），补上 `docs/02` 中 `saveSettings` 默认值与跨屏插值说明。
- 版本号推进到 0.7.5，产物重打包为 `release/LiteRec-0.7.5.exe`。

## 0.7.4

- 录像文件名前缀由 `LR-` 改回 `LiteRec-`（`LiteRec-yyyyMMdd-HHmmss.mp4`）。`LR-` 是 0.7.2 为了跟旧前缀 `QR-` 对齐而改的缩写，但导到网盘、剪辑软件里时 `LR-` 看不出是谁录的；`LiteRec-` 与软件名一致，一眼认得出。改动只在 `src/main/sink.ts` 的 `beginSink()` 一处，程序不读文件名，已有 `LR-` / `QR-` 旧文件不受影响。
- 文档同步：`docs/01-功能与设计.md`、`docs/02-技术架构.md`、`docs/04-零残留与打包.md` 里的文件名格式改为 `LiteRec-YYYYMMDD-HHmmss.mp4`（01 的实测表保留当年 `QR-` 原样文件名，并补上「0.7.4 起定回 `LiteRec-`」的沿革），`docs/01-功能与设计.md:207` 的说明一并更新。
- 版本号推进到 0.7.4，产物重打包为 `release/LiteRec-0.7.4.exe`。

## 0.7.3

本版不含功能改动，运行时行为与 0.7.2 完全一致；改动集中在仓库工程化与文档。

- 补 `LICENSE`（MIT），GitHub 侧不再是「No license」；`.gitattributes` 统一行尾——`*.ps1` / `*.cmd` 强制 CRLF（PowerShell 5.1 与 cmd 的解析习惯），源码与 md 走 LF，png/ico/exe/mp4/zip 标 `binary`，`git add` 不再刷一屏 CRLF 警告。
- 加 CI：`.github/workflows/ci.yml` 在 windows-latest 上跑 `npm ci` → `npm run typecheck` → `npm run build`，只验类型与构建，不打包（打包依赖本机的 `node_modules/electron/dist` 与签名工具，产物 261MB 也不适合进 Actions）。
- 版本号收敛成单一来源：`scripts/build-portable.ps1` 不再硬编码 `$Version`，改为默认读 `package.json` 的 `version`（`-Version x.y.z` 仍可临时覆盖），打包日志第一行回显实际使用的版本。以前要同步改 package.json / ps1 / README / CHANGELOG 四处，漏一处就打出版本串错的 exe。
- `package.json` 补元数据与脚本：`author`、`license: MIT`、`repository` / `homepage` / `bugs`、`keywords`、`engines.node >= 20`、`private: true`；新增 `npm run typecheck`（两条 `tsc -p --noEmit` 串联）与 `npm run package`（直接调打包脚本）。
- `README.md` 重做可读性：新增「下载」（Releases 直链、261MB、SmartScreen 提示、SHA-256 校验行）与「界面」两节（空闲态 / 录制态 / 框选调整态 / 选屏卡片四张图）；「开发」从两行命令扩成 `npm ci` → `npm run dev` → `npm run typecheck` → `npm run build` 的可照做序列，写明 `electron-builder` 需要的 `csc` 路径来源；打包段说清 `release/` 是交付目录、`release2/` 只是 `npm run dist` 的中间产物。
- 文档精简一轮（不含删内容）：`docs/` 五篇 140KB → 127KB，行数 740/382/233/340/260 → 470/290/165/250/200，`docs/README.md` 68 → 58 行。删掉重复论证与推测性段落，标题、表格、实测数字（120ms 交替重申 90% 可见率、跨屏 `Math.min` 出 900×630 等）、复现命令块全部保留；9 个 md 的本地链接与锚点用脚本校验 51 条全通。
- `docs/README.md` 的「发版前清单」跟着改：第 1 条变成「只改 `package.json` 的 version」，打包命令不再传 `-Version`，篇幅列与入口行号对回本次源码。
- 产物按 0.7.3 重打包：`release/LiteRec-0.7.3.exe` 273,353,216 字节（260.7MB），SHA-256 `7700454ede3cc0f39df847fc0cdd0928adf71791da6cef3fc503db574828cbac`。体积与 0.7.2 相同，差异只有内部的版本串。
- 未纳入本轮：ESLint 与单元测试。`src/main/mp4remux.ts` 的 box 重写逻辑纯函数化程度够，适合先补 `node:test`，下个版本再做。
## 0.7.2

- 四个默认值按使用习惯调整：**录完复制到剪贴板**由开改关（多数场合要的是文件本身，剪贴板里塞一份大文件反而碍事）；**帧率**由 30fps 改 60fps（`fps` 默认值与 `settings.ts` / `recorder.ts` 的兜底值一起改，否则设置页读不到 fps 时仍会回落到 30）；**保存设置**由开改关——默认一次都不写配置文件，退出即忘，要跨次记住就自己去设置页勾上。
- 录像文件名前缀由 `QR-` 改为 `LR-`（`LR-yyyyMMdd-HHmmss.mp4`）。`QR-` 是 0.3.3 改名之前的遗留值，这次一并纠正；已有旧文件不受影响，程序不认文件名。
- `docs/` 里跟着同步的：01 的功能支持表把「帧率设置」「码率设置」从「不支持/硬编码」改成实际支持并写明默认值，保存设置的默认状态、02 的 `Config` 注释、04 的零残留说明、05 的默认帧率一并改口。
- 文档整理一轮：`docs/README.md` 的版本号与入口行号对回当前源码，「247MB」类体积数字换成实测的 261MB（单 exe）/ 297MB（解压后），`sink.ts` 行数 62→64，`LiteRec-YYYYMMDD` 文件名统一成 `LR-YYYYMMDD`（历史上 `QR-` / `LiteRec-` 的记录保留并加了说明），README 命令行参数表补齐之前漏掉的 9 个 `--lr-*`（`--lr-auto-rect`、`--lr-auto-cross`、`--lr-mini`、`--lr-open-picker`、`--lr-shot-recording`、`--lr-shot-countdown`、`--lr-shot-adjust`、`--lr-shot-rect`、`--lr-shot-delay`），`scripts/bench/README.md` 的例子改成 `x.y.z` 占位。
- 清掉无用文件：`build/` 下 5 张只由图标脚本顺手吐出的预览图（`tray-idle.png`、`tray-rec.png`、`tray-preview.png`、`tray-rec-preview.png`、`icon-preview.png`，运行时图标走 `src/main/tray-icon.ts` 的 base64，这些没人读）、两个 `*.tsbuildinfo`、恢复期留下的临时脚本。`scripts/make-icons.mjs` 仍会重新生成那 5 张图，需要看图时跑一次即可。
- 文档口径再校一轮：删掉推测性、需要人来拍板的文字，只留实际实现——`02-技术架构` 里「三条路线的结论」表（路线 A/B/C 及成本）、「麦克风要是加回来改增益」整节、「若真要走多平台」的平台探测代码、「若真要做 Win7 版」的换栈方案、macOS 授权引导的实现处方，全部移除；`03-实现细节` 1.7 末段改成「不注入 DLL、独占全屏下控制条不入镜」这条已实现的边界。README 开头写明不录麦克风。
- 产物 `release/LiteRec-0.7.2.exe` 273,353,216 字节（260.7MB）。比 0.7.1 的 258,874,368 大 14.5MB，原因是重装依赖后 Electron 从 33.x 变成 43.3.0，`LiteRec.exe` 本体变大，不是应用代码膨胀。

## 0.7.1

- 框选层从「只铺鼠标所在那块屏」改成**每块屏各一个透明窗**，一块区域可以横跨两块屏：拖动只由按下鼠标的那个窗口处理，结果用 `sel:sync` 广播给其它屏的窗口照着画自己那一片，两块屏上的框永远是一个框、不是各画各的。坐标统一成全局虚拟桌面 DIP（窗口内 clientX/Y 加本屏 `bounds` 原点），收边用所有屏的并集 `virtualBounds()`。为什么不是一个窗口盖住虚拟桌面：Windows 上一个跨屏窗口只认一个 DPI，200% + 150% 两块屏时另一半会被拉伸，鼠标位置和画出来的框对不上。
- 跨屏录制真的拼成一段：`splitRect()` 把全局矩形按屏切开，每片带自己的 `displayId` / `scaleFactor`（`pieces`），渲染进程一片一路 `getDisplayMedia`，再按全局坐标 `drawImage` 到同一张 canvas。输出缩放取**各片里最小的那个**（`Math.min`）—— 取最大会把低 DPI 那片放大插值，一眼看出糊；缩小反而更锐。实测 600×420 DIP 横跨 200% + 150% 两块屏：`Math.max` 出 `avc1 1200×840`，左屏那半被放大 1.33×、明显比右屏糊；`Math.min` 出 `avc1 900×630`，两半清晰度一致、接缝居中。
- 四角 L 形角块由 14×14 / 2px 加粗到 **24×24 / 5px**，外角单独倒 5px 圆角并加一圈 `drop-shadow`，`::before { inset: -14px }` 把抓取区外扩到 52px 见方；尺寸牌 `left` 让到 28px，不再压住左上角块。
- 修 `.edge` 命中条定位：它是 `.box` 的子元素，之前按窗口坐标写 `left/top`，整条被平移 (s.l, s.t) 落进框内部，鼠标贴着上边缘会变成「整体搬」而不是改高度。改成框内相对坐标（`n` → `left:0, top:-4, width:s.w, height:8`，`s` / `w` / `e` 同理）。
- 调试口补两块：`--lr-auto-cross=x,y,w,h`（全局 DIP，按屏切片后直接开录），`--lr-shot-adjust` 额外导出每个框选窗的 `capturePage` 与 DOM 几何 JSON（`<out>.win<i>.png` / `<out>.dom<i>.json`），跨屏接缝和手柄坐标不用再靠肉眼估。
- `docs/select-adjust.png` 按 24×24 角块重拍（1170×435）。

## 0.7.0

- 框选改成两段式：拖出区域后先进可调整的调整态，四角 / 四边拖动改大小、框内拖动整体搬、方向键 1px（Shift 10px），按 Enter、双击框内或点提示条上的「开始录制」才真正开录，Esc / 右键取消。以前松手即录，差十个像素只能整段重录。
- 选框不再是一整圈粗边：框体 1px 细线，四个 14×14 的 L 形角（每个角只留外侧两条边），四条边用 8px 完全透明的命中条补手感，角上再用 `::before { inset: -10px }` 外扩到 34px 见方；`.edge` 的 cursor 按方向给 `ns-resize` / `ew-resize`。拖过头停在 `MIN = 10` DIP 不翻面，`clamp()` 保证不会跑到屏幕外。
- 两态的压暗分两层：拖拽用 `.mask` 28%，调整态用 `.box` 的 `box-shadow: 0 0 0 9999px` 挖洞 42%，进调整态时 `.mask` 隐藏 —— 两层同时开会暗一倍。
- 设置页新增「操作 → 框选后确认」（`pickConfirm`，默认开）。关掉就回到松手即录；老配置文件没有这个字段时按开处理（`c.pickConfirm !== false`）。
- `Ctrl+Alt+B`（上次区域）在记的是框选时也进调整态：`startLast()` 改走 `openSelector(lastRect)`，框选层按 `lastRect.displayId` 落到那块屏，`did-finish-load` 之后用 `sel:preset` 把坐标推进渲染进程。那块屏被拔掉就丢掉坐标、退回鼠标所在屏。全屏记忆不受影响，仍是直接开录。
- 新增调试口 `--lr-shot-adjust=<png>`（配 `--lr-shot-rect=x,y,w,h`，DIP）：把框选层摆到调整态后截整屏。取图用 `desktopCapturer` 而不是 `capturePage` —— 框选层是透明窗，`capturePage` 拿不到它后面的桌面。补上 `docs/select-adjust.png`（1170×620）。
- 文档里的 `src/main/index.ts` 行号按本版重算：`selector:pick` 981、`rec:chunk` 1012、`startFullscreen` 684、`chooseDisplay` 902、`picker:choose` 1133、`registerHotkeys` 1263。

## 0.6.4

- 修掉冒烟测试污染用户配置的问题：`--lr-auto-test` 以前会把 `Videos\LiteRec.json` 里的 `countdownSec` 直接改成 0，跑完一次测试后任何人按热键都是「0 秒倒计时」。现在调试只改内存里的 `countdownOverride`，`effectiveConfig()` 把它叠在 `loadConfig()` 上，进程退出即失效，配置文件里的 3 秒不变。
- 0 秒不再装出倒计时的样子：`startFlow` 先把秒数夹到 0..5，只有 `sec > 0` 才真的去数，0 秒直接进「准备中」；数完到 `getDisplayMedia` 真正开录之间清空 `#count`、换成「正在开始…」，不再让最后一个「1」僵在那里。
- 新增调试口 `--lr-shot-countdown=<png>`，`beginRecording` 之后 600ms 自动截图，补上倒计时态的 `docs/bar-countdown.png`（992×80，DPR 2）。

## 0.6.3

- 控制条外观对齐配置里的默认录制方式：热键牌从 `Ctrl+Alt+R` 换成 `Ctrl+Alt+F`，第一个按钮改成主色的「全屏」、框选退到第二，收起态一行同步成 `Ctrl+Alt+F 开始`，托盘菜单也变成「全屏录制 / 框选录制」。热键本身没换，两者都保留「录制中再按一次即停止」。
- 修内部一致性：渲染进程拿不到 `hotkeyStatus` 时会回退读 `cfg.hotkeyOk`，该字段原来取的是 `hotkeyStatus.pick`，跟着牌子改成 `hotkeyStatus.full`，否则「全屏键被别的程序占了」这条信息在回退路径上会丢。

## 0.6.2

- 录制态的声音 / 暂停 / 停止三个按钮不再由字形决定尺寸：共用一个固定 `32x22` 的 `.tool` 盒子，图标全部换成 14x14 内联 SVG（24 格、`stroke-width: 2`、圆头），彩色 emoji 喇叭在 11px 下被撑成一整块的问题消失。换态改成切类名，因为直接给 `textContent` 赋字符会把 SVG 子节点全清掉。
- 修 `.tool { display: flex }` 压过同优先级 `[data-when] { display: none }` 的问题（补 `.tool[data-when] { display: none }`），之前空闲态会把暂停和停止也画出来；`.i-play` 一并加进默认隐藏列表。
- 实测三个按钮盒在 DPR 2 截图里都是 64x44 px，与右侧最小化 / 设置 / 退出那组图标同一套参数（14x14、24 格、线宽 2），`bar-*.png` 全部按本版重拍。

## 0.6.1

- 右侧最小化 / 设置 / 退出三个字符图标换成三条 14x14 内联 SVG（24 格、`stroke-width: 2`、圆角端点）。根因不在字号而在字形：减号只有半个 em 高、齿轮比 em 框小一圈、叉号几乎顶满行高，同一字号画出来是三个尺寸，换字体又变一次比例。
- `fill: none` 显式写死，否则 `<circle>` 默认黑色实心、齿轮中心糊成一个点；`.ico` 不再留 `font-size`，点击区仍是 20x20。实测空闲态条宽 416 DIP、录制态 496 DIP，三个图标重心一致。

## 0.6.0

- 控制条录制态多一句「正在录哪儿」的标签，不用回头翻设置就能确认这次录的是哪块屏、多大一块：全屏录副屏是 `显示器 2 · 全屏`，副屏框选 400x300 是 `显示器 2 · 400x300`（DIP），鼠标悬停给出 `显示器 2 · 1707x1067 @150% · 区域 400x300 @ (100, 100)`。主进程用 `targetOf()` 按 `rect` 算出文案，随 `rec:start` 推给控制条。
- 窗口宽度跟着状态在 416 / 496 DIP 两档切换（`bar:wide` 在进 `countdown` 时加宽），避免开录那一瞬间条子跳一下。顺带修两个坑：「3.3 MB」被挤成两行（`.est` 改 `flex: 0 0 auto; white-space: nowrap; min-width: 42px`）；老配置的 `lastRect` 没有 `kind`，用 `kind !== 'pick'` 判整屏会把 0.4.x 存下的框选说成「全屏」，改成只认 `kind === 'full'`。
- 新增调试口 `--lr-shot-recording=<png>`：老参数 `--lr-shot` 只能在启动那一刻截空闲态，录制态截不到。

## 0.5.2

- 录制中点控制条「×」或托盘「退出」不再直接废掉这一条录像，先弹确认卡片：「继续录制」/「丢弃并退出」，默认焦点在「继续录制」，回车不会误丢，Esc 等同继续。卡片是独立小窗（380x168 DIP、置顶 `screen-saver`、居中鼠标所在屏）并开了 `setContentProtection(true)`，不会把自己录进画面。
- `requestQuit()` 成为所有退出入口的收口：录制中弹卡片，不在录制才 `app.quit()`。点「丢弃并退出」走 `discardAndQuit()`，先 `abortSink()` 删半截文件、置 `discarding` 让 `before-quit` 放行，并让渲染进程把 `recorder.onstop` 置空，避免给已删除的文件重建索引。
- 实测：卡片弹出后不操作，录像继续并照常落盘 1,875,553 字节、`remuxed -> 13.446s`；点「丢弃并退出」后 9 秒内进程退出，视频目录无新增也没有半截 mp4。

## 0.5.1

- 选屏卡片从 760x300 缩到 600x224 DIP（200% 缩放实测 1200x448 物理像素），内边距、字号、图标一起缩一档，初版在 1080p 上占小半个屏幕的问题解决。

## 0.5.0

- 多屏机器上的「全屏录制」默认改成每次询问：按热键先弹一张选屏卡片，点哪块录哪块，底部可勾「设为默认，下次不再询问」；单屏不弹，直接录那一块。另外两个取值仍在：`null` 跟随鼠标所在屏、具体 display id 固定某块屏（屏被拔掉退回跟随鼠标）。
- 设置默认落盘到视频目录的 `LiteRec.json`（一般是 `C:\Users\<你>\Videos\LiteRec.json`），热键、帧率、码率、音量、输出目录、上次区域、默认录制方式、全屏录哪块屏、控制条位置都存这里，改一次能跨次生效。设置页最下面的「保存设置」取消勾选会 `unlinkSync` 掉该文件并停止写入；读文件时剥 BOM，解析失败按默认值起并把 `saveSettings` 恢复成 `true`。
- 修启动画面尺寸只有设计值一半的问题（实测 224x88，设计 448x176）：`AutoScaleMode.Font` 跟系统 DPI 放大一遍、`OnPaint` 手工乘的系数又乘一遍，改成 `AutoScaleMode.None` 后自己算 `_s = GetDpiForSystem() / 96`、字号不乘。修完实测 896x352（@200%）。
- 修启动画面图标空白：`build/icon.ico` 里 7 档全是 PNG 压缩条目，GDI+ 的 `System.Drawing.Icon` 读 PNG 条目会抛异常导致 `_icon == null`，`LoadIcon()` 改成自己遍历 ICO 目录项取最大那档 PNG 解成 Bitmap，取不到再自绘兜底。

## 0.4.11

- 修框选录错屏：老代码 `openSelector()` 算出了鼠标所在屏却没存下来，`selector:pick` 直接 `beginRecording(rect)`、`displayId` 为空，采集回调 fallback 到 `sources[0]`，于是鼠标在副屏框一块、录出来的是主屏画面（裁剪坐标却来自副屏）。现在存 `selectorDisplay` 并把 `d.id` 传给采集。
- 裁剪缩放比改用目标屏的 `scaleFactor`（原来用渲染进程的 `devicePixelRatio`，而渲染进程住在控制条那块屏上，100% + 150% 混合缩放时会裁歪）；框选层关闭后等 200ms 再开录，否则第一帧会录进蓝色选框。

## 0.4.10

- 移除 0.4.9 试做的鼠标穿透「游戏模式」：全屏游戏用 `ClipCursor` 把光标锁在画面中心、隐藏系统指针，窗口收不到鼠标位置，穿不穿透都点不到，多一个开关只增加认知成本。只留「置顶 + 全局热键 + `Ctrl+Alt+H` 收起」这条最短路。

## 0.4.9

- 试做鼠标穿透：`recorderWin.setIgnoreMouseEvents(true, { forward: true })` 让控制条不接收点击、事件落到游戏里，按钮压暗提示「点不动了」。实测在全屏游戏里没有收益，下一版删除。

## 0.4.8

- 加 `before-quit` 三态守卫（`idle` / `saving` / `done`）：录制中收到注销、关机或其他程序发来的退出请求时，先给控制条发「正在保存，完成后自动退出」、让渲染进程走正常 `MediaRecorder.stop()` → `rec:end`，重封装落盘后再真正退出，最多等 20 秒兜底。
- 实测录制 12 秒后退出，落盘 8,049,499 字节、`rec:end remuxed -> 12.045s`；单文件 exe 版 6,544,500 字节且 launcher 一并退出、`%TEMP%` 零残留；录制 2 秒后退出按「太短」直接丢弃，不留空壳。

## 0.4.7

- launcher 把解压和 `Process.Start` 都挪到后台线程，主线程只做 `Monitor.Wait(prepGate, 20)` + `splash.Pump()` 泵消息。以前 `Process.Start` 在主线程阻塞 1.2–1.5 秒，启动画面的淡入和进度条会冻在半路；现在解压（250–600ms）与启动画面首帧（约 300ms）重叠，动画一路走完。
- 交错 A/B 各 6 次取中位数：「双击 → 控制条首帧」约 2680 ms → 2541 ms（净省约 140ms，5%），「双击 → Electron 进程创建」2049 ms → 1901 ms，单文件体积仍是 246.9 MB。
- 撤回「提前 `showInactive()` 控制条」的尝试：实测 spawn → 首帧 631 ms → 640 ms 无收益，还会让 launcher 的 `WaitForChildWindow` 提前 250ms 关掉启动画面、露出空桌面，观感反而变差。

## 0.4.6

- 启动链路仍是串行版本：双击 → 控制条首帧约 2680 ms，`Process.Start` 在主线程阻塞 1.2–1.5 秒导致启动画面假死，作为 0.4.7 并行改造的对照基线。

## 0.4.0

- 完整生命周期零残留实测（启动 → 录 6 秒 → 保存 → 退出）：`%TEMP%`、`%APPDATA%`、`%LOCALAPPDATA%`、注册表均无新增，唯一产物是一个 4,976,924 字节的 mp4；`Stop-Process -Force` 强杀后留下的 302.8MB 临时目录会在下次启动被 `SweepOrphanDirs` 与 `sweepOrphanRuntimes` 按 pid 清掉。
- 帧率与体积实测（3120x2080、8Mbps）：同码率下 30fps 对高动态内容是 15fps 的 1.88–1.89 倍，静止画面只 1.13 倍；1080p + 8Mbps + 30fps 录一分钟，高动态约 60 MB、低动态约 18 MB，降分辨率不减小文件，只有降码率或降帧率有效。

## 0.3.7

- 修启动器误判系统版本：csc 编出的 exe 没有 manifest 声明 `supportedOS` 时，Windows 把 `GetVersionEx` 兼容成 6.2，`v.Major < 10` 成立，Win11 上也弹「需要 Windows 10」然后退出。改为读注册表 `CurrentMajorVersionNumber`，并补 `build/launcher/app.manifest` 声明 supportedOS 与 per-monitor DPI。

## 0.3.6

- 启动器加入系统版本判断（`Environment.OSVersion`）：Win7 / 8 / 8.1 在主进程起来之前就弹中文说明并退出，不让用户看到 Chromium 的裸报错；早期 Win10（Build < 19041）能跑但提示控制条会以黑块入镜。

## 0.3.3

- 项目与应用统一改名：显示名「轻录 LiteRec」、`LiteRec.exe`、npm 包 `literec`、appId `com.yg.literec`；命令行 `--qr-` 全部换成 `--lr-`、环境变量 `QR_*` 换成 `LR_*`、临时目录与视频文件名前缀 `QR-` 换成 `LiteRec-`。
- 两处孤儿清扫同时认新旧前缀，0.3.2 及更早留下的 `%TEMP%\QR-app-*` 仍会被自动收走，不会永久占着 300MB；产物 `release/LiteRec-0.3.3.exe` 132,496,896 字节，退出后 `%APPDATA%` / `%LOCALAPPDATA%` / `%USERPROFILE%` 下均无 LiteRec 目录。

## 0.3.2

- 控制条从 700x58 缩到 520x44（面积少 44%），字号、按钮高、内边距、圆角一起缩一档，去掉品牌文字，分辨率与帧率合并成一行；新增 186x34 收起态，锚点取当前矩形中心所以六个预设位置加自定义坐标都不会乱跳，开始录制时自动展开。
- 删掉麦克风混音链（系统声 + 麦克风 → GainNode → MediaStreamDestination），环回轨直接塞进输出流，省一次重采样也避开混音爆音；电平表另起一个 `source → analyser`、不接 destination 的 AudioContext，所以不会啸叫。录制中不能切系统声，点了只提示要在开始录制前设置。
- 顺带修 `src/main/mp4fix.ts` 里 `fh.write(mo, 0, mo.size, ...)` 的类型错误（Buffer 上没有 `.size`，改 `.length`），两个 tsconfig 都能 `--noEmit` 过。

## 0.3.1

- 状态条落地：六个停靠位置（顶部 / 底部的居中、左、右），边距统一 10 像素，选中立即生效；用 `display.workArea` 而不是 `display.bounds` 落位，所以底部那条天然在任务栏上方，任务栏换边换高度代码一行不用改。
- 整条可拖动（`-webkit-app-region: drag`，按钮仍是 `no-drag`），拖完主进程记坐标；`suppressMoveUntil` 挡掉 `placeBar()` 自己触发的 `moved`，读回坐标时按当前 workArea 钳回可见区。倒计时默认从 2 秒改成 3 秒。

## 0.3.0

- 控制条从 460x184 的圆角卡片改成 700x58 横向状态条，idle / countdown / recording / saving / done 五个状态在同一行内切换，靠 `[data-when]` 配 `body[data-state]` 选择器显隐，不再用五层绝对定位叠卡片。

## 0.2.9

- 修 `tkhd.duration` 的单位错误：它的单位是 movie timescale（`mvhd.timescale`，1000），0.2.8 把轨道 ticks 直接写进去，播放器按 1/1000 解释成 264 秒，跟 `mvhd` 的 8.8 秒打架，进度条干脆显示 00:00。改成 `tkhdDur = round(轨道ticks / 轨道timescale * mvhd.timescale)`，`mvhd.next_track_ID` 也从 0 改成 `轨道数 + 1`；实测进度条 `max=10864`，与 10.864 秒的真实时长一致，播到结尾无报错。

## 0.2.8

- 新增 `src/main/mp4remux.ts`，把 MediaRecorder 只会产出的分片 mp4 重封装成普通 mp4：解析每个 `moof` 的 `traf` / `trun` 取样本表，重建 `stts` / `stsz` / `stsc` / `stco`（超 4GB 自动换 `co64`），旧 `moov` 和每个 `moof` 只改 4 字节 type 变成 `free`，样本数据原地不动，新 `moov` 追加到文件尾部，几 GB 的录像也就改十几个字节加追加十几 KB。
- 修掉 Win11 媒体播放器播到结尾弹「出现问题」、剪映读到 17.5fps 的问题：实测 Shell 帧率 17.5 → 26.0，文件只增大 6.6KB（就是新 moov）。

## 0.2.7

- 回填 `mvhd` / `tkhd` / `mdhd` 三个 duration 字段，资源管理器属性里的时长显示正确（播放器与剪辑软件读的是分片索引，这条修法救不了，见 0.2.8）。

## 0.2.6

- 可写临时目录候选从三级扩到九级（`Path.GetTempPath()` / `%TEMP%` / `%TMP%` / `%LOCALAPPDATA%\Temp` / 用户 Temp / `%LOCALAPPDATA%\LiteRec` / 用户 LiteRec / exe 所在目录 / `%ProgramData%\LiteRec`），每级都真实写 `probe.txt` 再删掉，覆盖「能建目录但拒绝建文件」的 ACL 情况。
- 失败时把每一级的异常类型和消息拼进弹框（`× C:\...\Temp -> UnauthorizedAccessException: …`），不再只剩一句「找不到可写的临时目录」；失败那级会把自己刚建的空目录删掉，不留垃圾。

## 0.2.5

- 修启动报「对路径 …\QR-app-<pid>\app 的访问被拒绝」：Windows 会回收进程号，新一次启动拿到的 pid 可能等于上次残留目录的 pid，孤儿清扫的 `Process.GetProcessById(pid)` 判活时把自己当成「还活着」于是跳过，接着往受保护或正被杀软扫描的旧目录里解压就抛异常。目录名改成 `QR-app-<pid>-<时间戳>`，孤儿清扫支持两种格式并显式跳过自己的 pid。
- 加三级可写目录回落（每级先建目录再写 `.probe` 探针确认真的可写）、解压失败重试 4 次、单条 `CreateDirectory` 失败不再中断整个解压；实测预埋的两个假残留（新旧格式各一个）都在启动时被清掉。

## 0.2.4

- 追加 `appData` 与 `logs` 两处路径隔离（预建目录从四个变五个），把 `userData` 默认值的来源也掐断；用 WMI 跑完整生命周期实测，`%TEMP%` 下 `QR-*`、`%APPDATA%`、`%LOCALAPPDATA%`、`%USERPROFILE%`、`C:\ProgramData` 六处零残留，唯一产物是 5,021,961 字节的视频。

## 0.2.2

- 零残留架构成型：`userData` / `crashDumps` / `sessionData` / `temp` 全部 `app.setPath` 指进 `%TEMP%\QR-app-<pid>\`，关掉 `disable-http-cache`、`disk-cache-size=1`、`disable-gpu-shader-disk-cache` 等写盘组件，退出后整棵删掉；日志默认全关，只有 `--lr-debug` 或 `LR_DEBUG=1` 才写且跟着一起被删。

## 0.1.0

- 首个可分发的单文件 exe：`release/LiteRec-0.1.0.exe` 126.4 MB，内嵌 payload.zip，用约 180 行的 C# launcher（.NET Framework 4.x，无 NuGet 依赖）解压到 `%LOCALAPPDATA%\LiteRec\app` 再启动，首次启动约 3.7 秒、二次启动 1 秒内；electron-builder 的 `portable` target 因 32 位 NSIS 打包器创建 86MB 内存映射被拒而弃用。

## 版本号说明

修订号用于修 bug 与内部整理，次版本号用于交互或架构上的变化（0.3 改名与状态条、0.5 选屏与退出保护、0.6 控制条细节）。
尚未进入 1.0，主版本号保持不变。
