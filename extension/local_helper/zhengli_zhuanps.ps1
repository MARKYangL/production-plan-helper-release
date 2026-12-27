# 一键整理转PS
# 1. 找“下载”文件夹里最近 24 小时下载的计划压缩包（名字像“甲-4，示例计划-123456【某某仓库】.zip”）
# 2. 按计划日期建“提前打印M.D”文件夹，按组（八组、九组、红组……）解压进去
#    计划日期：优先读压缩包的下载地址（…/ziptemp/20261216/…），读不到就用北京时间的当天日期
# 3. 解压好的压缩包移到“已解压压缩包”文件夹，下次不会重复处理
# 4. 打开 Photoshop，用“默认动作 → 转PS”批处理这次新解压的图片（只处理新图，不会重复转）
#    之前解压了但还没转成 PSD 的图片（比如上次 Photoshop 没转完）会记在一个清单里，这次一起转
param(
  [string]$Downloads = "",
  [int]$Hours = 24,
  [switch]$NoPhotoshop,
  [switch]$NoPause,
  [scriptblock]$Out = $null,       # 由本地助手调用时，每行结果交给插件显示
  [switch]$Check,                  # 自检：只检查环境，不解压、不转PS
  [switch]$Quiet,                  # 插件调用：Photoshop 转完不弹「完成」提示框（提示框不点掉会卡住下一批）；出错仍然提示
  [switch]$Wait,                   # 插件调用：等 Photoshop 转完再结束，转的时候报告进度
  [scriptblock]$Progress = $null,  # 等的时候，进度交给它显示
  [int]$IdleSeconds = 180,         # 等的时候，这么久没有新的 PSD 出来就不等了
  [int]$PollMs = 1500,             # 等的时候，隔多久看一次
  [string]$Photoshop = "",         # 指定 Photoshop 程序（不填就自动找；也可以用环境变量 ZHUANPS_PHOTOSHOP 指定）
  [string]$StateDir = "",
  [string]$ExpectJson = "",        # 插件给的：这次一定要整理到的压缩包（完整路径，一个 JSON 数组）；不在下载文件夹里的也整理
  [string]$FoldersJson = "",       # 插件给的：数一数这些计划文件夹里还有几张没转成 PSD
  [string]$AgainJson = "",         # 插件给的：你点了「再试一次」，这些计划文件夹里没转成的重新转（试过两次的也转）
  [scriptblock]$Report = $null,    # 每个压缩包弄成什么样，交给插件记账
  [string]$DatesJson = ""          # 插件给的「压缩包名 → 计划日期(M.D)」，最准；没有时才看下载地址           # 放「还没转好的图片清单」的文件夹（不填就用 本机应用数据\生产计划助手）
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Say([string]$text) { if ($Out) { & $Out $text } else { Write-Host $text } }
# 进度（不停变化的那种）：由插件调用时交给插件显示，不记进最后的结果里
function Step([string]$text) { if ($Progress) { & $Progress $text } elseif (-not $Out) { Write-Host $text } }

$ActionSet = "默认动作"
$ActionName = "转PS"

function Get-DownloadsFolder {
  if ($Downloads) { return $Downloads }
  try {
    $p = (New-Object -ComObject Shell.Application).NameSpace("shell:Downloads").Self.Path
    if ($p -and (Test-Path -LiteralPath $p)) { return $p }
  } catch {}
  return (Join-Path $env:USERPROFILE "Downloads")
}

# 组别规则和浏览器扩展里的统计规则一致
function Get-GroupName([string]$plan) {
  $code = ""; $desc = $plan
  $m = [regex]::Match($plan, '^([^，,]+)[，,](.*)$')
  if ($m.Success) { $code = $m.Groups[1].Value; $desc = $m.Groups[2].Value }
  $o = [regex]::Match($desc, '([一二三四五六七八九十]+|\d+)组')
  if ($o.Success) { return ($o.Groups[1].Value + "组") }
  foreach ($k in @("小组", "大组", "甲组", "红组", "白组", "特殊组")) { if ($desc.Contains($k)) { return $k } }
  if ($code -match 'GOFO-丙-\d+') { return "丙组" }
  if ($code -match 'CBS-丁-\d+') { return "丁组" }
  return "其他"
}

# 压缩包名 → 计划名：去掉末尾的“-6位数字【仓库】”和浏览器加的“ (1)”
function Get-PlanName([string]$baseName) {
  $n = $baseName -replace '\s*\(\d+\)$', ''
  $n = $n -replace '-\d{6}(【[^】]*】)?$', ''
  return $n.Trim()
}

# 计划日期：Windows 会在下载的文件上记下下载地址（Zone.Identifier），地址里有 ziptemp/20261216/
# 插件告诉的计划日期（网页上搜的日期）：压缩包名（去掉 .zip 和浏览器加的“ (1)”）→ M.D
$script:PlanDates = @{}
if ($DatesJson) {
  try { $o = $DatesJson | ConvertFrom-Json; foreach ($p in $o.PSObject.Properties) { $script:PlanDates[[string]$p.Name] = [string]$p.Value } } catch {}
}

function Get-PlanDate($zip) {
  $base = $zip.BaseName -replace '\s*\(\d+\)$', ''
  if ($script:PlanDates.ContainsKey($base)) { return $script:PlanDates[$base] }
  try {
    $lines = Get-Content -LiteralPath $zip.FullName -Stream Zone.Identifier -ErrorAction Stop
    foreach ($l in $lines) {
      if ($l -match 'ziptemp(/|%2F)(\d{4})(\d{2})(\d{2})(/|%2F)') { return ("{0}.{1}" -f [int]$matches[3], [int]$matches[4]) }
    }
  } catch {}
  return $null
}

# Windows 文件名不能有 \ / : * ? " < > | 等字符（例如“28*35”），和 WinRAR 一样换成 _
function Get-SafeName([string]$name) {
  $n = ($name -replace '[<>:"/\\|?*\x00-\x1F]', '_').TrimEnd(' ', '.')
  if (-not $n) { $n = "未命名" }
  # CON、PRN、AUX、NUL、COM1～9、LPT1～9 是 Windows 保留名，不能当文件名，前面加 _
  if (([IO.Path]::GetFileNameWithoutExtension($n)) -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$') { $n = "_" + $n }
  return $n
}

function Get-ChinaDate {
  $d = [DateTime]::UtcNow.AddHours(8)
  return ("{0}.{1}" -f $d.Month, $d.Day)
}

function Get-FreePath([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) { return $path }
  $dir = [IO.Path]::GetDirectoryName($path); $name = [IO.Path]::GetFileNameWithoutExtension($path); $ext = [IO.Path]::GetExtension($path)
  for ($i = 2; $i -lt 1000; $i++) { $p = Join-Path $dir ("{0} ({1}){2}" -f $name, $i, $ext); if (-not (Test-Path -LiteralPath $p)) { return $p } }
  return $path
}

function Find-PhotoshopAll {
  $found = @()
  foreach ($root in @("HKLM:\SOFTWARE\Adobe\Photoshop", "HKLM:\SOFTWARE\WOW6432Node\Adobe\Photoshop")) {
    try {
      Get-ChildItem $root -ErrorAction Stop | ForEach-Object {
        $p = (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).ApplicationPath
        if ($p) { $exe = Join-Path $p "Photoshop.exe"; if (Test-Path -LiteralPath $exe) { $found += Get-Item -LiteralPath $exe } }
      }
    } catch {}
  }
  foreach ($pf in @($env:ProgramFiles, ${env:ProgramFiles(x86)})) {
    if ($pf) { $found += Get-ChildItem -Path (Join-Path $pf "Adobe\Adobe Photoshop*\Photoshop.exe") -ErrorAction SilentlyContinue }
  }
  return @($found | Sort-Object FullName -Unique | Sort-Object LastWriteTime -Descending | ForEach-Object { $_.FullName })
}
function Find-Photoshop { return (Find-PhotoshopAll | Select-Object -First 1) }

# 这个 Photoshop 的自动化接口（COM）叫什么名字，start_zhuanps.ps1 依次试。
# 每个版本有自己的名字：主版本号减 7 再乘 10（2024 是 25 → 180，2025 是 26 → 190）。
# 不带版本号的名字指向最后装的那个；装了几个版本时不用它，免得叫错版本（动作面板是每个版本各一份）。
function Get-PsProgIds([string]$exe) {
  $ids = @()
  try {
    $major = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe).FileMajorPart
    if ($major -gt 7) { $ids += ("Photoshop.Application.{0}" -f (($major - 7) * 10)) }
  } catch {}
  if (@(Find-PhotoshopAll).Count -le 1) { $ids += "Photoshop.Application" }
  return $ids
}

# 插件给的 JSON 数组 → 字符串数组
function Read-List([string]$json) {
  if (-not $json) { return @() }
  try { return @((ConvertFrom-Json $json) | ForEach-Object { [string]$_ } | Where-Object { $_ }) } catch { return @() }
}
# 这个文件夹里还没转成 PSD 的图片
function Get-Unconverted([string]$dir) {
  return @(Get-ChildItem -LiteralPath $dir -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '\.(png|jpe?g|tiff?)$' -and -not (Test-Path -LiteralPath (Get-PsdPath $_.FullName)) } | ForEach-Object { $_.FullName })
}

