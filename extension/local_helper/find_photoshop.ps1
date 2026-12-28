# 找这台电脑上的 Photoshop（CS3 到最新版、安装版和绿色版都算），记住用哪一个。
# zhengli_zhuanps.ps1 用 . 引进来用里面的函数；插件里「转PS 用哪个 Photoshop」由 host.ps1 带 -Action 调用。
#   list    列出找到的，和现在记住的
#   set     记住 -Path 这一个
#   browse  弹出选文件的窗口，自己找 Photoshop.exe，选好就记住
# 选好的记在 本机应用数据\生产计划助手\photoshop.txt，不在插件文件夹里，更新插件不会丢。只读注册表，不改 Windows 和 Photoshop 的任何设置。
param([string]$Action = "", [string]$Path = "", [string]$StateDir = "")

$PsOnWindows = ($env:OS -eq "Windows_NT")
$script:PsHidden = $false        # 开着 Photoshop，但看不到它在哪（多半是用管理员身份打开的）

# C:\PROGRA~1\... 这种短名字换成全名，好比较是不是同一个
function Get-LongPath([string]$p) {
  if ($p -notmatch '~') { return $p }
  try {
    $parts = $p -split '[\\/]'
    $now = $parts[0] + "\"
    foreach ($s in $parts[1..($parts.Count - 1)]) {
      $next = Join-Path $now $s
      if ($s -match '~') { $hit = @([IO.Directory]::GetFileSystemEntries($now, $s)); if ($hit.Count -eq 1) { $next = Join-Path $now ([IO.Path]::GetFileName($hit[0])) } }
      $now = $next
    }
    return $now
  } catch { return $p }
}
# 是不是同一个文件（写法不一样、短名字没换成的，看大小和时间）
function Test-SameFile([string]$a, [string]$b) {
  if ($a -eq $b) { return $true }
  try {
    $x = Get-Item -LiteralPath $a -ErrorAction Stop; $y = Get-Item -LiteralPath $b -ErrorAction Stop
    return ($a -match '~' -and $x.Length -eq $y.Length -and $x.LastWriteTimeUtc -eq $y.LastWriteTimeUtc)
  } catch { return $false }
}
# 从一条命令里取出程序：  "C:\...\Photoshop.exe" /Automation "%1"
function Get-CommandExe([string]$cmd) {
  $cmd = [Environment]::ExpandEnvironmentVariables(([string]$cmd).Trim())
  $m = [regex]::Match($cmd, '^"([^"]+\.exe)"', "IgnoreCase")
  if (-not $m.Success) { $m = [regex]::Match($cmd, '^(.+?\.exe)(\s|$)', "IgnoreCase") }
  if ($m.Success) { return $m.Groups[1].Value }
  return ""
}
# 名字像 Photoshop 主程序的（Photoshop.exe、PhotoshopCS3.exe、Photoshop CS3 Portable.exe）；Elements、安装程序不算
function Test-PsName([string]$file) {
  $n = [IO.Path]::GetFileName($file)
  return ($n -match '^(adobe[ ._-]*)?photosh(o)?p.*\.exe$' -and $n -notmatch 'element|set-?up|install|uninst|server|helper|crash|updat|camera|lightroom|express')
}

# 注册表：32 位和 64 位两边都看（CS3 是 32 位的，记在另一边；用哪种 PowerShell 打开都一样）
function Get-RegKeys {
  if (-not $PsOnWindows) { return @() }
  $out = @()
  foreach ($hive in @("LocalMachine", "CurrentUser")) {
    foreach ($view in @("Registry64", "Registry32")) {
      try { $out += [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]$hive, [Microsoft.Win32.RegistryView]$view) } catch {}
    }
  }
  return $out
}
function Read-Reg($base, [string]$key, [string]$name = "") {
  $k = $null
  try { $k = $base.OpenSubKey($key); if ($k) { return [string]$k.GetValue($name) } } catch {} finally { if ($k) { $k.Close() } }
  return ""
}
function Get-RegNames($base, [string]$key, [switch]$Values) {
  $k = $null
  try { $k = $base.OpenSubKey($key); if ($k) { if ($Values) { return @($k.GetValueNames()) } else { return @($k.GetSubKeyNames()) } } } catch {} finally { if ($k) { $k.Close() } }
  return @()
}

