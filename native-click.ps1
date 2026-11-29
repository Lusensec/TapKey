$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class TapKeyNativeClick
{
    [DllImport("user32.dll", SetLastError = true)]
    public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);

    public const uint LEFTDOWN = 0x0002;
    public const uint LEFTUP = 0x0004;
    public const uint RIGHTDOWN = 0x0008;
    public const uint RIGHTUP = 0x0010;
}
'@

function Invoke-LeftClick {
    [TapKeyNativeClick]::mouse_event([TapKeyNativeClick]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
    [TapKeyNativeClick]::mouse_event([TapKeyNativeClick]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
}

function Invoke-RightClick {
    [TapKeyNativeClick]::mouse_event([TapKeyNativeClick]::RIGHTDOWN, 0, 0, 0, [UIntPtr]::Zero)
    [TapKeyNativeClick]::mouse_event([TapKeyNativeClick]::RIGHTUP, 0, 0, 0, [UIntPtr]::Zero)
}

function Invoke-DoubleClick {
    Invoke-LeftClick
    Start-Sleep -Milliseconds 60
    Invoke-LeftClick
}

[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }

    $cmd = $line.Trim().ToLowerInvariant()

    try {
        switch ($cmd) {
            'left' {
                Invoke-LeftClick
                [Console]::Out.WriteLine('ok')
            }
            'right' {
                Invoke-RightClick
                [Console]::Out.WriteLine('ok')
            }
            'double' {
                Invoke-DoubleClick
                [Console]::Out.WriteLine('ok')
            }
            'ping' {
                [Console]::Out.WriteLine('ok')
            }
            'quit' {
                [Console]::Out.WriteLine('ok')
                [Console]::Out.Flush()
                exit 0
            }
            default {
                [Console]::Out.WriteLine('err')
            }
        }
    } catch {
        [Console]::Out.WriteLine('err')
    }

    [Console]::Out.Flush()
}
