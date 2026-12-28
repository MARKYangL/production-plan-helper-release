# 本地助手：浏览器插件通过它运行“整理转PS”（Chrome/Edge 的 Native Messaging）
# 协议：每条消息 = 4 字节长度 + UTF-8 JSON。只能往标准输出写消息，不能写别的文字。
$ErrorActionPreference = "Stop"
# 浏览器启动本地助手时，当前目录是 local_helper；先离开它，避免占用插件文件夹
try { Set-Location -LiteralPath ([Environment]::GetFolderPath("UserProfile")) } catch {}
$stdin = [Console]::OpenStandardInput()
$stdout = [Console]::OpenStandardOutput()

function Read-Msg {
  $lb = New-Object byte[] 4; $n = 0
  while ($n -lt 4) { $r = $stdin.Read($lb, $n, 4 - $n); if ($r -le 0) { return $null }; $n += $r }
  $len = [BitConverter]::ToInt32($lb, 0)
  $buf = New-Object byte[] $len; $n = 0
  while ($n -lt $len) { $r = $stdin.Read($buf, $n, $len - $n); if ($r -le 0) { break }; $n += $r }
  return ([Text.Encoding]::UTF8.GetString($buf, 0, $n) | ConvertFrom-Json)
}

function Send-Msg($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 5
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  $stdout.Write([BitConverter]::GetBytes([int]$bytes.Length), 0, 4)
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

$msg = Read-Msg
if (-not $msg) { exit }
if ($msg.type -eq "ping") { Send-Msg @{ type = "pong"; version = "1" }; exit }
# 装或打开蒙泰批量排版工具（tools.ps1）
if ($msg.type -like "tool-*") {
  try {
    $r = @(& (Join-Path $PSScriptRoot "tools.ps1") -Action ([string]$msg.type).Substring(5)) | Select-Object -Last 1
    Send-Msg @{ type = "done"; ok = $true; status = [string]$r.status; version = [string]$r.version; text = [string]$r.text }
  } catch { Send-Msg @{ type = "done"; ok = $false; status = "error"; text = $_.Exception.Message } }
  exit
}
# 转PS 用哪个 Photoshop：列出来 / 记住选的 / 自己找（find_photoshop.ps1）
if ($msg.type -like "ps-*") {
  try {
    $r = @(& (Join-Path $PSScriptRoot "find_photoshop.ps1") -Action ([string]$msg.type).Substring(3) -Path ([string]$msg.path)) | Select-Object -Last 1
    Send-Msg @{ type = "done"; ok = $true; status = [string]$r.status; text = [string]$r.text; need = [string]$r.need; path = [string]$r.path; list = @($r.list | Where-Object { $_ }) }
  } catch { Send-Msg @{ type = "done"; ok = $false; status = "error"; text = $_.Exception.Message } }
  exit
}
# 自动更新的日志（和插件自己的那份一起导出）
if ($msg.type -eq "update-log") {
  $t = ""
  try {
    $f = Join-Path (Join-Path (Join-Path $env:LOCALAPPDATA "生产计划助手") "update") "log.txt"
    $t = (@([IO.File]::ReadAllLines($f, [Text.Encoding]::UTF8)) | Select-Object -Last 300) -join "`r`n"
  } catch { $t = "（没有日志：" + $_.Exception.Message + "）" }
  Send-Msg @{ type = "done"; ok = $true; status = "log"; text = $t; windows = [Environment]::OSVersion.VersionString; powershell = $PSVersionTable.PSVersion.ToString() }
  exit
}
# 查漏清单：插件把读到的计划交过来，存成文件给排版工具看（plan_list.js 里写着是什么）。先写成临时文件再换上，不会留下半份
if ($msg.type -eq "plan-list") {
  try {
    $name = [string]$msg.name; $json = [string]$msg.json
    if ($name -notmatch '^\d{4}-\d{2}-\d{2}_[0-9a-z]{1,16}$' -or -not $json) { throw "清单的名字不对" }
    $base = $env:LOCALAPPDATA
    if (-not $base) { $base = [IO.Path]::GetTempPath() }
    $dir = Join-Path (Join-Path $base "生产计划助手") "plans"
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $file = Join-Path $dir ($name + ".json"); $part = Join-Path $dir ($name + "." + $PID + ".tmp")
    [IO.File]::WriteAllText($part, $json, (New-Object System.Text.UTF8Encoding($false)))
    for ($i = 0; ; $i++) {
      # 排版工具正好在读：等一下再换
      try { if (Test-Path -LiteralPath $file) { [IO.File]::Replace($part, $file, [NullString]::Value) } else { [IO.File]::Move($part, $file) }; break }
      catch { if ($i -ge 10) { throw }; Start-Sleep -Milliseconds 200 }
    }
    # 半个月前的清单、断电留下的临时文件
    foreach ($f in @(Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}_[0-9a-z]{1,16}(\.json|\.\d+\.tmp)$' })) {
      if ($f.LastWriteTime -lt (Get-Date).AddDays(-15) -or ($f.Extension -eq ".tmp" -and $f.LastWriteTime -lt (Get-Date).AddHours(-1))) { try { [IO.File]::Delete($f.FullName) } catch {} }
    }
    Send-Msg @{ type = "done"; ok = $true; status = "saved" }
  } catch { Send-Msg @{ type = "done"; ok = $false; status = "error"; text = $_.Exception.Message } }
  exit
}
# 自动更新：看有没有新版 / 换上新版 / 新版报到（都在 update.ps1 里）。
# 放在另一条线上做，这里看着时间：不管卡在哪（找代理、杀毒软件、磁盘），到点就告诉插件停在哪一步，然后把自己关掉，不留下占着文件的进程。
if ($msg.type -like "update-*") {
  $limits = @{ "update-check" = 60; "update-apply" = 60; "update-confirm" = 35 }
  $limit = 60
  if ($limits.ContainsKey([string]$msg.type)) { $limit = $limits[[string]$msg.type] }
  if ($env:HY_UPDATE_LIMIT) { $limit = [int]$env:HY_UPDATE_LIMIT }     # 只给自动测试用
  $sync = [hashtable]::Synchronized(@{ step = "" })
  $said = ""
  $ps = [PowerShell]::Create()
  $null = $ps.AddCommand((Join-Path $PSScriptRoot "update.ps1")).AddParameter("Action", ([string]$msg.type).Substring(7)).AddParameter("Running", [string]$msg.running).AddParameter("Version", [string]$msg.version).AddParameter("ZipB64", [string]$msg.zip).AddParameter("Force", [bool]$msg.force).AddParameter("Sync", $sync)
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $work = $ps.BeginInvoke()
  while (-not $work.AsyncWaitHandle.WaitOne(200)) {
    if ($sync["step"] -ne $said) { $said = [string]$sync["step"]; Send-Msg @{ type = "progress"; text = $said } }
    if ($clock.Elapsed.TotalSeconds -ge $limit) {
      $at = $said
      if (-not $at) { $at = "开始" }
      Send-Msg @{ type = "done"; ok = $false; status = "slow"; text = "更新停在「$at」，$limit 秒没有做完，已经停下。插件照常用，10 分钟后自己再试。" }
      Start-Sleep -Milliseconds 300
      [Diagnostics.Process]::GetCurrentProcess().Kill()
    }
  }
  try {
    $r = @($ps.EndInvoke($work)) | Select-Object -Last 1
    if (-not $r) { throw "没有结果" }
    Send-Msg @{ type = "done"; ok = $true; status = [string]$r.status; version = [string]$r.version; probe = [string]$r.probe; text = [string]$r.text }
  } catch {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    Send-Msg @{ type = "done"; ok = $false; status = "error"; text = "自动更新出错：" + $e.Message }
  }
  exit
}
if ($msg.type -eq "run") {
  $lines = New-Object System.Collections.Generic.List[string]
  $sink = { param($t) $lines.Add([string]$t); Send-Msg @{ type = "log"; text = [string]$t } }
  # 进度只显示、不记进最后的结果（转PS 时会一直变）
  $prog = { param($t) Send-Msg @{ type = "progress"; text = [string]$t } }
  # 每个压缩包弄成什么样（插件按计划记账用）
  $plans = New-Object System.Collections.Generic.List[object]
  $report = { param($r) $plans.Add($r) }
  $ask = @{}
  $dl = ""
  if ($msg.downloads) { $dl = [string]$msg.downloads }
  try {
    $null = & (Join-Path $PSScriptRoot "zhengli_zhuanps.ps1") -NoPause -Out $sink -Progress $prog -Downloads $dl -Check:([bool]$msg.check) -Quiet:([bool]$msg.quiet) -Wait:([bool]$msg.wait) -DatesJson ([string]$msg.dates) -ExpectJson ([string]$msg.expect) -FoldersJson ([string]$msg.folders) -AgainJson ([string]$msg.again) -Report $report -Ask $ask
    Send-Msg @{ type = "done"; ok = $true; text = ($lines -join "`n"); plans = $plans.ToArray(); needPs = $ask }
  } catch {
    Send-Msg @{ type = "done"; ok = $false; text = (($lines -join "`n") + "`n出错：" + $_.Exception.Message) }
  }
}