# 自动化接口（COM）的名字 → 它会打开哪个 Photoshop.exe
$script:PsServers = $null
function Get-PsServers {
  if ($null -ne $script:PsServers) { return $script:PsServers }
  $map = @{}
  $bases = @(Get-RegKeys)
  foreach ($b in $bases) {
    foreach ($id in @(Get-RegNames $b "SOFTWARE\Classes" | Where-Object { $_ -match '^Photoshop\.Application(\.\d+)*$' })) {
      if ($map[$id]) { continue }
      $clsid = Read-Reg $b "SOFTWARE\Classes\$id\CLSID"
      if (-not $clsid) { $cur = Read-Reg $b "SOFTWARE\Classes\$id\CurVer"; if ($cur) { $clsid = Read-Reg $b "SOFTWARE\Classes\$cur\CLSID" } }
      $map[$id] = ""
      if (-not $clsid) { continue }
      foreach ($b2 in $bases) {
        $exe = Get-CommandExe (Read-Reg $b2 "SOFTWARE\Classes\CLSID\$clsid\LocalServer32")
        if ($exe) { $map[$id] = Get-LongPath $exe; break }
      }
    }
  }
  $script:PsServers = $map
  return $map
}

# 开着的 Photoshop
function Get-RunningPhotoshop {
  $out = @()
  $script:PsHidden = $false
  foreach ($p in @(Get-Process -ErrorAction SilentlyContinue | Where-Object { Test-PsName ($_.ProcessName + ".exe") })) {
    $f = ""
    try { $f = [string]$p.Path } catch {}
    if (-not $f -and $PsOnWindows) { try { $f = [string](Get-CimInstance Win32_Process -Filter ("ProcessId={0}" -f $p.Id) -ErrorAction Stop).ExecutablePath } catch {} }
    if ($f) { $out += Get-LongPath $f } else { $script:PsHidden = $true }
  }
  return $out
}

# 桌面、开始菜单、任务栏上的图标指向哪
function Get-ShortcutTargets {
  $out = @()
  if (-not $PsOnWindows) { return $out }
  try { $shell = New-Object -ComObject WScript.Shell } catch { return $out }
  foreach ($d in @("Desktop", "CommonDesktopDirectory", "Programs", "CommonPrograms")) {
    $dir = [Environment]::GetFolderPath($d)
    if (-not $dir) { continue }
    $deep = $d -like "*Programs"
    foreach ($l in @(Get-ChildItem -LiteralPath $dir -Filter "*.lnk" -File -Recurse:$deep -ErrorAction SilentlyContinue)) {
      try { $t = [string]$shell.CreateShortcut($l.FullName).TargetPath; if (Test-PsName $t) { $out += $t } } catch {}
    }
  }
  $pins = Join-Path ([Environment]::GetFolderPath("ApplicationData")) "Microsoft\Internet Explorer\Quick Launch"
  foreach ($l in @(Get-ChildItem -LiteralPath $pins -Filter "*.lnk" -File -Recurse -ErrorAction SilentlyContinue)) {
    try { $t = [string]$shell.CreateShortcut($l.FullName).TargetPath; if (Test-PsName $t) { $out += $t } } catch {}
  }
  return $out
}

function Get-SubDirs([string]$dir) { try { return @([IO.Directory]::GetDirectories($dir)) } catch { return @() } }
function Get-PsExes([string]$dir) { try { return @([IO.Directory]::GetFiles($dir, "*.exe") | Where-Object { Test-PsName $_ }) } catch { return @() } }
# 平常安装的位置：每个硬盘的 Program Files\Adobe\*
function Search-Usual($drives) {
  $out = @()
  foreach ($d in $drives) {
    foreach ($pf in @("Program Files", "Program Files (x86)")) { foreach ($s in @(Get-SubDirs (Join-Path (Join-Path $d $pf) "Adobe"))) { if ($s -match 'photoshop') { $out += Get-PsExes $s } } }
  }
  return $out
}
# 别的都没找到时才用：在硬盘里名字像的文件夹里翻，最多三层、最多 10 秒
function Search-Deep($drives) {
  $out = @()
  $clock = [Diagnostics.Stopwatch]::StartNew()
  foreach ($d in $drives) {
    $queue = New-Object System.Collections.Queue
    $tops = @(Get-SubDirs $d)
    foreach ($pf in @("Program Files", "Program Files (x86)")) { $tops += Get-SubDirs (Join-Path $d $pf) }
    foreach ($t in $tops) { if ([IO.Path]::GetFileName($t) -match 'photoshop|adobe|^ps|cs\d|绿色|软件|soft|tool|工具|program|app|设计') { $queue.Enqueue(@($t, 0)) } }
    $out += Get-PsExes $d
    while ($queue.Count -and $clock.Elapsed.TotalSeconds -lt 10) {
      $x = $queue.Dequeue()
      $out += Get-PsExes $x[0]
      if ($x[1] -lt 3) { foreach ($s in @(Get-SubDirs $x[0])) { $queue.Enqueue(@($s, ($x[1] + 1))) } }
    }
  }
  return $out
}