function Write-Utf8Bom([string]$path, [string]$text) {
  [IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($true)))
}

# 一张图片转好后的 PSD：和图片在同一个文件夹、同名、后缀 .psd
function Get-PsdPath([string]$path) { return [IO.Path]::ChangeExtension($path, ".psd") }

# 「解压了但还没转成 PSD 的图片」清单：每行 = 试过几次 <Tab> 记下的时间 <Tab> 图片路径
function Get-StateFile([string]$name) {
  $dir = $StateDir
  if (-not $dir) {
    $base = $env:LOCALAPPDATA
    if (-not $base) { $base = [IO.Path]::GetTempPath() }
    $dir = Join-Path $base "生产计划助手"
  }
  try { if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null } } catch {}
  return (Join-Path $dir $name)
}
function Get-PendingPath { return (Get-StateFile "zhuanps_pending.txt") }
# 日期是猜的（压缩包不是插件下的，只能看下载地址或北京时间，可能差一天）的计划文件夹：记下来，排版工具查漏时就不会当成准的
function Write-GuessedFolders($guessed, $sure) {
  $p = Get-StateFile "guessed_folders.txt"
  try {
    $old = @()
    if (Test-Path -LiteralPath $p) { $old = @([IO.File]::ReadAllLines($p, [Text.Encoding]::UTF8)) }
    $lines = @(@($old) + @($guessed) | Where-Object { $_ -and $sure -notcontains $_ } | Select-Object -Unique | Select-Object -Last 1000)
    [IO.File]::WriteAllLines($p, [string[]]$lines, (New-Object System.Text.UTF8Encoding($false)))
  } catch {}
}
function Read-Pending {
  $items = @()
  $p = Get-PendingPath
  try {
    if (Test-Path -LiteralPath $p) {
      foreach ($line in [IO.File]::ReadAllLines($p, [Text.Encoding]::UTF8)) {
        $parts = $line -split "`t", 3
        if ($parts.Count -eq 3 -and $parts[2]) { $items += @{ Tries = [int]$parts[0]; At = [long]$parts[1]; Path = $parts[2] } }
      }
    }
  } catch {}
  return $items
}
function Write-Pending($items) {
  $p = Get-PendingPath
  try {
    $lines = @($items | ForEach-Object { "{0}`t{1}`t{2}" -f $_.Tries, $_.At, $_.Path })
    [IO.File]::WriteAllLines($p, [string[]]$lines, (New-Object System.Text.UTF8Encoding($false)))
  } catch {}
}

