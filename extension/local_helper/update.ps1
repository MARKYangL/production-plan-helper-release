# 插件自动更新：到 GitHub 上看有没有新版，有就下载好、检查好，再换掉插件文件夹里的文件；换坏了自动退回旧版。
# 由 host.ps1（浏览器插件的本地助手）调用。
#   check    看有没有新版；有就下载到「准备好」文件夹并检查，不动插件文件夹
#   apply    把准备好的新版换进插件文件夹（先备份旧版；中途出错马上退回）
#   confirm  新版在浏览器里跑起来了，来报个到
#   watch    换好以后在后台等新版报到；等不到就退回旧版
# 安装时由 install.ps1 调用：
#   install  把这个脚本所在的这一份插件放进 -Target 文件夹（那里已经有插件就更新它）
param(
  [string]$Action = "check",
  [string]$Running = "",          # 浏览器里现在跑的插件版本
  [string]$Version = "",          # check：GitHub 上的版本（浏览器已经看过了；不给就自己看）；apply / watch：要换上的版本
  [string]$ZipB64 = "",           # check：浏览器已经下载好的安装包；不给就自己下
  [hashtable]$Sync = $null,       # 正在做哪一步，host.ps1 从这里读了告诉插件
  [string]$Target = "",           # install：装到哪个文件夹
  [switch]$Force                  # 手动点「检查更新」：以前换坏过的版本也再试一次
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

# 只放安装包的公开仓库：不用登录就能取。源代码在另一个仓库
$Repo = "MARKYangL/production-plan-helper-release"
$VersionUrl = "https://raw.githubusercontent.com/$Repo/main/extension/manifest.json"
$ZipUrl = "https://codeload.github.com/$Repo/zip/refs/heads/main"
if ($env:HY_UPDATE_TEST) { $VersionUrl = $env:HY_UPDATE_TEST + "/manifest.json"; $ZipUrl = $env:HY_UPDATE_TEST + "/main.zip" }   # 只给自动测试用
$WaitSeconds = 180
if ($env:HY_UPDATE_WAIT) { $WaitSeconds = [int]$env:HY_UPDATE_WAIT }     # 只给自动测试用

$Ext = Split-Path $PSScriptRoot -Parent
if ($Action -eq "install") { $Ext = $Target }
$OnWindows = ($env:OS -eq "Windows_NT")
$Home1 = $env:LOCALAPPDATA
if (-not $Home1) { $Home1 = [IO.Path]::GetTempPath() }
# 放在插件文件夹外面：换文件的时候不会动到自己
$Dir = Join-Path (Join-Path $Home1 "生产计划助手") "update"
$StatePath = Join-Path $Dir "state.json"
$StagedRoot = Join-Path $Dir "staged"
$BackupRoot = Join-Path $Dir "backup"
$ProbePath = Join-Path $PSScriptRoot "update_probe.txt"
$Utf8 = New-Object System.Text.UTF8Encoding($false)

# 日志：和插件里的更新日志一起导出。写不进去就算了，不能耽误更新
function Write-Log([string]$t) {
  try {
    New-Dir $Dir
    $f = Join-Path $Dir "log.txt"
    if ((Test-Path -LiteralPath $f) -and (Get-Item -LiteralPath $f).Length -gt 200000) {
      $lines = [IO.File]::ReadAllLines($f, $Utf8)
      [IO.File]::WriteAllLines($f, [string[]]@($lines | Select-Object -Last 500), $Utf8)
    }
    [IO.File]::AppendAllText($f, ("{0} [{1} {2}] {3}`r`n" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Action, $PID, $t), $Utf8)
  } catch {}
}
function Step([string]$t) { if ($Sync) { $Sync["step"] = $t }; Write-Log $t }

function New-Dir([string]$p) { if (-not (Test-Path -LiteralPath $p)) { New-Item -ItemType Directory -Force -Path $p | Out-Null } }
function Remove-Tree([string]$p) { if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force } }

# 版本号比较："2.9.1" < "2.18.0"。返回 -1 / 0 / 1
function Compare-Ver([string]$a, [string]$b) {
  $x = @($a -split '\.'); $y = @($b -split '\.')
  for ($i = 0; $i -lt [Math]::Max($x.Count, $y.Count); $i++) {
    $m = 0; $n = 0
    if ($i -lt $x.Count) { $m = [int]$x[$i] }
    if ($i -lt $y.Count) { $n = [int]$y[$i] }
    if ($m -lt $n) { return -1 }
    if ($m -gt $n) { return 1 }
  }
  return 0
}