# 一个 Photoshop.exe 是什么版本。sure：程序自己写着是 Photoshop
function Get-PsInfo([string]$exe) {
  $name = ""; $ver = ""; $major = 0; $bits = 0
  try {
    $v = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
    $name = ([string]$v.ProductName).Trim()
    if ($name -notmatch 'photoshop') { $name = ([string]$v.FileDescription).Trim() }
    $major = [int]$v.FileMajorPart
    if ($major) { $ver = "{0}.{1}" -f $v.FileMajorPart, $v.FileMinorPart }
  } catch {}
  try {
    $fs = [IO.File]::Open($exe, "Open", "Read", "ReadWrite")
    try {
      $r = New-Object IO.BinaryReader($fs)
      $fs.Position = 0x3C; $fs.Position = $r.ReadInt32() + 4
      $m = $r.ReadUInt16()
      if ($m -eq 0x8664 -or $m -eq 0xAA64) { $bits = 64 } elseif ($m -eq 0x14C) { $bits = 32 }
    } finally { $fs.Close() }
  } catch {}
  $sure = ($name -match 'photoshop' -and $name -notmatch 'element|lightroom')
  if ($name -and -not $sure) { $other = $name } else { $other = "" }
  if (-not $sure) { $name = [IO.Path]::GetFileNameWithoutExtension($exe) }
  return @{ path = $exe; folder = [string](Split-Path -Parent $exe); name = $name; version = $ver; major = $major; bits = $bits; sure = [bool]$sure; other = $other; running = $false }
}

# 找到的全部，开着的排前面，然后新的排前面
$script:PsLooked = @()
function Find-PhotoshopAll {
  if ($env:HY_PS_LIST) { $paths = @($env:HY_PS_LIST -split '\|' | Where-Object { $_ }); $run = @($env:HY_PS_RUNNING -split '\|' | Where-Object { $_ }) }     # 只给自动测试用
  else {
    $run = @(Get-RunningPhotoshop)
    $paths = @($run)
    $bases = @(Get-RegKeys)
    foreach ($b in $bases) {
      foreach ($k in @(Get-RegNames $b "SOFTWARE\Adobe\Photoshop")) {
        $p = Read-Reg $b "SOFTWARE\Adobe\Photoshop\$k" "ApplicationPath"
        if ($p) { if ($p -match '\.exe$') { $paths += $p } else { $paths += Join-Path $p "Photoshop.exe" } }
      }
      $paths += Get-CommandExe (Read-Reg $b "SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Photoshop.exe")
      # 双击 PSD 用哪个打开
      $types = @("Applications\Photoshop.exe", (Read-Reg $b "SOFTWARE\Classes\.psd"), (Read-Reg $b "SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.psd\UserChoice" "ProgId"))
      $types += @(Get-RegNames $b "SOFTWARE\Classes" | Where-Object { $_ -match '^Photoshop\.Image\.\d+$' })
      foreach ($t in $types) { if ($t) { foreach ($b2 in $bases) { $e = Get-CommandExe (Read-Reg $b2 "SOFTWARE\Classes\$t\shell\open\command"); if ($e -and (Test-PsName $e)) { $paths += $e } } } }
      # 以前打开过的程序（绿色版没有安装记录，只在这里有）
      foreach ($n in @(Get-RegNames $b "SOFTWARE\Classes\Local Settings\Software\Microsoft\Windows\Shell\MuiCache" -Values)) { $e = $n -replace '\.(FriendlyAppName|ApplicationCompany)$', ''; if ($e -match '\.exe$' -and (Test-PsName $e)) { $paths += $e } }
      foreach ($k in @("SOFTWARE\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers", "SOFTWARE\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Compatibility Assistant\Store")) { foreach ($n in @(Get-RegNames $b $k -Values)) { if ($n -match '\.exe$' -and (Test-PsName $n)) { $paths += $n } } }
    }
    foreach ($e in (Get-PsServers).Values) { $paths += $e }
    $paths += Get-ShortcutTargets
    $script:PsLooked = @("开着的程序", "注册表", "PSD 文件的打开方式", "桌面、开始菜单和任务栏的图标", "以前打开过的程序")
    $drives = @()
    if ($PsOnWindows) { try { $drives = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq "Fixed" -and $_.IsReady } | ForEach-Object { $_.RootDirectory.FullName }) } catch {} }
    if ($drives.Count) { $paths += Search-Usual $drives; $script:PsLooked += ("{0} 盘的 Program Files" -f (($drives | ForEach-Object { $_.Substring(0, 1) }) -join "、")) }
    if ($drives.Count -and -not @($paths | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) }).Count) { $paths += Search-Deep $drives; $script:PsLooked += "硬盘里名字像 Photoshop 的文件夹" }
  }
  $seen = @{}
  $list = @()
  foreach ($p in $paths) {
    if (-not $p) { continue }
    try {
      $full = Get-LongPath ([IO.Path]::GetFullPath($p))
      if ($full -match '\\(\$Recycle\.Bin|Windows\.old)\\' -or $seen.ContainsKey($full.ToLower()) -or -not (Test-Path -LiteralPath $full -PathType Leaf)) { continue }
      $seen[$full.ToLower()] = $true
      $i = Get-PsInfo $full
      if ($i.other) { continue }                # 名字像，但程序自己写着是别的（比如 Elements）
      $i.running = (@($run | Where-Object { $_ -eq $full }).Count -gt 0)
      $i.at = (Get-Item -LiteralPath $full).LastWriteTime
      $list += $i
    } catch {}
  }
  return @($list | Sort-Object @{ Expression = { [int]$_.running }; Descending = $true }, @{ Expression = { $_.major }; Descending = $true }, @{ Expression = { $_.at }; Descending = $true })
}
function Get-PsLabel($i) {
  $t = $i.name
  if ($i.version -and $t -notmatch '\d{4}') { $t += " " + $i.version }
  if ($i.bits) { $t += "，{0} 位" -f $i.bits }
  return $t
}