# ---------------- 开始 ----------------
$dl = Get-DownloadsFolder
# 不要停在插件的 local_helper 文件夹里，免得占着它（更新插件时删不掉）
try { if (Test-Path -LiteralPath $dl) { Set-Location -LiteralPath $dl } } catch {}

if ($Check) {
  Say ("本地助手：正常（PowerShell {0}）" -f $PSVersionTable.PSVersion)
  Say ("下载文件夹：{0}{1}" -f $dl, $(if (Test-Path -LiteralPath $dl) { "" } else { "（不存在！）" }))
  $recent = @(Get-ChildItem -LiteralPath $dl -File -Filter *.zip -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -ge (Get-Date).AddHours(-$Hours) -and $_.Name -match '【[^】]*】(\s*\(\d+\))?\.zip$' } | Sort-Object LastWriteTime -Descending)
  Say ("最近 {0} 小时下载、还没整理的计划压缩包：{1} 个" -f $Hours, $recent.Count)
  if ($recent.Count) {
    $z = $recent[0]; $d = Get-PlanDate $z
    if ($d) { Say ("计划日期：能从压缩包下载地址读出（{0} → 提前打印{1}）" -f $z.Name, $d) }
    else { Say ("计划日期：{0} 读不到下载地址，会用北京时间（提前打印{1}）" -f $z.Name, (Get-ChinaDate)) }
  } else { Say ("计划日期：暂时没有压缩包可检查；读不到时会用北京时间（今天是提前打印{0}）" -f (Get-ChinaDate)) }
  $psExe = Find-Photoshop
  if ($psExe) {
    Say ("Photoshop：找到了（{0}）" -f $psExe)
    $direct = $false
    foreach ($id in @(Get-PsProgIds $psExe)) { try { if ([Type]::GetTypeFromProgID($id)) { $direct = $true } } catch {} }
    if ($direct) { Say "转PS 自动开始：可以，下载完直接开始，不用点确定" }
    else { Say "转PS 自动开始：这台电脑上 Photoshop 没登记自动化接口，会改成打开脚本文件，Photoshop 可能会问一次要不要运行" }
  } else { Say "Photoshop：没找到。转PS 那一步需要你在 Photoshop 里手动运行脚本" }
  Say ("转PS 动作：动作组「{0}」里的「{1}」（请确认 Photoshop 动作面板里有）" -f $ActionSet, $ActionName)
  return
}
Say "下载文件夹：$dl"
$since = (Get-Date).AddHours(-$Hours)
$zips = @(Get-ChildItem -LiteralPath $dl -File -Filter *.zip | Where-Object { $_.LastWriteTime -ge $since -and $_.Name -match '【[^】]*】(\s*\(\d+\))?\.zip$' } | Sort-Object Name)