function Read-Manifest([string]$folder) {
  return ([IO.File]::ReadAllText((Join-Path $folder "manifest.json"), [Text.Encoding]::UTF8) | ConvertFrom-Json)
}

# 状态：phase = "" 没事 / applying 正在换文件 / waiting 换好了等新版报到 / rolledback 退回了旧版
function Read-State {
  $s = @{ phase = ""; from = ""; to = ""; late = 0; added = @(); bad = @() }
  try {
    $o = [IO.File]::ReadAllText($StatePath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    foreach ($k in @("phase", "from", "to")) { $s[$k] = [string]$o.$k }
    if ($o.late) { $s.late = [int]$o.late }
    foreach ($k in @("added", "bad")) { $s[$k] = @($o.$k | Where-Object { $_ } | ForEach-Object { [string]$_ }) }
  } catch {}
  return $s
}
function Write-State($s) {
  New-Dir $Dir
  $tmp = $StatePath + ".new"
  [IO.File]::WriteAllText($tmp, ($s | ConvertTo-Json -Depth 4), $Utf8)
  Move-Over $tmp $StatePath
}

# 用一个写完整的新文件换掉旧文件（要么是旧的，要么是新的，不会只写了一半）
function Move-Over([string]$from, [string]$to) {
  if (Test-Path -LiteralPath $to) { [IO.File]::Replace($from, $to, [NullString]::Value) } else { [IO.File]::Move($from, $to) }
}
function Test-SameFile([string]$a, [string]$b) {
  if (-not (Test-Path -LiteralPath $b)) { return $false }
  if ((Get-Item -LiteralPath $a -Force).Length -ne (Get-Item -LiteralPath $b -Force).Length) { return $false }
  return ([Convert]::ToBase64String([IO.File]::ReadAllBytes($a)) -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes($b)))
}
# 一个文件夹里所有文件的相对路径；manifest.json 排最后（它换好了才算换完）
function Get-Files([string]$root) {
  $base = (Get-Item -LiteralPath $root -Force).FullName.TrimEnd('\', '/')
  $all = @(Get-ChildItem -LiteralPath $base -Recurse -File -Force | ForEach-Object { $_.FullName.Substring($base.Length + 1) })
  return @(@($all | Where-Object { $_ -ne "manifest.json" }) + @($all | Where-Object { $_ -eq "manifest.json" }))
}
function Copy-Files([string]$from, [string]$to, $files) {
  foreach ($rel in $files) {
    $src = Join-Path $from $rel; $dest = Join-Path $to $rel
    if (Test-SameFile $src $dest) { continue }
    New-Dir (Split-Path -Parent $dest)
    $tmp = $dest + ".updating"
    [IO.File]::WriteAllBytes($tmp, [IO.File]::ReadAllBytes($src))
    # 杀毒软件或浏览器正好在读这个文件时会失败，等一下再试
    for ($t = 0; ; $t++) {
      try { Move-Over $tmp $dest; break }
      catch { if ($t -ge 9) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue; throw }; Start-Sleep -Milliseconds 300 }
    }
  }
}

# 把备份的旧版放回去，新版多出来的文件删掉
function Restore-Backup($s) {
  $files = @(Get-Files $BackupRoot)
  if (-not $files.Count) { throw "找不到旧版的备份" }
  Copy-Files $BackupRoot $Ext $files
  foreach ($rel in $s.added) {
    foreach ($p in @((Join-Path $Ext $rel), ((Join-Path $Ext $rel) + ".updating"))) { if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue } }
  }
}

# ---------------- 上网 ----------------
function Get-Url([string]$url, [string]$file) {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $req = [Net.HttpWebRequest][Net.WebRequest]::Create($url)
  $req.UserAgent = "plan-helper-updater"
  $req.Timeout = 20000; $req.ReadWriteTimeout = 20000; $req.AllowAutoRedirect = $false
  $res = $req.GetResponse()
  try {
    if ([int]$res.StatusCode -ne 200) { throw "下载地址不对" }
    $in = $res.GetResponseStream()
    $out = [IO.File]::Create($file)
    try { $in.CopyTo($out) } catch { throw "下到一半断线了" } finally { $out.Dispose() }
    if ($res.ContentLength -ge 0 -and (Get-Item -LiteralPath $file).Length -ne $res.ContentLength) { throw "下到一半断线了" }
  } finally { $res.Close() }
}

