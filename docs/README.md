# LiteRec 文档导航
Windows 单平台、免安装、打开即用的录屏工具（Electron + electron-vite + TypeScript）。本页只做导航：哪篇文档解决什么问题、发版前要改哪几处、写作约定是什么。当前版本 **0.7.4**；产品说明在 [README.md](../README.md)，版本改动在 [CHANGELOG.md](../CHANGELOG.md)。

## 1 按问题找章节

| 我想知道 | 看这篇 | 哪一节 |
| --- | --- | --- |
| 这工具能干什么、不能干什么；控制条每个状态长什么样 | [01-功能与设计.md](01-功能与设计.md) | 1 功能地图、3 控制条设计（每态一张截图）、5.9 已知边界 |
| 框选、选屏、多屏怎么联动；设置文件存在哪、坏了怎么办 | [01-功能与设计.md](01-功能与设计.md) | 5 多屏与选屏（5.7 是跨屏）、6 配置落盘 |
| 为什么用 Electron，不用 Tauri / C# | [02-技术架构.md](02-技术架构.md) | 2 技术选型 |
| 进程、窗口、IPC 怎么分工；一帧画面怎么变成 mp4 文件 | [02-技术架构.md](02-技术架构.md) | 3 进程与窗口模型、4 录制数据流 |
| 全屏游戏里控制条怎么不被盖住；录制中点了「×」为什么先问一句 | [03-实现细节.md](03-实现细节.md) | 1、2 |
| 怎么做到退出后不留痕；怎么打出免安装 exe、261MB 花在哪 | [04-零残留与打包.md](04-零残留与打包.md) | 1~4 零残留、5 打包与体积 |
| 启动 2.5 秒花在哪、码率帧率怎么选；某个 bench 脚本是干什么的 | [05-性能实测.md](05-性能实测.md)、[scripts/bench/README.md](../scripts/bench/README.md) | 05 的 1 启动链路、2 编码实测；脚本说明见 scripts/bench/README.md |

## 2 文档清单

| 文档 | 篇幅 | 定位 |
| --- | --- | --- |
| [01-功能与设计.md](01-功能与设计.md) | 约 470 行 | 写给用户与产品：功能地图、状态条设计、多屏交互、配置落盘、已知边界 |
| [02-技术架构.md](02-技术架构.md) | 约 290 行 | 写给改代码的人：选型依据、进程/窗口模型、数据流、关键技术点、平台支持 |
| [03-实现细节.md](03-实现细节.md) | 约 165 行 | 两块硬骨头的实测记录：全屏游戏覆盖层、录制中退出保护 |
| [04-零残留与打包.md](04-零残留与打包.md) | 约 250 行 | 单 exe 免安装、零残留的实现与打包流程、体积构成 |
| [05-性能实测.md](05-性能实测.md) | 约 200 行 | 启动链路耗时构成、帧率/码率对体积的实测表 |
| [CHANGELOG.md](../CHANGELOG.md) | — | 每个版本改了什么，最新的在最上面 |

## 3 写作与引用约定
- **版本号**：每篇文档开头写「当前版本 x.y.z」，只在发版时改；文中出现的版本号必须是「该行为从哪个版本开始」的意思，不要当成当前版本。
- **代码引用**一律写成 `路径:行号`，例如 `src/renderer/src/recorder.ts:304`。行号只在文档标注的版本内有效：改了对应文件的代码，要么重算行号，要么在正文里改用符号名（`startCapture()`），别让读者按旧行号跳到一句无关的代码上。
- **数字必须带条件**：`471KB / 8s` 后面要写清楚分辨率、帧率、码率、机器；不带条件的数字当噪声看。
- **「已知边界」写的是为什么做不到**，不是待办清单。做了的条目要删掉或改成实测记录，别留在边界里当旧账。
- **截图**统一放 `docs/*.png`，正文用相对路径引用；每张图在哪一段旁边写明是用哪个 `--lr-shot-*` 参数拍的，方便重拍。

## 4 发版前清单
1. `package.json` 的 `version`（**唯一来源**：打包脚本自己读它，不用再改 ps1）
2. `CHANGELOG.md` 顶部「当前版本」+ 新增一节
3. 各篇文档开头的「当前版本」，以及因这次改动而失效的行号与截图
4. `README.md` 的下载段（体积、SHA-256）与打包段
5. 打包：`powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-portable.ps1`，产物落 `release/LiteRec-<版本>.exe`；临时覆盖版本才传 `-Version x.y.z`
6. 冒烟：`Start-Process release\LiteRec-x.y.z.exe -ArgumentList '--lr-auto-test=4'`，看输出目录有没有正常 mp4、设置文件里的值有没有被测试改动
7. 清场：`.bench/`、`release2/`、`.cache/`、`*.tsbuildinfo` 都不进交付

## 5 关键入口速查（0.7.4）

| 位置 | 作用 |
| --- | --- |
| `src/main/index.ts:653` | `setDisplayMediaRequestHandler`，把屏幕源与系统声一起交给渲染进程 |
| `src/main/index.ts:978` | `requestQuit()`，录制中退出会先弹确认卡片 |
| `src/main/index.ts:1093` | `selector:pick`，框选结果（含跨屏 pieces）回到主进程 |
| `src/main/index.ts:1137` | `rec:chunk`，分片写盘的入口 |
| `src/main/index.ts:1388` | `registerHotkeys()`，热键注册与「被占用」检测 |
| `src/renderer/src/recorder.ts:304` | `startCapture()`，采集 + canvas 裁剪 + MediaRecorder 全在这一段 |
| `src/renderer/src/recorder.ts:452` | `ondataavailable`，分片到达即转给主进程 |
| `src/main/config.ts:167` | `cfgPath()`，设置文件落点 |

模块全表与各自行数见 [02-技术架构.md](02-技术架构.md) 第 3 节。
