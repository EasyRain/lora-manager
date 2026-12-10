using System.Diagnostics;
using System.Runtime.InteropServices;

namespace PromptNotebook;

static class Program
{
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);

    // 单实例：多开只会抢同一个 data 目录（词表更新撞文件就是这么来的）
    static Mutex? _single;

    static bool TryActivateExisting()
    {
        var self = Path.GetFileNameWithoutExtension(Environment.ProcessPath ?? "");
        if (string.IsNullOrEmpty(self)) return false;
        foreach (var p in Process.GetProcessesByName(self))
        {
            if (p.Id == Environment.ProcessId) continue;
            if (p.MainWindowHandle == IntPtr.Zero) continue;
            ShowWindow(p.MainWindowHandle, 9);         // SW_RESTORE
            SetForegroundWindow(p.MainWindowHandle);
            return true;
        }
        return false;
    }

    [STAThread]
    static void Main(string[] args)
    {
        bool allowMulti = args.Any((a) => a == "--multi");
        if (!allowMulti)
        {
            _single = new Mutex(true, @"Local\LoRA-Manager-Single-Instance", out var isNew);
            if (!isNew)
            {
                TryActivateExisting();
                return;                                  // 已有实例：把窗口提到前面后退出
            }
        }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try { Application.SetHighDpiMode(HighDpiMode.PerMonitorV2); } catch { }

        if (!Directory.Exists(Api.WebDir))
        {
            MessageBox.Show(
                "找不到 web 文件夹。\n\nexe 必须和 web、data 放在同一个目录里，不要单独拷贝 exe。\n\n" + Api.WebDir,
                "提示词记事本", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        Log.Write("==== start ====");
        Api.EnsureDirs();

        int port = Api.FreePort();
        for (int i = 0; i < args.Length - 1; i++)
            if (args[i] == "--port" && int.TryParse(args[i + 1], out var p) && p > 0) port = p;

        var app = Api.Build(port);
        try
        {
            app.StartAsync().GetAwaiter().GetResult();
        }
        catch (Exception e)
        {
            Log.Write("Kestrel 启动失败: " + e);
            MessageBox.Show("本地服务启动失败：\n" + e.Message, "提示词记事本",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        try
        {
            Application.Run(new MainForm($"http://127.0.0.1:{port}/"));
        }
        finally
        {
            Log.Write("---- exit ----");
            try { app.StopAsync().GetAwaiter().GetResult(); } catch { }
        }
    }
}