# 把上网出的错分清楚：仓库找不到（要人处理）/ 其它（等一会儿再试）
function Get-NetProblem($err) {
  $e = $err.Exception
  while ($e -and -not ($e -is [Net.WebException])) { $e = $e.InnerException }
  if ($e -and $e.Response) {
    $code = [int]$e.Response.StatusCode
    if ($code -eq 404) { return @{ status = "denied"; text = "取不到新版：放安装包的仓库 $Repo 找不到，或者不是公开的。插件照常用。" } }
    return @{ status = "offline"; text = ("GitHub 暂时有问题（{0}），过一会儿再试。插件照常用。" -f $code) }
  }
  return @{ status = "offline"; text = "连不上 GitHub（没网或网络不稳），过一会儿再试。插件照常用。" }
}

function Get-RemoteVersion {
  $tmp = Join-Path $Dir "remote_manifest.json"
  Get-Url $VersionUrl $tmp
  $v = [string]([IO.File]::ReadAllText($tmp, [Text.Encoding]::UTF8) | ConvertFrom-Json).version
  if ($v -notmatch '^\d+(\.\d+){1,3}$') { throw "没读到新版的版本号" }
  return $v
}

# 下载新版并检查。全部没问题才留下记号 ok.txt；没有记号的一律不用
function Get-Staged([string]$ver) { return (Join-Path $StagedRoot $ver) }
function Test-Staged([string]$ver) { return (Test-Path -LiteralPath (Join-Path (Get-Staged $ver) "ok.txt")) }
function Save-Staged([string]$ver) {
  Remove-Tree $StagedRoot
  $root = Get-Staged $ver; $new = Join-Path $root "new"
  New-Dir $new
  $zip = Join-Path $root "new.zip"
  if ($ZipB64) { [IO.File]::WriteAllBytes($zip, [Convert]::FromBase64String($ZipB64)) }
  else { Step "正在下载新版 $ver…"; Get-Url $ZipUrl $zip }
  Step "正在检查下载好的 $ver…"
  try { $archive = [IO.Compression.ZipFile]::Open($zip, [IO.Compression.ZipArchiveMode]::Read, [Text.Encoding]::UTF8) }
  catch { throw "下载的压缩包不完整" }
  try {
    foreach ($entry in $archive.Entries) {
      $m = [regex]::Match($entry.FullName, '^[^/]+/extension/(.+[^/])$')
      if (-not $m.Success) { continue }
      $rel = $m.Groups[1].Value
      if ($rel -match '(^|/)\.\.(/|$)' -or $rel -match '[\\:]') { throw "压缩包里的文件名不对：$rel" }
      $dest = $new
      foreach ($part in ($rel -split '/')) { $dest = Join-Path $dest $part }
      New-Dir (Split-Path -Parent $dest)
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)
      if ((Get-Item -LiteralPath $dest -Force).Length -ne $entry.Length) { throw "文件没解压完整：$rel" }
    }
  } finally { $archive.Dispose() }
  $mf = Read-Manifest $new
  if ([string]$mf.version -ne $ver) { throw "压缩包里的版本是 $($mf.version)，不是 $ver" }
  if ([string]$mf.name -ne [string](Read-Manifest $Ext).name) { throw "压缩包里不是这个插件" }
  Assert-Package $new
  Remove-Item -LiteralPath $zip -Force
  [IO.File]::WriteAllText((Join-Path $root "ok.txt"), $ver)
}

# 检查一份插件：该有的文件都在、本地助手的脚本在这台电脑上读得懂
function Assert-Package([string]$new) {
  $mf = Read-Manifest $new
  $need = @([string]$mf.background.service_worker, [string]$mf.action.default_popup, "popup.js", "updater.js", "local_helper/host.bat", "local_helper/host.ps1", "local_helper/update.ps1")
  foreach ($n in $need) {
    $p = $new
    foreach ($part in ($n -split '/')) { $p = Join-Path $p $part }
    if (-not (Test-Path -LiteralPath $p -PathType Leaf) -or (Get-Item -LiteralPath $p).Length -eq 0) { throw "压缩包里少了文件：$n" }
  }
  foreach ($f in @(Get-ChildItem -LiteralPath (Join-Path $new "local_helper") -Filter *.ps1)) {
    $tokens = $null; $errors = $null
    $null = [System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$tokens, [ref]$errors)
    if ($errors -and $errors.Count) { throw "新版的 $($f.Name) 有错误" }
  }
}

# 在插件文件夹里放一个随机记号，插件读得到同样的记号，才说明「本地助手管的文件夹」就是「浏览器正在用的文件夹」
function New-Probe {
  $t = [guid]::NewGuid().ToString("N")
  [IO.File]::WriteAllText($ProbePath, $t)
  return $t
}

