# scripts/bench

手工测性能、抓截图、解 mp4 结构用的一次性脚本，**不参与构建、不进 exe**。共同约定：

- 都在项目根执行；PowerShell 脚本用 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\bench\<脚本>` 跑（绕开 npm.ps1 与执行策略），Node 脚本直接 `node scripts/bench\<脚本>`。
- 参数里的 `-Exe` 要指向真实产物，例如 `release\LiteRec-x.y.z.exe`；脚本里不写死版本号。
- 它们会临时启动/结束 `LiteRec` 进程，跑之前把手上的录制停掉。

| 脚本 | 干什么 | 用法要点 | 相关文档 |
| --- | --- | --- | --- |
| `boot-time.ps1` | 端到端冷启动计时：进程启动 → 渲染进程第一帧（读 debug 日志时间戳），多轮取统计 | `-Exe <exe> -Runs 5` | 05-性能实测 §1 |
| `launcher-trace.ps1` | 带 `--lr-boot-trace --lr-keep-runtime` 跑，收集启动器各阶段时间线 | `-Exe <exe> -Runs 4 -Tag lean` | 05-性能实测 §1 |
| `joint-trace.ps1` | 同上，但把启动器日志与日志文件里的时间戳并成一条链路 | `-Exe <exe> -Runs 3 -Tag lean` | 05-性能实测 §1 |
| `run-bench.ps1` | 批量录制基准：按 Mode/帧率/分辨率录若干段，再用 mp4info 打体积与码率 | `-Mode medium -Fps 15,24,30`；1080p 加 `-Width 960 -Height 540` | 05-性能实测 §2 |
| `sample-live.ps1` | 在虚拟桌面上反复采样控制条那块矩形，统计有多少像素「有内容」——用来判断控制条是真的画出来了还是黑块 | `-N 6 -X 2280 -Y 12 -W 414 -H 38`（坐标是物理像素，副屏在左时 x 为负已折算） | 03-实现细节 §1 |
| `fake-fullscreen.ps1` | 伪造一个无边框、铺满主屏、每 400ms 重申一次 z 序的假全屏游戏，测控制条能不能抢回置顶 | `-Seconds 90`；加 `-NotTopMost` 模拟普通全屏窗口 | 03-实现细节 §1 |
| `enum-zorder.ps1` | 按 z 序从顶到底枚举可见窗口（标题、类名、矩形、是否置顶），看控制条排在谁上面 | `-Limit 80` | 03-实现细节 §1 |
| `mp4info.mjs` | 解析 mp4 结构：box 树、`tkhd`/`stsd` 宽高、轨道与编码、时长 | `node scripts/bench/mp4info.mjs <file.mp4>` | 02-技术架构 §4 |
| `mp4delta.mjs` | 统计视频轨 `stts` 的帧间隔分布（每档帧间隔各多少帧），用来看是否匀速、掉帧集中在哪 | `node scripts/bench/mp4delta.mjs <file.mp4>` | 05-性能实测 §2 |
| `content/` | `run-bench.ps1` 录的那张测试页（`index.html` + `main.js`），画面有跳动色块与时间码，方便肉眼数帧 | 由 run-bench 自动加载 | 05-性能实测 §2 |

两个 mp4 脚本都只用 Node 内置模块，不需要安装依赖。截图类需求不要在这里加脚本：应用内已经有一组 `--lr-shot*` 参数（见 [README.md](../../README.md) 的命令行参数表）。