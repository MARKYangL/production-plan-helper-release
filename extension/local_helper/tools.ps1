# 另外的工具：看蒙泰批量排版工具装没装、打开它；没装就下载它自己的安装文件并打开。由 host.ps1 调用。
# 只认下面写死的这一个地址，插件传不进别的网址。不需要管理员权限，不改浏览器和 Windows 的任何设置。
param([string]$Action = "status")          # status 只看 / open 打开，没装就先装
$ErrorActionPreference = "Stop"
$ToolName = "蒙泰批量排版"
$Installer = "安装蒙泰批量排版.bat"
$InstallerUrl = "https://raw.githubusercontent.com/MARKYangL/mengtai-batch-layout/main/" + [Uri]::EscapeDataString($Installer)
if ($env:HY_TOOLS_TEST) { $InstallerUrl = $env:HY_TOOLS_TEST + "/layout.bat" }     # 只给自动测试用

# 工具自己记下的位置、桌面和任务栏上的图标、安装文件默认放的位置
function Find-Tool {
  $dirs = @()
  try { $dirs += [IO.File]::ReadAllText((Join-Path (Join-Path $env:APPDATA "mengtai_batch") "install_dir.txt")).Trim() } catch {}
  try {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($d in @([Environment]::GetFolderPath("Desktop"), [Environment]::GetFolderPath("Programs"), (Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"))) {
      foreach ($l in @(Get-ChildItem -LiteralPath $d -Filter "*.lnk" -File -ErrorAction SilentlyContinue)) {
        try { $t = $shell.CreateShortcut($l.FullName).TargetPath; if ($t -like "*\$ToolName.exe") { $dirs += Split-Path -Parent $t } } catch {}
      }
    }
  } catch {}
  $dirs += Join-Path ([Environment]::GetFolderPath("UserProfile")) $ToolName
  foreach ($d in $dirs) {
    if (-not $d) { continue }
    try {
      $v = [IO.File]::ReadAllText((Join-Path (Join-Path $d "app") "version.txt")).Trim()
      if ($v -and (Test-Path -LiteralPath (Join-Path (Join-Path $d "app") "start.ps1"))) { return @{ folder = $d; version = $v } }
    } catch {}
  }
  return $null
}

function Get-Installer {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $req = [Net.HttpWebRequest][Net.WebRequest]::Create($InstallerUrl)
  $req.UserAgent = "plan-helper-updater"; $req.Timeout = 20000; $req.ReadWriteTimeout = 20000; $req.AllowAutoRedirect = $false
  $res = $req.GetResponse()
  try {
    if ([int]$res.StatusCode -ne 200) { throw "下载地址不对" }
    $m = New-Object IO.MemoryStream
    $res.GetResponseStream().CopyTo($m)
  } finally { $res.Close() }
  $bytes = $m.ToArray()
  $text = [Text.Encoding]::UTF8.GetString($bytes)
  if (-not $text.StartsWith("@echo off") -or -not $text.Contains("# ==== setup ====") -or -not $text.Contains("mengtai_batch")) { throw "下载的不是安装文件" }
  $dir = Join-Path ([IO.Path]::GetTempPath()) "hy_plan_tools"
  $null = New-Item -ItemType Directory -Force -Path $dir
  $file = Join-Path $dir $Installer
  [IO.File]::WriteAllBytes($file, $bytes)
  return $file
}

# 工具已经开着：不再开第二个，把它放到前面（缩小着的不动，可能正在排版）
function Show-OpenTool {
  try {
    if (-not ("HyTools.Win" -as [type])) {
      Add-Type -Namespace HyTools -Name Win -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
'@
    }
    $h = [IntPtr]::Zero
    while (($h = [HyTools.Win]::FindWindowEx([IntPtr]::Zero, $h, [NullString]::Value, $ToolName)) -ne [IntPtr]::Zero) {
      $c = New-Object Text.StringBuilder 200; $null = [HyTools.Win]::GetClassName($h, $c, 200)
      if (-not [HyTools.Win]::IsWindowVisible($h) -or "$c" -notlike "WindowsForms*") { continue }
      if (-not [HyTools.Win]::IsIconic($h)) { $null = [HyTools.Win]::SetForegroundWindow($h) }
      return $true
    }
  } catch {}
  return $false
}

$tool = Find-Tool
if ($Action -eq "status") {
  if ($tool) { return @{ status = "installed"; version = $tool.version } }
  return @{ status = "none" }
}
if ($tool) {
  if (Show-OpenTool) { return @{ status = "installed"; version = $tool.version; text = "排版工具已经开着，在任务栏上点它就行。" } }
  $exe = Join-Path $tool.folder "$ToolName.exe"
  if (Test-Path -LiteralPath $exe) {
    Start-Process -FilePath $exe -WorkingDirectory $tool.folder
    return @{ status = "installed"; version = $tool.version; text = "排版工具正在打开。" }
  }
}
try { $file = Get-Installer }
catch { return @{ status = "offline"; text = "排版工具的安装文件没下载下来。看看网络，过一会儿再点一次。" } }
Start-Process -FilePath $file
return @{ status = "installing"; text = "正在装排版工具，装好会自己打开，桌面上也会有图标。" }