# 插件说下好了的压缩包：下到别的文件夹里的也一起整理；已经整理过、移走了的找出来报一声
$results = New-Object System.Collections.Generic.List[object]
foreach ($path in @(Read-List $ExpectJson)) {
  if (@($zips | Where-Object { $_.FullName -eq $path }).Count) { continue }
  if (Test-Path -LiteralPath $path) { $zips += Get-Item -LiteralPath $path; continue }
  $name = [IO.Path]::GetFileName($path)
  $base = [IO.Path]::GetFileNameWithoutExtension($name) -replace '\s*\(\d+\)$', ''
  # 别的地方已经有同名的在这次整理里（比如你挪到了下载文件夹）就不用找了
  if (@($zips | Where-Object { $_.Name -eq $name }).Count) { continue }
  foreach ($day in @(Get-ChildItem -LiteralPath (Join-Path $dl "已解压压缩包") -Directory -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending)) {
    if (-not (Test-Path -LiteralPath (Join-Path $day.FullName $name))) { continue }
    $dir = Join-Path (Join-Path (Join-Path $dl $day.Name) (Get-GroupName (Get-PlanName $base))) (Get-SafeName $base)
    if (Test-Path -LiteralPath $dir) {
      $n = @(Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Name -match '\.(png|jpe?g|tiff?|psd)$' }).Count
      $results.Add(@{ zip = $name; folder = $dir; opened = $true; images = $n; bad = 0; why = "" })
      break
    }
  }
}

if ($zips.Count -eq 0) {
  Say "没有找到最近 $Hours 小时下载的计划压缩包（名字里带【仓库】的 .zip）。"
} else {
  Say ("找到 {0} 个计划压缩包，开始解压分组…" -f $zips.Count)
}

