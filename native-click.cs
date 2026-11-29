using System;
using System.Threading;
using System.Runtime.InteropServices;

internal static class NativeClick
{
    [DllImport("user32.dll")]
    internal static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDPIAware();

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    private const uint MOUSEEVENTF_RIGHTUP = 0x0010;

    private static void LeftDown() { mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero); }
    private static void LeftUp() { mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero); }
    private static void RightDown() { mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, UIntPtr.Zero); }
    private static void RightUp() { mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, UIntPtr.Zero); }

    private static void ClickLeft()
    {
        LeftDown();
        Thread.Sleep(10);
        LeftUp();
    }

    private static void ClickRight()
    {
        RightDown();
        Thread.Sleep(10);
        RightUp();
    }

    private static void ClickDouble()
    {
        ClickLeft();
        Thread.Sleep(60);
        ClickLeft();
    }

    // 关闭 DPI 虚拟化：否则 125%/150% 缩放下 SetCursorPos 的坐标会被系统换算，导致落点偏移。
    private static void EnableDpiAwareness()
    {
        try
        {
            // -4 = DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2（Windows 10 1607+）
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        }
        catch (Exception) { /* 旧系统没有该 API */ }
        try { SetProcessDPIAware(); } catch (Exception) { /* ignore */ }
    }

    private static int Main(string[] args)
    {
        try
        {
            EnableDpiAwareness();

            string action = (args != null && args.Length > 0 && args[0] != null)
                ? args[0].Trim().ToLowerInvariant()
                : "";

            // 可选坐标：native-click.exe <action> <x> <y>，先在 exe 内移动再点击，避免页面等待。
            bool hasTarget = false;
            int targetX = 0;
            int targetY = 0;
            if (args != null && args.Length >= 3)
            {
                if (!int.TryParse(args[1], out targetX) || !int.TryParse(args[2], out targetY))
                {
                    Console.Error.WriteLine("invalid coordinates");
                    return 1;
                }
                hasTarget = true;
            }

            // 诊断用：移动后读回光标位置并还原，不产生点击
            if (action == "probe")
            {
                if (!hasTarget)
                {
                    Console.Error.WriteLine("probe requires x y");
                    return 1;
                }
                POINT before;
                GetCursorPos(out before);
                if (!SetCursorPos(targetX, targetY))
                {
                    Console.Error.WriteLine("SetCursorPos failed");
                    return 3;
                }
                POINT after;
                GetCursorPos(out after);
                Console.Out.WriteLine("before=" + before.X + "," + before.Y + " after=" + after.X + "," + after.Y);
                Console.Out.Flush();
                SetCursorPos(before.X, before.Y);
                return 0;
            }

            if (hasTarget && !SetCursorPos(targetX, targetY))
            {
                Console.Error.WriteLine("SetCursorPos failed");
                return 3;
            }

            switch (action)
            {
                case "left":
                    ClickLeft();
                    return 0;
                case "right":
                    ClickRight();
                    return 0;
                case "double":
                    ClickDouble();
                    return 0;
                case "ping":
                    Console.Out.WriteLine("ok");
                    Console.Out.Flush();
                    return 0;
                case "move":
                    // 诊断用：仅移动（坐标已在上面应用），不点击
                    return 0;
                default:
                    Console.Error.WriteLine("unknown action: " + action);
                    return 1;
            }
        }
        catch (Exception err)
        {
            Console.Error.WriteLine(err == null ? "unknown error" : err.ToString());
            return 2;
        }
    }
}