# ---------------- 各个动作 ----------------
function Invoke-Check {
  $s = Read-State
  if ($s.phase -eq "applying") { Step "上次换到一半停了，正在换回完整的旧版…"; Restore-Backup $s; $s.phase = ""; Write-State $s }
  $local = [string](Read-Manifest $Ext).version
  if ($s.phase -eq "waiting" -and $Running -eq $s.to) { $s.phase = ""; Write-State $s }
  try { $probe = New-Probe } catch { return @{ status = "readonly"; text = "插件文件夹写不进去，没法自动更新：$Ext" } }
  # 文件夹里的版本和浏览器里跑的不一样（另一个浏览器已经换过，或者手动覆盖过）：重新加载就行
  if ($Running -and (Compare-Ver $local $Running) -ne 0) { return @{ status = "reload"; version = $local; probe = $probe; text = "插件文件夹里已经是 $local，等空闲时重新加载。" } }
  $remote = $Version
  if (-not $remote) { Step "正在连 GitHub…"; try { $remote = Get-RemoteVersion } catch { return (Get-NetProblem $_) } }
  if ((Compare-Ver $remote $local) -le 0) { return @{ status = "latest"; version = $local; text = "已经是最新版 $local。" } }
  if (-not $Force -and @($s.bad) -contains $remote) { return @{ status = "bad"; version = $remote; text = "新版 $remote 上次没能启动，已退回 $local，等下一个版本。" } }
  if (-not (Test-Staged $remote)) {
    try { Save-Staged $remote }
    catch {
      Remove-Tree $StagedRoot
      $e = $_.Exception
      while ($e -and -not ($e -is [Net.WebException])) { $e = $e.InnerException }
      if ($e) { return (Get-NetProblem $_) }
      return @{ status = "download"; version = $remote; text = "新版 $remote 没下载好（$($_.Exception.Message)），过一会儿自动再试。插件照常用旧版 $local。" }
    }
  }
  return @{ status = "ready"; version = $remote; probe = $probe; text = "新版 $remote 已经下载好。" }
}

function Invoke-Apply {
  if (-not (Test-Staged $Version)) { return @{ status = "download"; text = "新版还没下载好。" } }
  $local = [string](Read-Manifest $Ext).version
  $new = Join-Path (Get-Staged $Version) "new"
  $s = Read-State
  $files = @(Get-Files $new)
  $old = @($files | Where-Object { Test-Path -LiteralPath (Join-Path $Ext $_) })
  Step "正在备份 $local…"
  try { Remove-Tree $BackupRoot; New-Dir $BackupRoot; Copy-Files $Ext $BackupRoot $old }
  catch { return @{ status = "apply"; text = "旧版没备份成（$($_.Exception.Message)），先不换新版，过一会儿自动再试。" } }
  $s.phase = "applying"; $s.from = $local; $s.to = $Version
  $s.added = @($files | Where-Object { -not (Test-Path -LiteralPath (Join-Path $Ext $_)) })
  Write-State $s
  Step "正在换成 $Version…"
  try { Copy-Files $new $Ext $files }
  catch {
    $why = $_.Exception.Message
    Restore-Backup $s
    $s.phase = ""; Write-State $s
    return @{ status = "apply"; text = "新版 $Version 没换成（$why），已经保持旧版 $local，过一会儿自动再试。" }
  }
  $s.phase = "waiting"; Write-State $s
  Start-Watch
  return @{ status = "applied"; version = $Version; text = "已换成 $Version。" }
}

# 安装：把这一份插件放进 $Ext。那里没有插件就是新装；有旧版就更新（出错退回旧版）；一样或更新就不动
function Invoke-Install {
  $new = Split-Path $PSScriptRoot -Parent
  Assert-Package $new
  $ver = [string](Read-Manifest $new).version
  $s = Read-State
  $local = ""
  try { $local = [string](Read-Manifest $Ext).version } catch {}
  if ($local -and $s.phase -eq "applying") { Restore-Backup $s; $s.phase = ""; Write-State $s }     # 上次换到一半断电了：先退回完整的旧版
  if ($local -and (Compare-Ver $local $ver) -gt 0) { return @{ status = "latest"; version = $local } }
  $files = @(Get-Files $new | Where-Object { $_ -notlike "*.updating" -and $_ -notlike "*update_probe.txt" })
  $diff = @($files | Where-Object { -not (Test-SameFile (Join-Path $new $_) (Join-Path $Ext $_)) })
  if (-not $diff.Count) { return @{ status = "latest"; version = $ver } }
  New-Dir $Ext
  if (-not $local) { Copy-Files $new $Ext $files; return @{ status = "installed"; version = $ver } }
  $old = @($files | Where-Object { Test-Path -LiteralPath (Join-Path $Ext $_) })
  Remove-Tree $BackupRoot; New-Dir $BackupRoot; Copy-Files $Ext $BackupRoot $old
  $s.phase = "applying"; $s.from = $local; $s.to = $ver
  $s.added = @($files | Where-Object { -not (Test-Path -LiteralPath (Join-Path $Ext $_)) })
  Write-State $s
  try { Copy-Files $new $Ext $files }
  catch { $why = $_.Exception.Message; Restore-Backup $s; $s.phase = ""; Write-State $s; throw "$why（已经保持旧版 $local）" }
  $s.phase = ""; Write-State $s
  return @{ status = "updated"; version = $ver }
}