$newFiles = New-Object System.Collections.Generic.List[string]
$summary = @{}
$problems = @()
$folders = @{}
$guessed = @(); $sure = @()
$broken = @()
foreach ($zip in $zips) {
  $plan = Get-PlanName $zip.BaseName
  $group = Get-GroupName $plan
  $date = Get-PlanDate $zip
  $dateFrom = "压缩包下载地址"
  if ($script:PlanDates.ContainsKey(($zip.BaseName -replace '\s*\(\d+\)$', ''))) { $dateFrom = "网页上的计划日期" }
  if (-not $date) { $date = Get-ChinaDate; $dateFrom = "北京时间" }
  $root = Join-Path $dl ("提前打印" + $date)
  $groupDir = Join-Path $root $group
  # 每个压缩包解压到同名文件夹（和 WinRAR“解压到 压缩包名\”一样）：提前打印12.16\八组\甲-8，八组多件-123456【某某仓库】\
  $planFolder = Get-SafeName ($zip.BaseName -replace '\s*\(\d+\)$', '')
  $target = Join-Path $groupDir $planFolder
  if ($dateFrom -eq "网页上的计划日期") { $sure += $target } else { $guessed += $target }
  $folders[$root] = $dateFrom
  $count = 0; $skipped = 0; $renamed = 0; $bad = @(); $opened = $false
  try {
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    $part = Join-Path $target "~jieya.tmp"
    $archive = [System.IO.Compression.ZipFile]::Open($zip.FullName, [System.IO.Compression.ZipArchiveMode]::Read, [System.Text.Encoding]::UTF8)
    $opened = $true
    try {
      foreach ($entry in $archive.Entries) {
        if (-not $entry.Name) { continue }                       # 文件夹
        # 每张图单独处理：一张出问题（文件名不合法、太长等），不影响这个压缩包里的其它图
        try {
          $name = Get-SafeName $entry.Name
          $dest = Join-Path $target $name
          # 已经解压过（或已经被 Photoshop 转成 .psd）的就跳过，不重复解压、不重复转PS
          $base = [IO.Path]::GetFileNameWithoutExtension($name)
          # 以前的版本直接放在组文件夹里，这里也一起查，避免同一张图解压两遍
          $done = $false
          foreach ($dir in @($target, $groupDir)) {
            if ((Test-Path -LiteralPath (Join-Path $dir $name)) -or (Test-Path -LiteralPath (Join-Path $dir ($base + ".psd")))) { $done = $true }
          }
          if ($done) { $skipped++; continue }
          # 先解压成临时文件，大小对了再改成正式名字：解压到一半断电、磁盘满，不会留下半张图被当成「已经解压过」
          [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $part, $true)
          if ((Get-Item -LiteralPath $part).Length -ne $entry.Length) { throw "解压出来的大小不对" }
          [IO.File]::Move($part, $dest)
          $newFiles.Add($dest); $count++
          if ($name -ne $entry.Name) { $renamed++ }
        } catch {
          $bad += ("{0}（{1}）" -f $entry.Name, $_.Exception.Message)
        }
      }
    } finally { $archive.Dispose(); if (Test-Path -LiteralPath $part) { try { Remove-Item -LiteralPath $part -Force } catch {} } }
  } catch {
    $bad += ("打不开压缩包（{0}）" -f $_.Exception.Message)
  }
  $key = "提前打印$date\$group\$planFolder"
  if (-not $summary.ContainsKey($key)) { $summary[$key] = 0 }
  $summary[$key] += $count
  $extra = @()
  if ($skipped) { $extra += ("{0} 张之前已解压，跳过" -f $skipped) }
  if ($renamed) { $extra += ("{0} 张文件名里有 Windows 不允许的字符（如 *），已换成 _" -f $renamed) }
  if ($bad.Count) { $extra += ("{0} 张没解压出来" -f $bad.Count) }
  $note = ""
  if ($extra.Count) { $note = "（" + ($extra -join "，") + "）" }
  Say ("  {0} → {1}：新解压 {2} 张{3}" -f $plan, $key, $count, $note)
  $results.Add(@{ zip = $zip.Name; folder = $target; opened = $opened; images = ($count + $skipped); bad = $bad.Count; why = [string]($bad | Select-Object -First 1) })
  if (-not $opened) {
    # 打不开的（多半没下全）：先记着。同一个压缩包又下了一份好的，就把这份挪开，不用再管
    $broken += @{ Zip = $zip; Base = $planFolder; Date = $date; Why = $bad[0] }
    if (@(Get-ChildItem -LiteralPath $target -Force).Count -eq 0) { try { Remove-Item -LiteralPath $target } catch {} }
  } elseif ($bad.Count) {
    # 有图没解压出来：压缩包留在原处，处理好后再运行一次即可（已解压的会自动跳过）
    $problems += ("  {0}：{1} 张没解压出来，压缩包留在原处：" -f $zip.Name, $bad.Count)
    foreach ($b in ($bad | Select-Object -First 5)) { $problems += ("    " + $b) }
  } else {
    try {
      $doneDir = Join-Path (Join-Path $dl "已解压压缩包") ("提前打印" + $date)
      New-Item -ItemType Directory -Force -Path $doneDir | Out-Null
      Move-Item -LiteralPath $zip.FullName -Destination (Get-FreePath (Join-Path $doneDir $zip.Name))
    } catch {
      $problems += ("  {0}：图都解压好了，但压缩包没能移到「已解压压缩包」（{1}）" -f $zip.Name, $_.Exception.Message)
    }
  }
}

Write-GuessedFolders $guessed $sure

foreach ($x in $broken) {
  $good = @($results | Where-Object { $_.opened -and -not $_.bad -and (Split-Path -Leaf $_.folder) -eq $x.Base }).Count
  if ($good) {
    try {
      $asideDir = Join-Path (Join-Path $dl "已解压压缩包") "没下全的（已经重新下好）"
      New-Item -ItemType Directory -Force -Path $asideDir | Out-Null
      Move-Item -LiteralPath $x.Zip.FullName -Destination (Get-FreePath (Join-Path $asideDir $x.Zip.Name))
      continue
    } catch {}
  }
  $problems += ("  {0}：1 张没解压出来，压缩包留在原处：" -f $x.Zip.Name)
  $problems += ("    " + $x.Why)
}

Say ""
if ($summary.Count) {
  Say "解压分组完成："
  foreach ($k in ($summary.Keys | Sort-Object)) { Say ("  {0}：{1} 张" -f $k, $summary[$k]) }
  foreach ($f in $folders.Keys) { Say ("  日期来自{0}：{1}" -f $folders[$f], $f) }
}
if ($problems.Count) { Say "有问题的压缩包："; foreach ($p in $problems) { Say $p } }

