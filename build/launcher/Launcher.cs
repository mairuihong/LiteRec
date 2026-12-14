using System;
using System.Collections.Generic;
using Microsoft.Win32;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

/// <summary>
/// 让进程自己处理 DPI 缩放。
///
/// 优先 System DPI aware：启动画面是纯自绘、只出现在一个屏上，不需要 Per-Monitor 那套
/// 拖动时重排的逻辑；而 .NET Framework 的 WinForms 在 PerMonitorV2 下反而不会缩放控件。
/// 调用失败（Win7 之类没有这个导出）就静默忽略，退回系统位图放大。
/// </summary>
internal static class Dpi
{
    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    public static void Enable()
    {
        try { SetProcessDPIAware(); } catch { }
    }
}

internal static class Launcher
{
    private const string AppName = "LiteRec";
    private const string DisplayName = "轻录 LiteRec";
    private const string PayloadName = "payload";
    private const string Version = "0.2.6";

    [STAThread]
    private static void Main(string[] args)
    {
        // 必须赶在任何窗口、控件、Graphics 之前声明 DPI 感知：
        // 不声明的话 200% 缩放下系统把整个进程当 96DPI 位图放大，启动画面只有一半大、字糊。
        Dpi.Enable();
        Trace.Mark("main enter");
        Application.EnableVisualStyles();
        Trace.Mark("visualstyles done");

        // 先在老系统上拦住：Electron 23 起（Chromium 109）不再支持 Win7 / 8 / 8.1，
        // 那类系统上连主进程都起不来，用户只会看到 Chromium 的裸报错。
        // Launcher 本身是 .NET，能在老系统跑起来，正好用来给个明白话。
        string osNote;
        if (!OsSupported(out osNote))
        {
            MessageBox.Show(
                DisplayName + " 需要 Windows 10 或更新版本（当前系统 Build 号读不到或低于 10）。\n\n" +
                osNote,
                DisplayName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        // 默认模式：用完不留痕。程序体解压到 %TEMP%\LiteRec-app-<pid>，
        // LiteRec 一退出就把整个目录删掉，电脑上只剩你录的视频。
        // --lr-home=<目录> 则改成常驻安装（启动快 3 秒，但会在盘上留 300MB 程序文件）。
        string root = null;
        List<string> passthrough = new List<string>();
        foreach (string a in args)
        {
            if (a.StartsWith("--lr-home=", StringComparison.OrdinalIgnoreCase))
            {
                root = a.Substring("--lr-home=".Length).Trim('"');
            }
            else
            {
                passthrough.Add(a);
            }
        }
        bool persistent = root != null && root.Length > 0;

        string appDir = null;
        string exePath = null;
        string stampPath = null;
        bool ready = false;
        if (persistent)
        {
            appDir = Path.Combine(root, "app");
            exePath = Path.Combine(appDir, AppName + ".exe");
            stampPath = Path.Combine(root, "version.txt");
            ready = File.Exists(exePath) && File.Exists(stampPath);
            if (ready)
            {
                try { ready = File.ReadAllText(stampPath).Trim() == Version; }
                catch { ready = false; }
            }
        }

        SplashForm splash = null;

        if (!persistent)
        {
            string report;
            root = PickRoot(out report);
            if (root == null)
            {
                MessageBox.Show("轻录 LiteRec 启动失败：这台机器上找不到可写的临时目录。\n\n尝试过的位置：\n" + report +
                    "\n可以用 --lr-home=<可写目录> 手动指定一个位置，例如：\nLiteRec.exe --lr-home=D:\\LiteRec",
                    AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            appDir = Path.Combine(root, "app");
            exePath = Path.Combine(appDir, AppName + ".exe");
            stampPath = Path.Combine(root, "version.txt");
            Trace.Mark("root picked");
        }

        // 启动画面要尽可能早出现在屏幕上；展开 300MB 比它慢得多，两件事并行做。
        // 用户看到的顺序是「双击 → 立刻有窗口 → 进度条走完 → 控制条就绪」。
        if (!ready)
        {
            splash = new SplashForm(persistent, Version, DisplayName);
            Trace.Mark("splash ctor done");
        }

        // 展开 payload 的线程：主线程负责把启动画面的动画泵起来，谁也不用等谁。
        // 之前是「先把启动画面画完再解压」，白白串行了两百多毫秒。
        object prepGate = new object();
        bool prepDone = false;
        Exception prepError = null;
        if (!ready)
        {
            System.Threading.Thread prepThread = new System.Threading.Thread(delegate()
            {
                try
                {
                    if (Directory.Exists(appDir))
                    {
                        try { Directory.Delete(appDir, true); }
                        catch (Exception)
                        {
                            throw new IOException("旧版本文件被占用，请先退出正在运行的轻录 LiteRec 再试一次");
                        }
                    }
                    Directory.CreateDirectory(appDir);
                    int bad = UnzipPayload(appDir, splash);
                    if (bad > 0) throw new IOException("有 " + bad + " 个文件写入失败，请重试");
                    File.WriteAllText(stampPath, Version);
                }
                catch (Exception ex)
                {
                    lock (prepGate) { prepError = ex; }
                }
                finally
                {
                    lock (prepGate) { prepDone = true; System.Threading.Monitor.PulseAll(prepGate); }
                }
            });
            prepThread.IsBackground = true;
            prepThread.Start();
        }

        if (splash != null)
        {
            splash.ShowSplash();
            Trace.Mark("splash shown");
        }

        if (!ready)
        {
            lock (prepGate)
            {
                while (!prepDone)
                {
                    System.Threading.Monitor.Wait(prepGate, 20);
                    if (splash != null) { try { splash.Pump(); } catch { } }
                }
            }
            if (prepError != null)
            {
                if (splash != null) { try { splash.CloseSplashNow(); } catch { } }
                try
                {
                    // 错误日志写进 temp，不往 exe 所在目录（可能是桌面 / 网盘同步目录）扔文件
                    string logDir = Path.Combine(Path.GetTempPath(), "LiteRec-launcher");
                    Directory.CreateDirectory(logDir);
                    File.AppendAllText(Path.Combine(logDir, "launcher-error.log"),
                        DateTime.Now.ToString("s") + " " + prepError.ToString() + Environment.NewLine);
                }
                catch { }
                MessageBox.Show("轻录 LiteRec 启动失败：" + prepError.Message, DisplayName, MessageBoxButtons.OK, MessageBoxIcon.Error);
                if (!persistent) TryDelete(root);
                return;
            }
        }

        try
        {
            // 非持久模式：把主进程的 Chromium 运行时目录（cache / profile / 日志）
            // 也塞进同一个根目录下，本进程等子进程退出后一次全删，不留碎片。
            bool hasRuntimeArg = false;
            for (int i = 0; i < passthrough.Count; i++)
            {
                if (passthrough[i].StartsWith("--lr-runtime=", StringComparison.OrdinalIgnoreCase)) hasRuntimeArg = true;
            }
            if (!persistent && !hasRuntimeArg) passthrough.Add("--lr-runtime=" + Path.Combine(root, "run"));

            ProcessStartInfo psi = new ProcessStartInfo(exePath);
            psi.WorkingDirectory = appDir;
            psi.UseShellExecute = false;
            // 有些开发环境（VS Code 集成终端、Electron 生态的脚本）会设置这两个变量，
            // 一旦被继承，LiteRec.exe 会退化成纯 Node 解释器并报 bad option。
            try { psi.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE"); } catch { }
            try { psi.EnvironmentVariables.Remove("ELECTRON_NO_ATTACH_CONSOLE"); } catch { }
            try { psi.EnvironmentVariables.Remove("NODE_OPTIONS"); } catch { }
            if (passthrough.Count > 0) psi.Arguments = JoinArgs(passthrough);
            SplashSetPhase(splash, "正在启动…");
            // Process.Start 要等系统把 215MB 的 LiteRec.exe 过一遍（首次 1.2 秒），
            // 放在主线程上会把启动画面的动画一起冻住。挪到独立线程，主线程继续泵消息。
            Process child = null;
            Exception spawnError = null;
            bool spawnDone = false;
            object spawnGate = new object();
            System.Threading.Thread spawnThread = new System.Threading.Thread(delegate()
            {
                try { child = Process.Start(psi); }
                catch (Exception ex) { lock (spawnGate) { spawnError = ex; } }
                finally { lock (spawnGate) { spawnDone = true; System.Threading.Monitor.PulseAll(spawnGate); } }
            });
            spawnThread.IsBackground = true;
            spawnThread.Start();
            lock (spawnGate)
            {
                while (!spawnDone)
                {
                    System.Threading.Monitor.Wait(spawnGate, 16);
                    if (splash != null) { try { splash.Pump(); } catch { } }
                }
            }
            if (spawnError != null) throw spawnError;
            Trace.Mark("electron spawned pid=" + (child == null ? 0 : child.Id));
            // 启动画面留到 Electron 的控制条真的画出来（或 12 秒超时），
            // 免得 splash 消失后留一段「桌面什么都没有」的空档。
            WaitForChildWindow(child, splash, 12000);
            Trace.Mark("child window shown or timeout");
            // 清理上一次异常退出留下的 300MB 孤儿目录。放到这里做，
            // 是因为它可能要删几百 MB，卡在启动路径上会让双击后多等半秒。
            SweepOrphanDirs();
            Trace.Mark("sweep orphan dirs done");
            if (!persistent)
            {
                // 常驻等待：LiteRec 一退出就把 300MB 临时程序目录删干净。
                // 代价是本进程陪着你到最后（约 15MB 内存，无窗口、不在任务栏）。
                if (child != null) child.WaitForExit();
                TryDelete(root);
            }
        }
        catch (Exception ex)
        {
            MessageBox.Show("无法启动 轻录 LiteRec：" + ex.Message, DisplayName, MessageBoxButtons.OK, MessageBoxIcon.Error);
            if (!persistent) TryDelete(root);
        }
    }

    /**
     * 挑一个真能写的临时目录。
     * 名字带时间戳而不是只用进程号：Windows 会回收 pid，上次残留的 LiteRec-app-<pid>
     * 可能还被旧进程的 ACL 或杀软锁着，直接复用会报「对路径的访问被拒绝」。
     */
    private static string PickRoot(out string report)
    {
        StringBuilder log = new StringBuilder();
        string stamp = DateTime.Now.ToString("yyyyMMddHHmmssfff");
        string pid = Process.GetCurrentProcess().Id.ToString();

        // 候选目录按「干净程度」排序：越靠前越符合零残留
        List<string> bases = new List<string>();
        try { string s = Path.GetTempPath(); if (s != null && s.Trim().Length > 0) bases.Add(s); } catch { }
        try { string s = Environment.GetEnvironmentVariable("TEMP"); if (s != null && s.Trim().Length > 0) bases.Add(s); } catch { }
        try { string s = Environment.GetEnvironmentVariable("TMP"); if (s != null && s.Trim().Length > 0) bases.Add(s); } catch { }
        try
        {
            string s = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (s != null && s.Trim().Length > 0) bases.Add(Path.Combine(s, "Temp"));
        }
        catch { }
        try
        {
            string s = Environment.GetEnvironmentVariable("USERPROFILE");
            if (s != null && s.Trim().Length > 0) bases.Add(Path.Combine(s, "AppData\\Local\\Temp"));
        }
        catch { }
        try
        {
            string s = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (s != null && s.Trim().Length > 0) bases.Add(Path.Combine(s, "LiteRec"));
        }
        catch { }
        try
        {
            string s = Environment.GetEnvironmentVariable("USERPROFILE");
            if (s != null && s.Trim().Length > 0) bases.Add(Path.Combine(s, "LiteRec"));
        }
        catch { }
        try
        {
            string s = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            if (s != null && s.Trim().Length > 0) bases.Add(s);
        }
        catch { }
        try
        {
            string s = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
            if (s != null && s.Trim().Length > 0) bases.Add(Path.Combine(s, "LiteRec"));
        }
        catch { }

        for (int i = 0; i < bases.Count; i++)
        {
            string b = bases[i];
            string cand = null;
            try
            {
                cand = Path.Combine(b, "LiteRec-app-" + pid + "-" + stamp);
                Directory.CreateDirectory(cand);
                // 光能建目录不够：有的 ACL 允许 CreateDirectory 却拒绝建文件
                string probe = Path.Combine(cand, "probe.txt");
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
                report = log.ToString();
                return cand;
            }
            catch (Exception ex)
            {
                log.AppendLine("× " + b + "  ->  " + ex.GetType().Name + ": " + ex.Message);
                if (cand != null) { try { Directory.Delete(cand, true); } catch { } }
            }
        }
        report = log.Length == 0 ? "（没有可用的候选路径）" : log.ToString();
        return null;
    }

    /** 清掉上次异常退出遗留的 %TEMP%\LiteRec-app-<pid>；pid 还活着说明那是一个正在运行的实例，跳过 */
    private static void SweepOrphanDirs()
    {
        try
        {
            string[] dirs = Directory.GetDirectories(Path.GetTempPath(), "LiteRec-app-*");
            // 兼容 0.3.2 及更早版本留下的 QR-app-* 残留
            string[] legacy = Directory.GetDirectories(Path.GetTempPath(), "QR-app-*");
            if (legacy.Length > 0)
            {
                string[] all = new string[dirs.Length + legacy.Length];
                dirs.CopyTo(all, 0);
                legacy.CopyTo(all, dirs.Length);
                dirs = all;
            }
            for (int i = 0; i < dirs.Length; i++)
            {
                string name = Path.GetFileName(dirs[i]);
                // 两种命名：LiteRec-app-<pid> 与 LiteRec-app-<pid>-<时间戳>
                string[] parts = name.Split('-');
                if (parts.Length < 3) continue;
                int pid;
                if (!int.TryParse(parts[2], out pid)) continue;
                if (pid == Process.GetCurrentProcess().Id) continue;
                bool alive = false;
                try
                {
                    Process other = Process.GetProcessById(pid);
                    alive = other != null && !other.HasExited;
                }
                catch { alive = false; }
                if (alive) continue;
                for (int k = 0; k < 5; k++)
                {
                    try { Directory.Delete(dirs[i], true); break; }
                    catch { System.Threading.Thread.Sleep(100); }
                }
            }
        }
        catch { }
    }

    /** Electron 的 GPU / 网络子进程有时比主进程晚几十毫秒退出，多试几次 */
    // 不能用 Environment.OSVersion：exe 没有 manifest 声明 supportedOS 时，
    // Windows 会把 GetVersionEx 兼容成 6.2（Win8），Win11 上也会误判。
    // 注册表里的 CurrentMajorVersionNumber 只有 Win10 起才存在，正好当判据。
    private static void OsVersion(out int major, out int build)
    {
        const string key = @"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion";
        object m = Registry.GetValue(key, "CurrentMajorVersionNumber", null);
        object b = Registry.GetValue(key, "CurrentBuildNumber", null);
        major = (m is int) ? (int)m : 0;
        build = 0;
        if (b is string) int.TryParse((string)b, out build);
    }

    // Windows 10 是 10.0.10240；录制控制条要用的 WDA_EXCLUDEFROMCAPTURE 要 2004(19041)。
    private static bool OsSupported(out string note)
    {
        note = null;
        int major, build;
        OsVersion(out major, out build);
        if (major < 10)
        {
            note = "程序内核基于 Chromium，2023 年起已放弃 Windows 7 / 8 / 8.1。\n" +
                   "在这类系统上它无法运行，换成 Windows 10 或 11 的机器即可。";
            return false;
        }
        if (build > 0 && build < 19041)
        {
            // 能跑，但「录制时不把控制条录进画面」这个特性会退化，先告知。
            note = "当前是 Windows 10 的早期版本（Build " + build + "）。\n" +
                   "程序可以运行，但录制时控制条会以黑块形式出现在画面里。\n" +
                   "升级到 Windows 10 2004（Build 19041）或更新版本即可解决。";
            MessageBox.Show(DisplayName + " 提示\n\n" + note, DisplayName,
                MessageBoxButtons.OK, MessageBoxIcon.Information);
            note = null;
        }
        return true;
    }

    /// <summary>
    /// 多线程展开 payload。串行解 302MB 要 2.5 秒，时间几乎全花在 deflate 解码的 CPU 上；
    /// LiteRec.exe 一个人 215MB，deflate 流是顺序的没法拆，但另外 20 个小文件可以分给
    /// 其它线程同时解，把「等 CPU」和「等磁盘」叠起来。
    /// </summary>
    /// <summary>
    /// 每次调用都返回一个全新的内嵌 payload 流。csc /resource 嵌入的资源是未压缩的
    /// PE 段，GetManifestResourceStream 返回 UnmanagedMemoryStream，可 Seek、可并发，
    /// 每个解压线程各持一个，互不干扰。
    /// </summary>
    private static Stream OpenPayload()
    {
        Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(PayloadName);
        if (s == null) throw new InvalidOperationException("安装包内容缺失");
        return s;
    }

    private static int UnzipPayload(string appDir, SplashForm splash)
    {
        Trace.Mark("unzip start");

        // 第一遍只读中央目录：拿名字和体积，用来分配线程与算进度。
        // 不把 246MB 的 payload 预读成 byte[]：每个线程各自 OpenPayload() 拿一个
        // 独立的 UnmanagedMemoryStream（直接映射 PE 里那段资源，按需从文件缓存取页），
        // 省掉一次 246MB 整块拷贝，也省掉一块同样大的托管堆（不再有 LOH 压力）。
        List<string> names = new List<string>();
        List<long> sizes = new List<long>();
        long totalBytes = 0;
        using (Stream probe = OpenPayload())
        {
            using (ZipArchive a = new ZipArchive(probe, ZipArchiveMode.Read))
            {
                foreach (ZipArchiveEntry e in a.Entries)
                {
                    if (e.FullName.EndsWith("/", StringComparison.Ordinal)) continue;
                    names.Add(e.FullName);
                    sizes.Add(e.Length);
                    totalBytes += e.Length;
                }
            }
        }
        if (totalBytes <= 0) totalBytes = 1;
        Trace.Mark("payload scanned " + names.Count + " files " + (totalBytes / 1048576) + "MB");

        int workers = Environment.ProcessorCount;
        if (workers > 4) workers = 4;
        if (workers > names.Count) workers = names.Count;
        if (workers < 1) workers = 1;

        // 大文件优先做贪心装箱：LiteRec.exe 独占一个线程，其余小文件平摊给别的线程
        List<int> order = new List<int>();
        for (int i = 0; i < names.Count; i++) order.Add(i);
        order.Sort(delegate(int x, int y) { return sizes[y].CompareTo(sizes[x]); });
        List<int>[] buckets = new List<int>[workers];
        long[] load = new long[workers];
        for (int w = 0; w < workers; w++) buckets[w] = new List<int>();
        for (int k = 0; k < order.Count; k++)
        {
            int idx = order[k];
            int pick = 0;
            for (int w = 1; w < workers; w++) if (load[w] < load[pick]) pick = w;
            buckets[pick].Add(idx);
            load[pick] += sizes[idx];
        }

        long[] done = new long[1];
        int[] fails = new int[1];
        object gate = new object();
        int remaining = workers;
        string appRoot = Path.GetFullPath(appDir);

        for (int w = 0; w < workers; w++)
        {
            int which = w;
            System.Threading.Thread t = new System.Threading.Thread(delegate()
            {
                try
                {
                    using (Stream ps = OpenPayload())
                    {
                        using (ZipArchive a = new ZipArchive(ps, ZipArchiveMode.Read))
                        {
                            foreach (int idx in buckets[which])
                            {
                                string name = names[idx];
                                string target = Path.GetFullPath(Path.Combine(appRoot, name));
                                if (!target.StartsWith(appRoot, StringComparison.OrdinalIgnoreCase)) continue;
                                string parent = Path.GetDirectoryName(target);
                                if (parent != null && parent.Length > 0)
                                {
                                    try { Directory.CreateDirectory(parent); } catch { }
                                }
                                ZipArchiveEntry entry = a.GetEntry(name);
                                if (entry == null) continue;
                                // 杀软实时扫描会短暂锁住刚写出的 dll/exe，失败就等一下再来
                                int attempt = 0;
                                while (true)
                                {
                                    try { entry.ExtractToFile(target, true); break; }
                                    catch (Exception)
                                    {
                                        attempt++;
                                        if (attempt >= 4)
                                        {
                                            System.Threading.Interlocked.Increment(ref fails[0]);
                                            break;
                                        }
                                        System.Threading.Thread.Sleep(150);
                                    }
                                }
                                long d = System.Threading.Interlocked.Add(ref done[0], sizes[idx]);
                                long pct = d * 100 / totalBytes;
                                if (pct > 100) pct = 100;
                                SplashSetProgress(splash, (double)d / totalBytes, "正在展开运行环境 " + pct + "%");
                            }
                        }
                    }
                }
                catch (Exception)
                {
                    System.Threading.Interlocked.Increment(ref fails[0]);
                }
                finally
                {
                    lock (gate) { remaining--; System.Threading.Monitor.Pulse(gate); }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        // 主线程不能干等：进度条要靠 DoEvents 才能刷出来
        lock (gate)
        {
            while (remaining > 0)
            {
                System.Threading.Monitor.Wait(gate, 60);
                if (splash != null) { try { splash.Pump(); } catch { } }
            }
        }
        Trace.Mark("unzip done");
        return fails[0];
    }

    private static void TryDelete(string dir)
    {
        for (int i = 0; i < 20; i++)
        {
            try
            {
                if (!Directory.Exists(dir)) return;
                Directory.Delete(dir, true);
                return;
            }
            catch
            {
                System.Threading.Thread.Sleep(150);
            }
        }
    }

    /** 参数里可能带空格（比如 --lr-data-dir=D:\my videos），按命令行规则加引号 */
    private static string JoinArgs(List<string> args)
    {
        System.Text.StringBuilder sb = new System.Text.StringBuilder();
        for (int i = 0; i < args.Count; i++)
        {
            if (i > 0) sb.Append(' ');
            string a = args[i];
            if (a.IndexOf(' ') >= 0 || a.IndexOf('\t') >= 0)
            {
                sb.Append('"').Append(a.Replace("\"", "\\\"")).Append('"');
            }
            else
            {
                sb.Append(a);
            }
        }
        return sb.ToString();
    }

    private static void SplashSetPhase(SplashForm s, string text)
    {
        if (s == null) return;
        try { s.SetPhase(text); } catch { }
    }

    private static void SplashSetProgress(SplashForm s, double pct, string text)
    {
        if (s == null) return;
        try { s.SetProgress(pct, text); } catch { }
    }

    // ---- 等 Electron 控制条窗口出现 ----
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lparam);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);
    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lparam);
    private static bool _foundWindow;
    private static uint _targetPid;

    private static bool HasVisibleWindow(int pid)
    {
        _targetPid = (uint)pid;
        _foundWindow = false;
        try
        {
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                uint p;
                GetWindowThreadProcessId(h, out p);
                if (p == _targetPid && IsWindowVisible(h))
                {
                    _foundWindow = true;
                    return false;
                }
                return true;
            }, IntPtr.Zero);
        }
        catch { return false; }
        return _foundWindow;
    }

    /** 启动画面留到控制条真的画出来再消失；子进程起不来就按超时收场，不永远挡着 */
    private static void WaitForChildWindow(Process child, SplashForm splash, int timeoutMs)
    {
        if (splash == null) return;
        int pid = 0;
        try { if (child != null) pid = child.Id; } catch { }
        int waited = 0;
        while (waited < timeoutMs)
        {
            if (pid != 0 && HasVisibleWindow(pid)) break;
            try { splash.Pump(); } catch { }
            System.Threading.Thread.Sleep(60);
            waited += 60;
        }
        try { splash.CloseSplashNow(); } catch { }
    }
}

/// <summary>
/// 启动画面：圆角卡片 + 真实进度条。自己画而不是堆 Label，
/// 一是能做出淡入和渐变，二是能在解压过程中边写边刷新，不会变成「卡死的白窗口」。
/// </summary>
internal sealed class SplashForm : Form
{
    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateRoundRectRgn(int l, int t, int r, int b, int w, int h);

    /// <summary>Win10 1607+ 才有；拿系统的缩放 DPI（96/120/144/192…）</summary>
    [DllImport("user32.dll")]
    private static extern uint GetDpiForSystem();

    private const int Radius = 18;
    private const int Pad = 26;
    private readonly Bitmap _icon;
    private readonly string _versionText;
    private readonly Font _titleFont = new Font("Microsoft YaHei UI", 16F, FontStyle.Bold);
    private readonly Font _subFont = new Font("Microsoft YaHei UI", 9F);
    private readonly Font _phaseFont = new Font("Microsoft YaHei UI", 8.5F);
    private readonly Font _verFont = new Font("Consolas", 8.5F);
    private readonly Timer _fade;
    /// <summary>真实缩放比（96DPI=1，200%=2）。设计尺寸 448×176 全部乘它。</summary>
    private readonly float _s;
    private double _pct = 0.03;
    private string _phase;
    private bool _closing;
    private bool _firstPaint;

    public SplashForm(bool persistent, string version, string displayName)
    {
        // 取真实缩放比：优先 GetDpiForSystem（不受 WinForms 自身虚拟化影响），
        // 拿不到再退回 Graphics.DpiX。只放大坐标和尺寸，字号交给 GDI+ 按 DPI 自己算。
        float dpi = 0F;
        try { dpi = GetDpiForSystem(); } catch { }
        if (dpi <= 0F) { try { using (Graphics probe = CreateGraphics()) dpi = probe.DpiX; } catch { } }
        _s = dpi > 0F ? dpi / 96F : 1F;
        if (_s < 1F) _s = 1F;
        // 关掉 WinForms 自己的 AutoScale：它按 96 DPI 基准算会跟我们的 _s 打架，
        // 之前 200% 下启动画面只有 224×88（设计值的一半）就是这么来的。
        AutoScaleMode = AutoScaleMode.None;
        _versionText = version;
        _phase = persistent ? "正在准备运行环境…" : "正在展开运行环境…";
        Text = displayName;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size((int)Math.Round(448 * _s), (int)Math.Round(176 * _s));
        BackColor = Color.FromArgb(22, 25, 31);
        Opacity = 0.06;
        SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint, true);
        try
        {
            int r = (int)Math.Round(Radius * _s);
            Region = System.Drawing.Region.FromHrgn(CreateRoundRectRgn(0, 0, Width + 1, Height + 1, r, r));
        }
        catch { }
        _icon = LoadIcon();
        _fade = new Timer();
        _fade.Interval = 16;
        _fade.Tick += delegate
        {
            double o = Opacity + 0.16;
            if (o >= 1.0) { Opacity = 1.0; _fade.Stop(); }
            else Opacity = o;
        };
        _fade.Start();
    }

    /// <summary>
    /// 取图标资源。
    ///
    /// 我们的 icon.ico 里每一档都是 PNG 压缩的（Electron / 现代工具默认这么生成），
    /// 而 System.Drawing.Icon 只会解老的 BMP 条目，遇到 PNG 条目直接抛异常 ——
    /// 所以以前启动画面上图标那块是空的。这里手动翻 ICO 目录，把最大的 PNG 条目
    /// 交给 Image.FromStream 解；老式 ico 再退回 Icon 那条路。
    /// </summary>
    private static Bitmap LoadIcon()
    {
        try
        {
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("appicon"))
            {
                if (s == null) return null;
                using (MemoryStream ms = new MemoryStream())
                {
                    s.CopyTo(ms);
                    byte[] d = ms.ToArray();
                    if (d.Length > 6)
                    {
                        int n = BitConverter.ToUInt16(d, 4);
                        int bestOff = -1, bestW = 0;
                        for (int i = 0; i < n; i++)
                        {
                            int o = 6 + i * 16;
                            if (o + 16 > d.Length) break;
                            int w = d[o] == 0 ? 256 : d[o];
                            int len = BitConverter.ToInt32(d, o + 8);
                            int off = BitConverter.ToInt32(d, o + 12);
                            if (off <= 0 || len <= 8 || off + len > d.Length) continue;
                            bool png = d[off] == 0x89 && d[off + 1] == 0x50 && d[off + 2] == 0x4E;
                            if (png && w >= bestW) { bestW = w; bestOff = off; }
                        }
                        if (bestOff > 0)
                        {
                            using (MemoryStream pm = new MemoryStream(d, bestOff, d.Length - bestOff))
                            using (Image img = Image.FromStream(pm))
                                return new Bitmap(img);
                        }
                    }
                }
            }
        }
        catch { }
        // 老式（BMP 条目）ico 走这条路
        try
        {
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("appicon"))
                if (s != null) using (Icon ico = new Icon(s, 128, 128)) return ico.ToBitmap();
        }
        catch { }
        return null;
    }

    public void ShowSplash()
    {
        try { Show(); } catch { }
        try { Refresh(); Application.DoEvents(); } catch { }
    }

    public void SetPhase(string text)
    {
        if (_closing) return;
        // 解压线程会直接调进来，界面必须在自己的线程上动
        if (InvokeRequired)
        {
            try { BeginInvoke((MethodInvoker)delegate { SetPhase(text); }); } catch { }
            return;
        }
        if (text != null) _phase = text;
        Pump();
    }

    public void SetProgress(double pct, string text)
    {
        if (_closing) return;
        if (InvokeRequired)
        {
            try { BeginInvoke((MethodInvoker)delegate { SetProgress(pct, text); }); } catch { }
            return;
        }
        if (pct < 0) pct = 0;
        if (pct > 1) pct = 1;
        _pct = pct;
        if (text != null) _phase = text;
        Pump();
    }

    /** 解压循环里没有消息泵，靠 DoEvents 让进度条动起来 */
    public void Pump()
    {
        if (_closing) return;
        try { Refresh(); Application.DoEvents(); } catch { }
    }

    public void CloseSplashNow()
    {
        if (_closing) return;
        _closing = true;
        try { _fade.Stop(); } catch { }
        try { Close(); } catch { }
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        if (!_firstPaint) { _firstPaint = true; Trace.Mark("splash first paint"); }
        Graphics g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        int w = ClientSize.Width;
        int h = ClientSize.Height;
        // 所有硬编码坐标都是按 448×176 写的逻辑像素，这里统一乘缩放比；
        // 字号不乘 —— GDI+ 已经按真实 DPI 把 16pt 算成 42px 了，再乘就超了。
        float k = _s;

        using (SolidBrush bg = new SolidBrush(Color.FromArgb(22, 25, 31)))
            g.FillRectangle(bg, ClientRectangle);
        using (Pen border = new Pen(Color.FromArgb(48, 54, 66)))
        using (GraphicsPath edge = Round(new RectangleF(0.5F, 0.5F, w - 1F, h - 1F), Radius * k))
            g.DrawPath(border, edge);

        Rectangle irect = new Rectangle((int)Math.Round(Pad * k), (int)Math.Round(30 * k),
            (int)Math.Round(46 * k), (int)Math.Round(46 * k));
        if (_icon != null)
        {
            g.DrawImage(_icon, irect);
        }
        else
        {
            // 图标资源读不出来时的兜底：圆角蓝块 + 白点，跟托盘图标一个语汇，别留一块空白
            using (GraphicsPath ip = Round(irect, 10F * k))
            using (LinearGradientBrush ib = new LinearGradientBrush(irect,
                Color.FromArgb(79, 140, 255), Color.FromArgb(41, 96, 224), 90F))
                g.FillPath(ib, ip);
            float dd = 18F * k;
            using (SolidBrush dot = new SolidBrush(Color.White))
                g.FillEllipse(dot, irect.X + (irect.Width - dd) / 2F, irect.Y + (irect.Height - dd) / 2F, dd, dd);
        }

        using (SolidBrush fg = new SolidBrush(Color.FromArgb(240, 243, 249)))
            g.DrawString("轻录 LiteRec", _titleFont, fg, (Pad + 58) * k, 30 * k);
        using (SolidBrush sub = new SolidBrush(Color.FromArgb(136, 145, 163)))
            g.DrawString("免安装录屏 · 不在这台电脑留文件", _subFont, sub, (Pad + 59) * k, 63 * k);

        RectangleF track = new RectangleF(Pad * k, 120 * k, w - Pad * 2 * k, 4 * k);
        using (SolidBrush tb = new SolidBrush(Color.FromArgb(38, 43, 54)))
        using (GraphicsPath tp = Round(track, 2))
            g.FillPath(tb, tp);

        double p = _pct < 0.02 ? 0.02 : _pct;
        float fw = (float)(track.Width * p);
        if (fw < 6F * k) fw = 6F * k;
        RectangleF fill = new RectangleF(track.X, track.Y, fw, track.Height);
        using (LinearGradientBrush gb = new LinearGradientBrush(track, Color.FromArgb(79, 140, 255), Color.FromArgb(122, 184, 255), 0F))
        using (GraphicsPath fp = Round(fill, 2))
            g.FillPath(gb, fp);

        using (SolidBrush ph = new SolidBrush(Color.FromArgb(122, 132, 150)))
            g.DrawString(_phase, _phaseFont, ph, Pad * k, 132 * k);
        using (SolidBrush vb = new SolidBrush(Color.FromArgb(84, 92, 107)))
        {
            string v = "v" + _versionText;
            SizeF vs = g.MeasureString(v, _verFont);
            g.DrawString(v, _verFont, vb, w - Pad * k - vs.Width, 132 * k);
        }
    }

    private static GraphicsPath Round(RectangleF r, float radius)
    {
        GraphicsPath p = new GraphicsPath();
        float d = radius * 2F;
        p.AddArc(r.X, r.Y, d, d, 180F, 90F);
        p.AddArc(r.Right - d, r.Y, d, d, 270F, 90F);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0F, 90F);
        p.AddArc(r.X, r.Bottom - d, d, d, 90F, 90F);
        p.CloseFigure();
        return p;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            try { _fade.Stop(); _fade.Dispose(); } catch { }
            try { if (_icon != null) _icon.Dispose(); } catch { }
            try { _titleFont.Dispose(); } catch { }
            try { _subFont.Dispose(); } catch { }
            try { _phaseFont.Dispose(); } catch { }
            try { _verFont.Dispose(); } catch { }
        }
        base.Dispose(disposing);
    }
}