# 记住的那一个
function Get-PsChoiceFile {
  $dir = $StateDir
  if (-not $dir) { $base = $env:LOCALAPPDATA; if (-not $base) { $base = [IO.Path]::GetTempPath() }; $dir = Join-Path $base "生产计划助手" }
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  return (Join-Path $dir "photoshop.txt")
}
function Read-PsChoice { try { return ([IO.File]::ReadAllText((Get-PsChoiceFile), [Text.Encoding]::UTF8)).Trim() } catch { return "" } }
function Save-PsChoice([string]$p) { [IO.File]::WriteAllText((Get-PsChoiceFile), $p, (New-Object System.Text.UTF8Encoding($false))) }

# 这次用哪个。need 不是空的，就要人选：many 有好几个；unsure 找到一个但认不准；none 没找到；gone 记住的那个不在了
function Resolve-Photoshop {
  $saved = Read-PsChoice
  if ($saved -and (Test-Path -LiteralPath $saved -PathType Leaf)) { return @{ path = $saved; need = ""; list = @(); saved = $saved } }
  $list = @(Find-PhotoshopAll)
  $need = ""
  if ($saved) { $need = "gone" } elseif ($list.Count -eq 0) { $need = "none" } elseif ($list.Count -gt 1) { $need = "many" } elseif (-not $list[0].sure) { $need = "unsure" }
  $p = ""
  if (-not $need) { $p = $list[0].path }
  return @{ path = $p; need = $need; list = $list; saved = $saved }
}
# 要人选时说的话（插件和双击 bat 共用）
function Get-PsNeedText($r) {
  $hidden = ""
  if ($script:PsHidden) { $hidden = "有一个 Photoshop 开着，但它是用管理员身份打开的，看不到它在哪。" }
  if ($r.need -eq "many") { return ("这台电脑有 {0} 个 Photoshop，要你选用哪个" -f $r.list.Count) }
  if ($r.need -eq "unsure") { return "找到一个像 Photoshop 的程序，认不准，要你看一下" }
  if ($r.need -eq "gone") { return ("上次选的 Photoshop 不在了，要你重新选（{0}）" -f $r.saved) }
  return ("没找到 Photoshop。{0}找过：{1}" -f $hidden, ($script:PsLooked -join "；"))
}
# 交给插件显示的
function Convert-PsList($list) { return @($list | ForEach-Object { @{ path = $_.path; folder = $_.folder; name = (Get-PsLabel $_); running = $_.running } }) }

