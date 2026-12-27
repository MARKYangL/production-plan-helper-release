# 安装打印计划插件和本地助手（一次做完，不需要管理员权限）。「安装打印计划插件.bat」和「安装本地助手.bat」都运行它。
#   1）找到浏览器正在用的插件文件夹；没装过就放到「用户文件夹\打印计划插件」。已经有的就地更新，不会多出第二份
#   2）在当前用户的注册表里登记本地助手（整理转PS、自动更新要用）
#   3）浏览器里还没有这个插件：一步一步带着加载，加载好了会自己认出来
# 可以重复运行：装坏了、插件文件夹换了位置，再双击一次就行。
param(
  [string[]]$UserDataDirs = @(),
  [string]$ExtId = "",            # 从插件里点「安装助手」得到的安装文件会带上：正在用的就是这个 ID 的插件
  [string]$HostPath = "",
  [string]$ManifestDir = "",
  [string]$NewFolder = "",        # 没装过时放哪里
  [int]$WaitSeconds = 900,        # 等浏览器加载插件，最多等多久
  [switch]$NoRegistry,
  [switch]$NoPause                # 不问、不等、不开浏览器
)
$ErrorActionPreference = "Stop"
$name = "com.haoyipod.zhuanps"
$OnWindows = ($env:OS -eq "Windows_NT")
$source = Split-Path $PSScriptRoot -Parent
# 登记文件放在插件文件夹外面的固定位置：更新插件时删掉旧文件夹、重新解压也不会丢，不用重装
if (-not $ManifestDir) {
  if ($env:LOCALAPPDATA) { $ManifestDir = Join-Path $env:LOCALAPPDATA "生产计划助手" } else { $ManifestDir = $PSScriptRoot }
}
$manifestPath = Join-Path $ManifestDir "$name.json"
if (-not $NewFolder) { $NewFolder = Join-Path ([Environment]::GetFolderPath("UserProfile")) "打印计划插件" }
$browsers = @(
  @{ name = "Chrome"; exe = "chrome.exe"; prog = "ChromeHTML*"; data = "Google\Chrome\User Data"; url = "chrome://extensions"; dev = "开发者模式"; load = "加载已解压的扩展程序" },
  @{ name = "Edge"; exe = "msedge.exe"; prog = "MSEdgeHTM*"; data = "Microsoft\Edge\User Data"; url = "edge://extensions"; dev = "开发人员模式"; load = "加载解压缩的扩展" }
)
if (-not $UserDataDirs.Count -and $env:LOCALAPPDATA) { $UserDataDirs = @($browsers | ForEach-Object { Join-Path $env:LOCALAPPDATA $_.data }) }

