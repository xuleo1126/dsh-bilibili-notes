param([string]$OutFile)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class ForegroundWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
"@
$result = [ordered]@{ ok = $false; supported = $false; proc = ''; title = ''; url = ''; error = '' }
try {
  $h = [ForegroundWin]::GetForegroundWindow()
  [uint32]$procId = 0
  [void][ForegroundWin]::GetWindowThreadProcessId($h, [ref]$procId)
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  $proc = if ($p) { [string]$p.ProcessName } else { '' }
  $result.proc = $proc
  $result.title = if ($p) { [string]$p.MainWindowTitle } else { '' }
  $supportedProcs = @(
    'chrome','msedge','edge','chromium','brave','vivaldi','opera','firefox','librewolf','waterfox','yandex','iexplore',
    '360chrome','360chromex','360se','360browser','qqbrowser','sogouexplorer','maxthon','ucbrowser','quark','夸克'
  )
  if ($supportedProcs -contains $proc.ToLowerInvariant()) {
    $result.supported = $true
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
    $editCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
    $edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
    $found = ''
    foreach ($e in $edits) {
      try {
        $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        $v = [string]$vp.Current.Value
        if ($v -match '^(?:https?://)?(?:www\.|m\.)?bilibili\.com/video/BV') { $found = $v; break }
      } catch {}
    }
    if (-not $found) {
      foreach ($e in $edits) {
        try {
          $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
          $v = [string]$vp.Current.Value
          if ($v -match 'bilibili\.com/video/BV') { $found = $v; break }
        } catch {}
      }
    }
    if ($found -ne '') {
      if ($found -notmatch '^https?://') { $found = 'https://' + $found.TrimStart('/') }
      $result.url = $found
    }
    $result.ok = $true
  }
} catch { $result.error = $_.Exception.Message }
$json = $result | ConvertTo-Json -Compress
[System.IO.File]::WriteAllText($OutFile, $json, (New-Object System.Text.UTF8Encoding($false)))