# 要转PS 的图片 = 这次新解压的 + 之前解压了但还没转成 PSD 的（比如上次 Photoshop 没转完，或被提示框卡住了）
$images = @($newFiles | Where-Object { $_ -match '\.(png|jpe?g|tiff?)$' })
$tmp = $env:TEMP
if (-not $tmp) { $tmp = [IO.Path]::GetTempPath() }
$elsewhere = $false       # 动作把 PSD 存到了别的地方：图片旁边看不到，不算没转成
$listPath = Join-Path $tmp "zhengli_zhuanps_list.txt"
$markPath = Join-Path $tmp "zhengli_zhuanps_done.txt"
$errPath = Join-Path $tmp "zhengli_zhuanps_errors.txt"
$startPath = Join-Path $tmp "zhengli_zhuanps_start.txt"
$howPath = Join-Path $tmp "zhengli_zhuanps_how.txt"

$nowTicks = [DateTime]::UtcNow.Ticks
$again = @{}
foreach ($dir in @(Read-List $AgainJson)) { foreach ($f in @(Get-Unconverted $dir)) { $again[$f] = $true } }
$keep = New-Object System.Collections.Generic.List[object]
$seen = @{}
$gaveUp = @()
foreach ($e in @(Read-Pending)) {
  if ($seen.ContainsKey($e.Path) -or $again.ContainsKey($e.Path)) { continue }
  if (-not (Test-Path -LiteralPath $e.Path)) { continue }                          # 图片已经不在了
  if (Test-Path -LiteralPath (Get-PsdPath $e.Path)) { continue }                    # 已经转好了
  if (($nowTicks - $e.At) -gt ([TimeSpan]::FromDays(3)).Ticks) { continue }         # 三天前的不再管
  if ($e.Tries -ge 2) { $gaveUp += $e.Path; continue }                              # 试过两次都没转成
  $seen[$e.Path] = $true
  $keep.Add($e)
}
$carried = $keep.Count
foreach ($f in ($images + @($again.Keys | Sort-Object))) {
  if (-not $seen.ContainsKey($f)) { $seen[$f] = $true; $keep.Add(@{ Tries = 0; At = $nowTicks; Path = $f }) }
}
$todo = @($keep | ForEach-Object { $_.Path })
[IO.File]::WriteAllText($listPath, (($todo | ForEach-Object { $_ -replace '\\', '/' }) -join "`n"), (New-Object System.Text.UTF8Encoding($false)))

if ($gaveUp.Count) {
  Say ("有 {0} 张图片试了两次都没转成 PSD，不再自动重试，请在 Photoshop 里手动处理：" -f $gaveUp.Count)
  foreach ($g in ($gaveUp | Select-Object -First 5)) { Say ("    " + $g) }
}
if ($carried -gt 0) { Say ("另有 {0} 张之前解压了但还没转成 PSD 的图片，这次一起转。" -f $carried) }

