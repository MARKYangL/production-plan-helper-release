# 安装本地助手：让浏览器插件可以调用“整理转PS”（只需运行一次；插件文件夹换位置后再运行一次）
# 做两件事：1）找出这个插件在 Chrome/Edge 里的 ID；2）在当前用户的注册表里登记本地助手（不需要管理员权限）
param(
  [string[]]$UserDataDirs = @(),
  [string]$ExtId = "",
  [string]$HostPath = "",
  [string]$ManifestDir = "",
  [switch]$NoRegistry,
  [switch]$NoPause
)
$ErrorActionPreference = "Stop"
$name = "com.haoyipod.zhuanps"
$helper = $PSScriptRoot
$ext = Split-Path $helper -Parent
if (-not $HostPath) { $HostPath = Join-Path $helper "host.bat" }
# 登记文件放在插件文件夹外面的固定位置：更新插件时删掉旧文件夹、重新解压也不会丢，不用重装
if (-not $ManifestDir) {
  if ($env:LOCALAPPDATA) { $ManifestDir = Join-Path $env:LOCALAPPDATA "生产计划助手" } else { $ManifestDir = $helper }
}
if (-not $UserDataDirs.Count) {
  $UserDataDirs = @((Join-Path $env:LOCALAPPDATA "Google\Chrome\User Data"), (Join-Path $env:LOCALAPPDATA "Microsoft\Edge\User Data"))
}

function Norm([string]$p) { return ([IO.Path]::GetFullPath($p)).TrimEnd('\', '/').ToLowerInvariant() }

function Read-Json([string]$file) {
  $text = [IO.File]::ReadAllText($file, [Text.Encoding]::UTF8)
  try {
    Add-Type -AssemblyName System.Web.Extensions
    $js = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $js.MaxJsonLength = [int]::MaxValue
    return $js.DeserializeObject($text)
  } catch {
    # PowerShell 5.1 没有 -AsHashtable，这里得到的是对象，下面用 Get-Prop / Get-Keys 统一读取
    return ($text | ConvertFrom-Json)
  }
}

function Get-Prop($o, [string]$name) {
  if ($null -eq $o) { return $null }
  if ($o -is [System.Collections.IDictionary]) { return $o[$name] }
  $p = $o.PSObject.Properties[$name]
  if ($p) { return $p.Value }
  return $null
}
function Get-Keys($o) {
  if ($null -eq $o) { return @() }
  if ($o -is [System.Collections.IDictionary]) { return @($o.Keys) }
  return @($o.PSObject.Properties | ForEach-Object { $_.Name })
}

# 在浏览器配置里找“路径 = 这个插件文件夹”的扩展，取它的 ID
$target = Norm $ext
$ids = New-Object System.Collections.Generic.List[string]
if ($ExtId) { $ids.Add($ExtId) }
foreach ($u in $UserDataDirs) {
  if (-not $u -or -not (Test-Path -LiteralPath $u)) { continue }
  foreach ($prof in Get-ChildItem -LiteralPath $u -Directory) {
    foreach ($f in @("Secure Preferences", "Preferences")) {
      $pf = Join-Path $prof.FullName $f
      if (-not (Test-Path -LiteralPath $pf)) { continue }
      try {
        $j = Read-Json $pf
        $settings = Get-Prop (Get-Prop $j "extensions") "settings"
        if (-not $settings) { continue }
        foreach ($id in (Get-Keys $settings)) {
          $path = Get-Prop (Get-Prop $settings $id) "path"
          if ($path -and ((Norm $path) -eq $target) -and -not $ids.Contains($id)) { $ids.Add($id) }
        }
      } catch {}
    }
  }
}

if ($ids.Count -eq 0) {
  Write-Host "没有自动找到这个插件的 ID。"
  Write-Host "请打开浏览器的扩展管理页（chrome://extensions 或 edge://extensions），打开「开发者模式」，"
  Write-Host "在「生产计划组别统计」下面能看到一串 32 位小写字母的 ID，复制粘贴到这里："
  $typed = (Read-Host "扩展 ID").Trim()
  if ($typed -notmatch '^[a-p]{32}$') { Write-Host "ID 格式不对（应为 32 个 a～p 的小写字母），没有安装。"; if (-not $NoPause) { Read-Host "按回车关闭" | Out-Null }; exit 1 }
  $ids.Add($typed)
}

$manifest = [ordered]@{
  name = $name
  description = "生产计划组别统计 - 整理转PS 本地助手"
  path = $HostPath
  type = "stdio"
  allowed_origins = @($ids | ForEach-Object { "chrome-extension://$_/" })
}
New-Item -ItemType Directory -Force -Path $ManifestDir | Out-Null
$manifestPath = Join-Path $ManifestDir "$name.json"
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))

if (-not $NoRegistry) {
  foreach ($key in @("HKCU:\Software\Google\Chrome\NativeMessagingHosts\$name", "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$name")) {
    New-Item -Path $key -Force | Out-Null
    Set-Item -Path $key -Value $manifestPath
  }
}

Write-Host "本地助手安装好了。以后更新插件（覆盖或重新解压到同一个文件夹）都不用再装。"
Write-Host ("插件 ID：{0}" -f ($ids -join "、"))
Write-Host "现在回到浏览器，点「下载」后会自动整理转PS；也可以在插件右上角「⋯」菜单里点「手动整理转PS」（浏览器不用重启）。"
if (-not $NoPause) { Read-Host "按回车关闭" | Out-Null }