# 这个 Photoshop 的自动化接口（COM）叫什么名字，start_zhuanps.ps1 依次试。
# 名字里的号码：CS3 是 10，CS4 是 11，CS5 是 12，CS5.1 是 55；CS6（13）起是主版本号减 7 再乘 10（CS6 60，2024 180，2025 190）。
# 不带号码的名字指向上次用的那个版本，装了几个时会叫错，所以只用注册表里写明就是这个 Photoshop.exe 的；
# 只找到一个 Photoshop 时，看不出写的是哪个也试（叫来以后 start_zhuanps.ps1 会核对版本）
function Get-PsProgIds($info, [bool]$alone) {
  $servers = Get-PsServers
  $ids = @($servers.Keys | Where-Object { $servers[$_] -and (Test-SameFile $servers[$_] $info.path) } | Sort-Object { -$_.Length })
  $guess = @()
  $m = $info.major
  if ($info.version -eq "12.1") { $guess += "Photoshop.Application.55" }
  if ($m -ge 13) { $guess += ("Photoshop.Application.{0}" -f (($m - 7) * 10)) } elseif ($m -ge 9) { $guess += "Photoshop.Application.$m" }
  if ($alone) { $guess += "Photoshop.Application" }
  foreach ($g in $guess) { if ($ids -notcontains $g -and ($alone -or -not $servers[$g])) { $ids += $g } }
  return $ids
}
# 这个程序设了「以管理员身份运行」
function Test-PsAdmin([string]$exe) {
  foreach ($b in @(Get-RegKeys)) { if ((Read-Reg $b "SOFTWARE\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers" $exe) -match 'RUNASADMIN') { return $true } }
  return $false
}

# 选文件的窗口。返回选好的路径，没选就是空的
function Show-PsBrowse {
  Add-Type -AssemblyName System.Windows.Forms
  $top = New-Object System.Windows.Forms.Form
  $top.TopMost = $true; $top.ShowInTaskbar = $false; $top.Opacity = 0; $top.StartPosition = "CenterScreen"
  $top.Show(); $top.Activate()
  try {
    $d = New-Object System.Windows.Forms.OpenFileDialog
    $d.Title = "选转PS 要用的 Photoshop.exe（选桌面上的 Photoshop 图标也行）"
    $d.Filter = "Photoshop|Photoshop*.exe;*Photoshop*.lnk;PS*.lnk|所有程序|*.exe;*.lnk"
    $d.InitialDirectory = [Environment]::GetFolderPath("Desktop")
    if ($d.ShowDialog($top) -eq [System.Windows.Forms.DialogResult]::OK) { return [string]$d.FileName }
  } finally { $top.Close(); $top.Dispose() }
  return ""
}
function Test-PsPick([string]$p) {
  if (-not $p -or $p -notmatch '\.exe$' -or -not (Test-Path -LiteralPath $p -PathType Leaf)) { throw "没有这个文件：$p" }
  $i = Get-PsInfo $p
  if ($i.other) { throw ("选的是「{0}」，不是 Photoshop" -f $i.other) }
  return $i
}

if (-not $Action) { return }
$ErrorActionPreference = "Stop"
if ($Action -eq "browse") { $Path = Show-PsBrowse; if (-not $Path) { return @{ status = "cancel"; text = "没有选" } } }
if ($Action -eq "browse" -or $Action -eq "set") {
  $i = Test-PsPick $Path
  Save-PsChoice $i.path
  return @{ status = "saved"; text = ("记住了：转PS 用 {0}（{1}）" -f (Get-PsLabel $i), $i.folder); saved = $i.path }
}
$r = Resolve-Photoshop
$all = $r.list
if (-not $all.Count) { $all = @(Find-PhotoshopAll) }
if ($r.path -and -not @($all | Where-Object { $_.path -eq $r.path }).Count) { $all = @(Get-PsInfo $r.path) + $all }
$text = ""
if ($r.need) { $text = Get-PsNeedText $r }
return @{ status = "list"; need = $r.need; text = $text; path = $r.path; list = @(Convert-PsList $all) }
