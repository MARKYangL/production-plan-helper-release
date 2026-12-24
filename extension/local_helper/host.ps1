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
# 自动更新：看有没有新版 / 换上新版 / 新版报到（都在 update.ps1 里）
if ($msg.type -like "update-*") {
  try {
    $r = & (Join-Path $PSScriptRoot "update.ps1") -Action ([string]$msg.type).Substring(7) -Running ([string]$msg.running) -Version ([string]$msg.version) -Force:([bool]$msg.force) | Select-Object -Last 1
    Send-Msg @{ type = "done"; ok = $true; status = [string]$r.status; version = [string]$r.version; probe = [string]$r.probe; text = [string]$r.text }
  } catch {
    Send-Msg @{ type = "done"; ok = $false; status = "error"; text = "自动更新出错：" + $_.Exception.Message }
  }
  exit
}
if ($msg.type -eq "run") {
  $lines = New-Object System.Collections.Generic.List[string]
  $sink = { param($t) $lines.Add([string]$t); Send-Msg @{ type = "log"; text = [string]$t } }
  # 进度只显示、不记进最后的结果（转PS 时会一直变）
  $prog = { param($t) Send-Msg @{ type = "progress"; text = [string]$t } }
  $dl = ""
  if ($msg.downloads) { $dl = [string]$msg.downloads }
  try {
    $null = & (Join-Path $PSScriptRoot "zhengli_zhuanps.ps1") -NoPause -Out $sink -Progress $prog -Downloads $dl -Check:([bool]$msg.check) -Quiet:([bool]$msg.quiet) -Wait:([bool]$msg.wait) -DatesJson ([string]$msg.dates)
    Send-Msg @{ type = "done"; ok = $true; text = ($lines -join "`n") }
  } catch {
    Send-Msg @{ type = "done"; ok = $false; text = (($lines -join "`n") + "`n出错：" + $_.Exception.Message) }
  }
}
