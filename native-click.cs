using System;
using System.Threading;
using System.Runtime.InteropServices;

internal static class NativeClick
{
    [DllImport("user32.dll")]
    internal static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);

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

    private static int Main(string[] args)
    {
        try
        {
            string action = (args != null && args.Length > 0 && args[0] != null)
                ? args[0].Trim().ToLowerInvariant()
                : "";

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
