@echo off
setlocal
set "HY_EXT_ID="
set "HY_BAT=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$t = [IO.File]::ReadAllText($env:HY_BAT, [Text.Encoding]::UTF8); $f = Join-Path $env:TEMP 'hy_plan_setup.ps1'; [IO.File]::WriteAllText($f, $t.Substring($t.IndexOf('# ==== ' + 'setup ====')), (New-Object Text.UTF8Encoding($true))); & $f"
exit /b
# ==== setup ====
# 上面几行把下面这一段存成临时脚本再运行。
# 旁边就有插件文件（安装文件放在插件文件夹里）就用旁边的；没有就到公开的安装包仓库下载最新版。
# 然后运行插件里的 local_helper\install.ps1，由它安装插件和本地助手。不需要管理员权限。
$ErrorActionPreference = "Stop"
$url = "https://codeload.github.com/MARKYangL/production-plan-helper-release/zip/refs/heads/main"
if ($env:HY_UPDATE_TEST) { $url = $env:HY_UPDATE_TEST + "/main.zip" }     # 只给自动测试用
$quiet = [bool]$env:HY_SETUP_QUIET                                          # 只给自动测试用
$work = Join-Path ([IO.Path]::GetTempPath()) ("hy_plan_" + [guid]::NewGuid().ToString("N"))
try { $Host.UI.RawUI.WindowTitle = "安装打印计划插件" } catch {}
try {
  $ext = Split-Path -Parent $env:HY_BAT
  if (-not (Test-Path -LiteralPath (Join-Path $ext "local_helper/install.ps1")) -or -not (Test-Path -LiteralPath (Join-Path $ext "manifest.json"))) {
    Write-Host "正在下载最新版的插件…"
    $null = New-Item -ItemType Directory -Force -Path $work
    $zip = Join-Path $work "new.zip"
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    try { (New-Object Net.WebClient).DownloadFile($url, $zip) }
    catch { throw "连不上 GitHub，没下载成。看看网络，过一会儿再双击一次。电脑上原来的插件没有动" }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    try { [IO.Compression.ZipFile]::ExtractToDirectory($zip, (Join-Path $work "new"), [Text.Encoding]::UTF8) }
    catch { throw "下载的文件不完整，再双击一次。电脑上原来的插件没有动" }
    $ext = @(Get-ChildItem -LiteralPath (Join-Path $work "new") -Directory | ForEach-Object { Join-Path $_.FullName "extension" })[0]
    if (-not (Select-String -LiteralPath (Join-Path $ext "local_helper/install.ps1") -Pattern "Select-Folder" -SimpleMatch -Quiet)) { throw "网上的安装包还是旧版，不能用这个安装文件" }
  }
  & (Join-Path $ext "local_helper/install.ps1") -ExtId ([string]$env:HY_EXT_ID) -NoPause:$quiet
} catch {
  Write-Host ""
  Write-Host ("没有装好：" + $_.Exception.Message + "。")
  if (-not $quiet) { Read-Host "按回车关闭" | Out-Null }
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
}
