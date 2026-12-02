# native-click.ps1
# Auditable native click helper (plain text, shipped with the plugin).
#
# What it does, and nothing else:
#   - Makes this process DPI-aware (so SetCursorPos uses true physical pixels).
#   - Moves the cursor to (x, y) with SetCursorPos when coordinates are given.
#     This does NOT rely on uTools' simulateMouseMove, whose landing spot can
#     differ from a native SetCursorPos and is the source of the click offset.
#   - Fires the requested button click at the current cursor position via
#     user32 mouse_event.
#
# Two modes:
#   One-shot:  powershell -File native-click.ps1 <left|right|double> [x y]
#   Resident:  powershell -File native-click.ps1 -Mode serve
#              reads lines "action x y" / "ping" / "quit" from stdin, prints
#              "ready" once after startup then "ok" per command. The PowerShell
#              + Add-Type cold start (~3s) is paid once; later commands are
#              fast.
#
# Exit code 0 = ok.

param(
  [string]$Action = 'left',
  [string]$X = '',
  [string]$Y = '',
  [string]$Mode = 'onshot'
)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class TapKeyMouse {
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")]
  public static extern bool SetProcessDPIAware();
}
'@

$LEFTDOWN  = 0x0002
$LEFTUP    = 0x0004
$RIGHTDOWN = 0x0008
$RIGHTUP   = 0x0010
$ZERO      = [UIntPtr]::Zero

# DPI-aware so SetCursorPos coordinates are real physical pixels under 125%/150%
# scaling. -4 = PER_MONITOR_AWARE_V2 (Windows 10 1607+); older systems fall back.
if (-not [TapKeyMouse]::SetProcessDpiAwarenessContext([IntPtr](-4))) {
  [void][TapKeyMouse]::SetProcessDPIAware()
}

function Click-Left {
  [TapKeyMouse]::mouse_event($LEFTDOWN, 0, 0, 0, $ZERO)
  Start-Sleep -Milliseconds 10
  [TapKeyMouse]::mouse_event($LEFTUP, 0, 0, 0, $ZERO)
}

function Do-Click($action, $x, $y) {
  if ($x -match '^-?\d+$' -and $y -match '^-?\d+$') {
    [void][TapKeyMouse]::SetCursorPos([int]$x, [int]$y)
  }
  switch ($action) {
    'right' {
      [TapKeyMouse]::mouse_event($RIGHTDOWN, 0, 0, 0, $ZERO)
      Start-Sleep -Milliseconds 10
      [TapKeyMouse]::mouse_event($RIGHTUP, 0, 0, 0, $ZERO)
    }
    'double' {
      Click-Left
      Start-Sleep -Milliseconds 60
      Click-Left
    }
    default {
      Click-Left
    }
  }
}

if ($Mode -eq 'serve') {
  Write-Output 'ready'
  [Console]::Out.Flush()
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if ($line -eq '') { continue }
    $arr = $line -split '\s+'
    $cmd = $arr[0].ToLower()
    if ($cmd -eq 'quit') { break }
    elseif ($cmd -eq 'ping') {
      Write-Output 'ok'
      [Console]::Out.Flush()
      continue
    }
    $cx = if ($arr.Count -ge 2) { $arr[1] } else { '' }
    $cy = if ($arr.Count -ge 3) { $arr[2] } else { '' }
    Do-Click $cmd $cx $cy
    Write-Output 'ok'
    [Console]::Out.Flush()
  }
}
else {
  Do-Click $Action $X $Y
}

exit 0