/// <summary>
/// 启动打点：只有命令行带 --lr-boot-trace 时才写 %TEMP%\LiteRec-launcher\boot-trace.log。
/// 平时一个字节都不落盘，符合「不留文件」的定位。
/// </summary>
internal static class Trace
{
    // 零点取进程启动时刻，而不是第一次 Mark 的时刻——否则 CLR 加载、JIT、WinForms
    // 程序集加载这些"启动税"全都不在账上，看不出真正的双击→窗口耗时。
    private static readonly DateTime T0 = ProcessStartTime();
    private static readonly bool Enabled = HasFlag("--lr-boot-trace");

    private static DateTime ProcessStartTime()
    {
        try { return Process.GetCurrentProcess().StartTime; }
        catch { return DateTime.Now; }
    }
    private static readonly object Sync = new object();

    private static bool HasFlag(string flag)
    {
        try
        {
            string[] argv = Environment.GetCommandLineArgs();
            for (int i = 0; i < argv.Length; i++)
            {
                if (argv[i] == flag) return true;
            }
        }
        catch { }
        return false;
    }

    public static void Mark(string what)
    {
        if (!Enabled) return;
        try
        {
            lock (Sync)
            {
                string dir = Path.Combine(Path.GetTempPath(), "LiteRec-launcher");
                Directory.CreateDirectory(dir);
                double ms = (DateTime.Now - T0).TotalMilliseconds;
                File.AppendAllText(Path.Combine(dir, "boot-trace.log"),
                    DateTime.Now.ToString("HH:mm:ss.fff") + " +" + ms.ToString("0") + "ms " + what + Environment.NewLine);
            }
        }
        catch { }
    }
}