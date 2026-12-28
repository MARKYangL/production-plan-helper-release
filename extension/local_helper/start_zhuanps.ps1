# 叫 Photoshop 开始转PS，不用人点确定（由 zhengli_zhuanps.ps1 在后台另开一个窗口运行，窗口是隐藏的）
#
# 以前是让 Photoshop 从外面打开脚本文件（Photoshop.exe 脚本.jsx），这样 Photoshop 每次都会先问「要不要运行这个脚本」。
# 1. 现在用 Photoshop 自己的自动化接口（COM 的 DoJavaScriptFile）直接叫它运行，它不会问。不改 Photoshop 的任何设置。
# 2. 接口用不了（没登记、权限不同等）时，改成打开脚本文件；脚本放在「文档\Adobe Scripts」，这是 Adobe 指定的放可信脚本的文件夹。
#    万一还是会问，点「是」就行，和以前一样。
# DoJavaScriptFile 要等整批图转完才返回，所以单独一个进程运行；转到哪儿了由 zhengli_zhuanps.ps1 看 PSD 和记号文件。
param(
  [string]$Jsx,                    # 要运行的脚本
  [string]$Photoshop,              # Photoshop.exe
  [string]$ProgIds = "",           # 依次试的接口名，逗号隔开
  [int]$Major = 0,                 # 选好的 Photoshop 的主版本号（CS3 是 10）；叫来的是别的版本就不用。0 = 不核对
  [string]$StartPath,              # 脚本一开始运行就会写这个文件
  [string]$MarkPath,               # 脚本结束（或出错）时写这个文件
  [string]$HowPath,                # 这里写给 zhengli_zhuanps.ps1 看：DONE = 叫过了；BUSY = Photoshop 正忙；FILE 原因 = 改成打开脚本文件了
  [int]$BusySeconds = 90,          # Photoshop 正忙或开着提示框时，最多等这么久
  [int]$RetryMs = 1500,
  [string]$ScriptsDir = ""         # 可信脚本文件夹（不填就是 文档\Adobe Scripts）
)
$ErrorActionPreference = "Stop"

function Write-Text([string]$path, [string]$text) {
  try { [IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false))) } catch {}
}

# 错误里一层层找：是不是“Photoshop 正忙 / 开着提示框 / 还在启动”，等一等再试就行
function Test-Busy($err) {
  $e = $err.Exception
  while ($e) {
    # RPC_E_SERVERCALL_RETRYLATER、RPC_E_CALL_REJECTED、CO_E_SERVER_EXEC_FAILURE
    if (@(-2147417846, -2147418111, -2146959355) -contains $e.HResult) { return $true }
    $e = $e.InnerException
  }
  return $false
}

# 有的版本不告诉 PowerShell 自己有哪些功能，直接写 $app.xxx 会说没有；换成按名字叫，一样能用
function Get-PsVersion($app) {
  $v = ""
  try { $v = [string]$app.Version } catch { if (Test-Busy $_) { throw } }
  if (-not $v) { try { $v = [string]$app.GetType().InvokeMember("Version", [Reflection.BindingFlags]::GetProperty, $null, $app, $null) } catch { if (Test-Busy $_) { throw } } }
  return $v
}
function Invoke-Jsx($app) {
  # 三个参数都写上：脚本、给脚本的参数（没有）、1 = 出错时不要打开调试器
  [object[]]$none = @()
  try { $null = $app.DoJavaScriptFile([string]$Jsx, $none, 1) }
  catch {
    if ($_.FullyQualifiedErrorId -notmatch 'MethodNotFound') { throw }
    $null = $app.GetType().InvokeMember("DoJavaScriptFile", [Reflection.BindingFlags]::InvokeMethod, $null, $app, [object[]]@([string]$Jsx, $none, 1))
  }
}

$deadline = (Get-Date).AddSeconds($BusySeconds)
$reason = "没找到 Photoshop 的自动化接口"
foreach ($id in @($ProgIds -split "," | Where-Object { $_ })) {
  while ($true) {
    $app = $null
    $again = $false
    try {
      $app = New-Object -ComObject $id
      if ($Major) {
        $v = Get-PsVersion $app
        if ($v -match '^(\d+)' -and [int]$matches[1] -ne $Major) { $reason = "叫来的是另一个版本的 Photoshop（$v）"; break }
      }
      Invoke-Jsx $app
      Write-Text $HowPath "DONE"
      return
    } catch {
      $reason = $_.Exception.Message
      if (Test-Path -LiteralPath $StartPath) {
        # 脚本已经开始跑了才出的错（比如 Photoshop 中途关掉了）：不能再叫一遍，留个记号说明原因，没转好的下次再转
        if (-not (Test-Path -LiteralPath $MarkPath)) { Write-Text $MarkPath ("ERROR Photoshop 中途断开了：" + $reason) }
        return
      }
      if ((Test-Busy $_) -and (Get-Date) -lt $deadline) { $again = $true }
    } finally {
      if ($null -ne $app) { try { $null = [Runtime.InteropServices.Marshal]::ReleaseComObject($app) } catch {} }
    }
    if (-not $again) { break }
    Write-Text $HowPath "BUSY"
    Start-Sleep -Milliseconds $RetryMs
  }
}

# 接口用不了：打开脚本文件
$open = $Jsx
try {
  if (-not $ScriptsDir) {
    $docs = [Environment]::GetFolderPath("MyDocuments")
    if ($docs) { $ScriptsDir = Join-Path $docs "Adobe Scripts" }
  }
  if ($ScriptsDir) {
    if (-not (Test-Path -LiteralPath $ScriptsDir)) { New-Item -ItemType Directory -Force -Path $ScriptsDir | Out-Null }
    $copy = Join-Path $ScriptsDir ([IO.Path]::GetFileName($Jsx))
    Copy-Item -LiteralPath $Jsx -Destination $copy -Force
    $open = $copy
  }
} catch {}
Write-Text $HowPath ("FILE " + ($reason -replace '\s+', ' '))
# 工作目录设成 Photoshop 自己的目录：否则 Photoshop 会占着插件的 local_helper 文件夹，更新插件时删不掉
Start-Process -FilePath $Photoshop -ArgumentList ('"{0}"' -f $open) -WorkingDirectory (Split-Path -Parent $Photoshop)