function Norm([string]$p) { return ([IO.Path]::GetFullPath($p)).TrimEnd('\', '/').ToLowerInvariant() }
function Stop-Here([string]$text) {
  Write-Host ""
  Write-Host $text
  if (-not $NoPause) { Read-Host "按回车关闭" | Out-Null }
  exit 1
}

function Read-Json([string]$file) {
  # 浏览器开着时也能读
  $fs = New-Object IO.FileStream($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
  try { $text = (New-Object IO.StreamReader($fs, [Text.Encoding]::UTF8)).ReadToEnd() } finally { $fs.Dispose() }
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

# 这个文件夹里是不是这个插件；是就返回版本号，不是返回 ""
function Get-PluginVersion([string]$folder) {
  try {
    $m = Read-Json (Join-Path $folder "manifest.json")
    if ((Get-Prop $m "name") -eq "生产计划组别统计") { return [string](Get-Prop $m "version") }
  } catch {}
  return ""
}

# 浏览器里加载着的这个插件：每个是 @{ id; path }（同一个文件夹可能 Chrome、Edge 都在用）
function Find-Loaded {
  foreach ($u in $UserDataDirs) {
    if (-not $u -or -not (Test-Path -LiteralPath $u)) { continue }
    foreach ($prof in Get-ChildItem -LiteralPath $u -Directory) {
      foreach ($f in @("Secure Preferences", "Preferences")) {
        $pf = Join-Path $prof.FullName $f
        if (-not (Test-Path -LiteralPath $pf)) { continue }
        try {
          $settings = Get-Prop (Get-Prop (Read-Json $pf) "extensions") "settings"
          foreach ($id in (Get-Keys $settings)) {
            $path = [string](Get-Prop (Get-Prop $settings $id) "path")
            if ($path -and [IO.Path]::IsPathRooted($path) -and (Get-PluginVersion $path)) { @{ id = [string]$id; path = $path } }
          }
        } catch {}
      }
    }
  }
}

# 浏览器给「加载已解压」的插件的 ID 是按文件夹路径算出来的（Chromium 的 crx_file::id_util::GenerateIdForPath）。
# 所以还没加载就能先登记好本地助手
function Get-PathId([string]$path) {
  $path = $path.TrimEnd('\', '/')
  if ($path -match '^[a-z]:') { $path = $path.Substring(0, 1).ToUpperInvariant() + $path.Substring(1) }
  if ($OnWindows) { $bytes = [Text.Encoding]::Unicode.GetBytes($path) } else { $bytes = [Text.Encoding]::UTF8.GetBytes($path) }
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $hash = $sha.ComputeHash($bytes) } finally { $sha.Dispose() }
  $id = ""
  for ($i = 0; $i -lt 16; $i++) { $id += [char](97 + ($hash[$i] -shr 4)); $id += [char](97 + ($hash[$i] -band 15)) }
  return $id
}

# 以前登记过的本地助手：在哪个插件文件夹、允许哪些 ID
function Read-Registered {
  $r = @{ folder = ""; ids = @() }
  try {
    $m = Read-Json $manifestPath
    $r.ids = @(@(Get-Prop $m "allowed_origins") | ForEach-Object { if ([string]$_ -match '^chrome-extension://([a-p]{32})/$') { $Matches[1] } })
    $dir = Split-Path -Parent (Split-Path -Parent ([string](Get-Prop $m "path")))
    if (Get-PluginVersion $dir) { $r.folder = $dir }
  } catch {}
  return $r
}

# 用哪个文件夹。先认浏览器正在用的，免得装出第二份
function Select-Folder($loaded, $reg) {
  if ($ExtId) {
    $hit = @($loaded | Where-Object { $_.id -eq $ExtId })
    if ($hit.Count) { return $hit[0].path }
    foreach ($p in @($source, $reg.folder, $NewFolder)) { if ($p -and (Get-PluginVersion $p) -and (Get-PathId $p) -eq $ExtId) { return $p } }
    if ($NoPause) { return "" }
    Write-Host "插件装在这台电脑上，但没找到它的文件夹。"
    $typed = (Read-Host "请把插件文件夹（里面有 manifest.json）拖到这个窗口里，再按回车").Trim().Trim('"')
    if ($typed -and (Get-PluginVersion $typed)) { return [IO.Path]::GetFullPath($typed) }
    return ""
  }
  $here = @($loaded | Where-Object { (Norm $_.path) -eq (Norm $source) })
  if ($here.Count) { return $here[0].path }
  if ($reg.folder) {
    $same = @($loaded | Where-Object { (Norm $_.path) -eq (Norm $reg.folder) })
    if ($same.Count) { return $same[0].path }
  }
  if ($loaded.Count) { return @($loaded | Sort-Object { [version](Get-PluginVersion $_.path) } -Descending)[0].path }
  if ($reg.folder) { return $reg.folder }
  # 那个位置已经有别的东西就换个名字
  $p = $NewFolder
  for ($i = 2; (Test-Path -LiteralPath $p) -and -not (Get-PluginVersion $p) -and @(Get-ChildItem -LiteralPath $p -Force).Count; $i++) { $p = "$NewFolder$i" }
  return $p
}

function Register-Helper([string]$folder, $loaded, $oldIds) {
  $ids = New-Object System.Collections.Generic.List[string]
  $mine = @($loaded | Where-Object { (Norm $_.path) -eq (Norm $folder) } | ForEach-Object { $_.id })
  foreach ($id in @($mine + $ExtId + (Get-PathId $folder) + $oldIds)) { if ($id -and -not $ids.Contains($id)) { $ids.Add($id) } }
  $hostFile = $HostPath
  if (-not $hostFile) { $hostFile = Join-Path (Join-Path $folder "local_helper") "host.bat" }
  $manifest = [ordered]@{
    name = $name
    description = "生产计划组别统计 - 整理转PS 本地助手"
    path = $hostFile
    type = "stdio"
    allowed_origins = @($ids | ForEach-Object { "chrome-extension://$_/" })
  }
  New-Item -ItemType Directory -Force -Path $ManifestDir | Out-Null
  [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))
  if ($OnWindows -and -not $NoRegistry) {
    foreach ($key in @("HKCU:\Software\Google\Chrome\NativeMessagingHosts\$name", "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$name")) {
      New-Item -Path $key -Force | Out-Null
      Set-Item -Path $key -Value $manifestPath
    }
  }
}

function Copy-Text([string]$text) { try { Set-Clipboard -Value $text; return "（已经复制好）" } catch { return "" } }

# 装到哪个浏览器：平时打开网页用的那个；看不出来就用装了的第一个
function Get-Browser {
  $have = @($browsers | Where-Object { $e = $_.exe; @("HKCU:", "HKLM:") | Where-Object { Test-Path "$_\Software\Microsoft\Windows\CurrentVersion\App Paths\$e" } })
  if (-not $have.Count) { $have = $browsers }
  $prog = ""
  try { $prog = [string](Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice").ProgId } catch {}
  $usual = @($have | Where-Object { $prog -like $_.prog })
  if ($usual.Count) { return $usual[0] }
  return $have[0]
}
# 等人把「扩展」页面打开：从浏览器窗口的标题看得出来，看到了自己往下走；看不出来的（别的语言）按回车
function Wait-Page($b) {
  if ([Console]::IsInputRedirected) { Read-Host "         打开后在这里按回车" | Out-Null; return }
  for ($t = 0; $t -lt $WaitSeconds * 2; $t++) {
    $p = [IO.Path]::GetFileNameWithoutExtension($b.exe)
    if (@(Get-Process -Name $p -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -match '^(管理)?(扩展|擴充|Extensions)' }).Count) { return }
    while ([Console]::KeyAvailable) { if ([Console]::ReadKey($true).Key -eq "Enter") { return } }
    Start-Sleep -Milliseconds 500
  }
}
# 带着在浏览器里加载插件；浏览器不允许别的程序替你点这几下。返回加载好的插件，没等到返回 $null
function Wait-Loaded([string]$folder) {
  $b = Get-Browser
  $copied = Copy-Text $b.url
  try { Start-Process -FilePath $b.exe -ArgumentList "--new-window", "about:blank" } catch { Write-Host "请自己打开 $($b.name)。" }
  Write-Host ""
  Write-Host "还要在 $($b.name) 里点几下（浏览器不让别的程序代点），只有这台电脑第一次装才要。"
  Write-Host ""
  Write-Host "第 1 步：在 $($b.name) 最上面的地址栏里按 Ctrl+V，再按回车$copied"
  Write-Host "         $($b.url)"
  Write-Host "         打开了「扩展」页面，这里会自己往下走；没动就在这里按回车"
  Wait-Page $b
  $copied = Copy-Text $folder
  Write-Host ""
  Write-Host "第 2 步：在「扩展」页面打开「$($b.dev)」的开关，点「$($b.load)」"
  Write-Host ""
  Write-Host "第 3 步：在弹出的窗口里按 Ctrl+V，点「选择文件夹」$copied"
  Write-Host "         $folder"
  Write-Host ""
  Write-Host "正在等浏览器装好插件，装好后这里会自己往下走（可能要等十几秒）…"
  for ($t = 0; $t -lt $WaitSeconds; $t += 3) {
    $now = @(Find-Loaded)
    if ($now.Count) { return ,$now }
    Start-Sleep -Seconds 3
  }
  return $null
}

# ---------------- 开始 ----------------
if ($ExtId -and $ExtId -notmatch '^[a-p]{32}$') { $ExtId = "" }
$loaded = @(Find-Loaded)
$reg = Read-Registered
$target = Select-Folder $loaded $reg
if (-not $target) { Stop-Here "没有找到插件文件夹，没有安装。请打开插件文件夹，双击里面的「安装打印计划插件.bat」。" }

$status = "latest"; $version = Get-PluginVersion $target
if ((Norm $target) -ne (Norm $source)) {
  try { $r = & (Join-Path $PSScriptRoot "update.ps1") -Action install -Target $target | Select-Object -Last 1 }
  catch { Stop-Here "插件文件没放好：$($_.Exception.Message)。关掉正在打开插件文件夹的窗口，再双击一次安装文件。" }
  if (@("installed", "updated", "latest") -notcontains $r.status) { Stop-Here "$($r.text)" }
  $status = $r.status; $version = $r.version
}
Register-Helper $target $loaded $reg.ids
Write-Host "插件 $version 和本地助手都放好了：$target"

$isLoaded = @($loaded | Where-Object { (Norm $_.path) -eq (Norm $target) }).Count -or ($ExtId -ne "")
if (-not $isLoaded -and -not $NoPause) {
  $now = Wait-Loaded $target
  if ($now) {
    # 选的可能是另一份：以浏览器里真正加载的为准
    if (-not @($now | Where-Object { (Norm $_.path) -eq (Norm $target) }).Count) { $target = $now[0].path }
    Register-Helper $target $now $reg.ids
    $loaded = $now
    Write-Host ""
    Write-Host "全部装好了。打开公司后台的生产计划页面，点浏览器右上角的插件图标就能用。"
    Write-Host "  「$(@($browsers | ForEach-Object { $_.dev }) -join '/')」要一直开着；这个文件夹不要移动、不要删：$target"
  } else { Write-Host "还没看到浏览器装好插件。照上面第 2、3 步做完就能用，本地助手已经登记好，不用再装。" }
}
elseif ($status -eq "updated") {
  Write-Host "插件文件已经更新到 $version。最后一步：浏览器的「扩展」页面，在「生产计划组别统计」上点一次「重新加载」，公司网页按 F5。"
}
elseif ($isLoaded) { Write-Host "装好了，回到浏览器就能用，不用重启浏览器。" }
else { Write-Host "还差一步：在浏览器的「扩展」页面打开「开发者模式」，点「加载已解压的扩展程序」，选上面这个文件夹。" }

$others = @($loaded | Where-Object { (Norm $_.path) -ne (Norm $target) } | ForEach-Object { $_.path } | Select-Object -Unique)
if ($others.Count) { Write-Host "注意：浏览器里还有一份插件装在 $($others -join '、')。本地助手只管上面那一份，请在「扩展」页面把多出来的移除，只留一份。" }
Write-Host "以后有新版会自己更新。"
if (-not $NoPause) { Read-Host "按回车关闭" | Out-Null }