# 另开一个不占用浏览器的后台进程，等新版报到
function Start-Watch {
  $script = Join-Path $PSScriptRoot "update.ps1"
  $argLine = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -Action watch -Version {1}' -f $script, $Version
  if ($OnWindows) { Start-Process -FilePath (Join-Path $PSHOME "powershell.exe") -ArgumentList $argLine -WindowStyle Hidden -WorkingDirectory ([Environment]::GetFolderPath("UserProfile")) }
  else { Start-Process -FilePath "pwsh" -ArgumentList $argLine -RedirectStandardOutput (Join-Path $Dir "watch.log") -RedirectStandardError (Join-Path $Dir "watch.err") }
}

function Invoke-Confirm {
  $s = Read-State
  $local = [string](Read-Manifest $Ext).version
  if ($s.phase -eq "waiting" -and $Running -eq $s.to) {
    $s.phase = ""; $s.bad = @($s.bad | Where-Object { $_ -ne $Running }); Write-State $s
    Remove-Tree $StagedRoot
  }
  elseif ($s.phase -eq "rolledback" -and $Running -eq $s.to -and $s.late -lt 3) {
    # 退回以后才来报到：新版没坏，只是启动慢。允许以后再装（最多三次，免得来回换）
    $s.phase = ""; $s.late = $s.late + 1; $s.bad = @($s.bad | Where-Object { $_ -ne $Running }); Write-State $s
  }
  return @{ status = "confirmed"; version = $local }
}

function Invoke-Watch {
  $alive = 0
  for ($i = 0; $i -lt 21600; $i++) {                       # 最多守 12 小时
    Start-Sleep -Seconds 2
    $s = Read-State
    if ($s.phase -ne "waiting" -or $s.to -ne $Version) { return }
    # 浏览器关着、电脑睡着的时间不算
    if (-not $OnWindows -or @(Get-Process -Name chrome, msedge -ErrorAction SilentlyContinue).Count) { $alive += 2 }
    if ($alive -ge $WaitSeconds) { break }
  }
  if ($alive -lt $WaitSeconds) { return }
  $done = Use-Lock {
    $s = Read-State
    if ($s.phase -ne "waiting" -or $s.to -ne $Version) { return $false }
    Restore-Backup $s
    $s.phase = "rolledback"; $s.bad = @(@($s.bad | Where-Object { $_ -ne $Version }) + $Version); Write-State $s
    return $true
  }
  if ($done -eq $true) { Write-Log "新版 $Version 一直没有报到，已换回 $((Read-State).from)" }
  if ($done -eq $true -and $OnWindows) {
    $msg = "插件的新版 $Version 没能启动，已经自动换回原来的版本。`n`n请打开浏览器的扩展管理页，在「生产计划组别统计」上点一次「重新加载」，就能照常用。"
    $null = (New-Object -ComObject WScript.Shell).Popup($msg, 0, "生产计划组别统计", 48)
  }
}

# Chrome 和 Edge 可能同时来检查：一次只让一个动文件
function Use-Lock([scriptblock]$body) {
  New-Dir $Dir
  $lock = $null
  Step "正在等另一个浏览器更新完…"
  for ($t = 0; $t -lt 40 -and -not $lock; $t++) {
    try { $lock = [IO.File]::Open((Join-Path $Dir "busy.lock"), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
    catch { Start-Sleep -Milliseconds 500 }
  }
  if (-not $lock) { return @{ status = "offline"; text = "另一个浏览器正在更新插件，过一会儿再试。" } }
  try { $r = & $body; if ($r -is [hashtable]) { Write-Log ("结果：{0} {1}" -f $r.status, $r.text) }; return $r }
  catch { Write-Log ("出错：" + $_.Exception.Message); throw }
  finally { $lock.Dispose() }
}

switch ($Action) {
  "check"   { return (Use-Lock { Invoke-Check }) }
  "apply"   { return (Use-Lock { Invoke-Apply }) }
  "confirm" { return (Use-Lock { Invoke-Confirm }) }
  "watch"   { Invoke-Watch }
  "install" { return (Use-Lock { Invoke-Install }) }
}