if ($todo.Count -eq 0) {
  Write-Pending @()
  Say "没有新图片需要转PS。"
} elseif ($NoPhotoshop) {
  Write-Pending $keep
  Say ("（测试模式）有 {0} 张新图片待转PS，清单：{1}" -f $todo.Count, $listPath)
} else {
  $quietJs = "false"
  if ($Quiet) { $quietJs = "true" }
  $jsx = @"
#target photoshop
app.bringToFront();
(function () {
  var QUIET = $quietJs;
  function note(path, text) {
    try { var m = new File(path); m.encoding = "UTF-8"; if (m.open("w")) { m.write(text); m.close(); } } catch (e1) {}
  }
  // 一开始运行就留个记号：本地助手看到它就知道 Photoshop 已经开始了，不会再叫第二遍
  note("$($startPath -replace '\\', '/')", "START");
  // 转完（或出错）时留一个记号，本地助手靠它知道 Photoshop 这边结束了
  function mark(text) { note("$($markPath -replace '\\', '/')", text); }
  // 插件触发时出错不弹框：插件里会显示原因、右下角会通知；弹框没人点掉的话，后面几批都开始不了
  function tell(text) { if (!QUIET) { alert(text); } }
  var list = new File("$($listPath -replace '\\', '/')");
  list.encoding = "UTF-8";
  if (!list.open("r")) { mark("ERROR 找不到图片清单"); tell("找不到图片清单：" + list.fsName); return; }
  var files = [];
  var missing = 0;
  var already = 0;
  while (!list.eof) {
    var line = list.readln().replace(/^\uFEFF/, "");
    if (!line) { continue; }
    var f = new File(line);
    if (!f.exists) { missing++; continue; }
    // 旁边已经有同名 .psd 的是转过的，不转第二遍
    var psd = new File(f.fsName.replace(/\.[^.\\\/]+$/, "") + ".psd");
    if (psd.exists) { already++; continue; }
    files.push(f);
  }
  list.close();
  if (!files.length) { mark("OK 0"); tell("没有需要转PS的新图片。"); return; }
  var o = new BatchOptions();
  o.destination = BatchDestinationType.SAVEANDCLOSE;   // 目标：存储并关闭
  o.overrideOpen = true;                               // 覆盖动作中的“打开”命令
  o.overrideSave = true;                               // 覆盖动作中的“存储为”命令
  o.suppressOpen = false;
  o.suppressProfile = false;
  // 没人看着的时候：个别图片出错就记到文件里接着转下一张，不弹框停在那里
  if (QUIET) { try { o.errorFile = new File("$($errPath -replace '\\', '/')"); } catch (e2) {} }
  try {
    app.batch(files, "$ActionName", "$ActionSet", o);
    mark("OK " + files.length);
    tell("转PS 完成：" + files.length + " 张图片。" + (missing ? "\n有 " + missing + " 张图片找不到，没有转。" : ""));
  } catch (e) {
    mark("ERROR " + e.message);
    tell("转PS 出错：" + e.message + "\n请确认“动作”面板里有动作组“$ActionSet”和动作“$ActionName”。");
  }
})();
"@
  $jsxPath = Join-Path $tmp "zhengli_zhuanps.jsx"
  Write-Utf8Bom $jsxPath $jsx
  $ps = $Photoshop
  if (-not $ps) { $ps = $env:ZHUANPS_PHOTOSHOP }
  if (-not $ps) { $ps = Find-Photoshop }
  if (-not $ps) {
    Write-Pending $keep
    Say "没找到 Photoshop。请手动在 Photoshop 里：文件 → 脚本 → 浏览，选这个文件运行：$jsxPath"
  } else {
    foreach ($e in $keep) { $e.Tries = [int]$e.Tries + 1 }
    Write-Pending $keep
    foreach ($old in @($markPath, $errPath, $startPath, $howPath)) { try { if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Force } } catch {} }
    $tip = "（Photoshop 里完成后会弹出提示）"
    if ($Quiet) { $tip = "" }
    Say ("正在用 Photoshop 转PS：{0} 张新图片…{1}" -f $todo.Count, $tip)
    # 叫 Photoshop 开始：由 start_zhuanps.ps1 在后台做，Photoshop 不会问要不要运行脚本（为什么、用不了时怎么办，见那个文件开头）
    # 后台那个窗口跑不起来时，还是像以前那样打开脚本文件
    function Open-JsxFile {
      # 工作目录设成 Photoshop 自己的目录：否则 Photoshop 会占着插件的 local_helper 文件夹，更新插件时删不掉
      Start-Process -FilePath $ps -ArgumentList ('"{0}"' -f $jsxPath) -WorkingDirectory (Split-Path -Parent $ps)
    }
    # 后台那个窗口什么都没做成就没了（比如被杀毒软件拦了）
    function Test-StarterLost {
      if (-not $starter -or -not $starter.HasExited) { return $false }
      if ((Test-Path -LiteralPath $startPath) -or (Test-Path -LiteralPath $markPath)) { return $false }
      return ((Read-How) -notmatch '^(FILE|DONE)')
    }
    function Read-How { try { if (Test-Path -LiteralPath $howPath) { return [IO.File]::ReadAllText($howPath, [Text.Encoding]::UTF8) } } catch {}; return "" }
    $starter = $null
    try {
      $arg = @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ('"{0}"' -f (Join-Path $PSScriptRoot "start_zhuanps.ps1")))
      $arg += @("-Jsx", ('"{0}"' -f $jsxPath), "-Photoshop", ('"{0}"' -f $ps), "-StartPath", ('"{0}"' -f $startPath), "-MarkPath", ('"{0}"' -f $markPath), "-HowPath", ('"{0}"' -f $howPath))
      $ids = @(Get-PsProgIds $ps) -join ","
      if ($ids) { $arg += @("-ProgIds", $ids) }
      $how = @{ FilePath = (Get-Process -Id $PID).Path; ArgumentList = $arg; WorkingDirectory = $tmp; PassThru = $true }
      if ($env:OS -eq "Windows_NT") { $how.WindowStyle = "Hidden" }
      $starter = Start-Process @how
    } catch { Open-JsxFile }
    if (-not $Wait) { Start-Sleep -Seconds 3; if (Test-StarterLost) { Open-JsxFile } }

    if ($Wait) {
      # 等 Photoshop 转完：数一数图片旁边出来了多少个 PSD
      $total = $todo.Count
      $last = -1
      $lastChange = Get-Date
      $lastBeat = Get-Date
      $outcome = "idle"
      $markText = ""
      $told = $false
      while ($true) {
        Start-Sleep -Milliseconds $PollMs
        $state = ""
        if (-not (Test-Path -LiteralPath $startPath)) { $state = Read-How }
        if ($state -like "FILE*" -and -not $told) {
          $told = $true
          Say ("没能直接叫 Photoshop 开始，改成打开脚本文件；Photoshop 如果问要不要运行脚本，点「是」。（{0}）" -f $state.Substring(4).Trim())
        }
        if (Test-StarterLost) { $starter = $null; Open-JsxFile }
        $done = 0
        foreach ($p in $todo) { if (Test-Path -LiteralPath (Get-PsdPath $p)) { $done++ } }
        if ($done -ne $last) {
          $last = $done; $lastChange = Get-Date; $lastBeat = Get-Date
          Step ("转PS 进度：{0}/{1} 张" -f $done, $total)
        } elseif (((Get-Date) - $lastBeat).TotalSeconds -ge 10) {
          $lastBeat = Get-Date
          if ($state -eq "BUSY") { Step "Photoshop 正忙，或者开着一个提示框；等它空出来就自动开始转" }
          else { Step ("转PS 进度：{0}/{1} 张（Photoshop 还在转…）" -f $done, $total) }
        }
        if (Test-Path -LiteralPath $markPath) {
          try { $markText = ([IO.File]::ReadAllText($markPath, [Text.Encoding]::UTF8)).Trim() } catch { $markText = "" }
          if ($markText) { $outcome = "mark"; break }
        }
        if ($done -ge $total) { $outcome = "all"; break }
        if (((Get-Date) - $lastChange).TotalSeconds -ge $IdleSeconds) { $outcome = "idle"; break }
      }
      # 转好的从「还没转好」的清单里去掉；没转好的留着，下次整理时再试
      $left = New-Object System.Collections.Generic.List[object]
      foreach ($e in $keep) { if (-not (Test-Path -LiteralPath (Get-PsdPath $e.Path))) { $left.Add($e) } }
      $done = $total - $left.Count
      if ($outcome -eq "mark" -and $markText -like "ERROR*") {
        Write-Pending $left
        Say ("Photoshop 转PS 出错：{0}（转好 {1}/{2} 张）。" -f ($markText -replace '^ERROR\s*', ''), $done, $total)
      } elseif ($left.Count -eq 0) {
        Write-Pending @()
        Say ("转PS 完成：{0} 张。" -f $total)
      } elseif ($outcome -eq "mark" -and $done -eq 0) {
        # Photoshop 说转完了，但图片旁边一个 PSD 都没有：多半是动作把 PSD 存到了别的地方，不当成失败
        $elsewhere = $true
        Write-Pending @()
        Say ("Photoshop 转完了 {0} 张（没在图片旁边看到 PSD，可能存到了别的地方）。" -f $total)
      } elseif ($outcome -eq "mark") {
        Write-Pending $left
        Say ("转PS 完成：{0} 张；另有 {1} 张没转成，下次整理时会自动再试一次。" -f $done, $left.Count)
      } else {
        Write-Pending $left
        Say ("Photoshop 已经 {0} 秒没有转出新的 PSD（转好 {1}/{2} 张）。可能 Photoshop 没打开，或者在等你点提示框。没转好的下次整理时会自动再试。" -f $IdleSeconds, $done, $total)
      }
    }
  }
}

# 每个压缩包弄成什么样，告诉插件。left：还有几张没转成 PSD
if ($Report) {
  foreach ($dir in @(Read-List $FoldersJson)) {
    if (@($results | Where-Object { $_.folder -eq $dir }).Count -eq 0) { $results.Add(@{ zip = ""; folder = $dir; opened = $true; images = 0; bad = 0; why = "" }) }
  }
  foreach ($r in $results) {
    $r.left = @(Get-Unconverted $r.folder).Count
    if ($elsewhere) { $r.left = 0 }
    & $Report $r
  }
}

Say ""
if ($NoPause) { return }
if ($problems.Count) { Read-Host "有压缩包没处理好，看完按回车关闭" | Out-Null }
else { Say "这个窗口 15 秒后自动关闭。"; Start-Sleep -Seconds 15 }
