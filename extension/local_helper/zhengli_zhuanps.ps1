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
  [int]$SettleSeconds = 60,        # 没存完的 PSD 这么久没动过，才当成不会再写了
  [string]$Photoshop = "",         # 指定 Photoshop 程序（不填就自动找；也可以用环境变量 ZHUANPS_PHOTOSHOP 指定）
  [string]$StateDir = "",
  [string]$ExpectJson = "",        # 插件给的：这次一定要整理到的压缩包（完整路径，一个 JSON 数组）；不在下载文件夹里的也整理
  [string]$FoldersJson = "",       # 插件给的：数一数这些计划文件夹里还有几张没转成 PSD
  [string]$AgainJson = "",         # 插件给的：你点了「再试一次」，这些计划文件夹里没转成的重新转（试过两次的也转）
  [scriptblock]$Report = $null,    # 每个压缩包弄成什么样，交给插件记账
  [hashtable]$Ask = $null,         # 要人选用哪个 Photoshop 时，把找到的放在这里交给插件去问（不在这里等）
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

# 找 Photoshop、记住用哪个、自动化接口叫什么名字
. (Join-Path $PSScriptRoot "find_photoshop.ps1") -StateDir $StateDir

# 双击 bat 的方式：在窗口里问用哪个 Photoshop
function Read-PsPick($r) {
  Say ""
  Say (Get-PsNeedText $r)
  $n = 0
  foreach ($i in $r.list) { $n++; Say ("  {0}  {1}{2}  {3}" -f $n, $(if ($i.running) { "[开着] " } else { "" }), (Get-PsLabel $i), $i.path) }
  Say "  0  都不是，自己找 Photoshop.exe"
  while ($true) {
    $t = ([string](Read-Host "输入数字，按回车（直接按回车 = 这次先不转）")).Trim()
    if (-not $t) { return $r }
    try {
      if ($t -eq "0") { $p = Show-PsBrowse } elseif ($t -match '^\d+$' -and [int]$t -le $r.list.Count) { $p = $r.list[[int]$t - 1].path } else { continue }
      if (-not $p) { continue }
      $null = Test-PsPick $p
      Save-PsChoice $p
      return @{ path = $p; need = ""; list = $r.list; saved = $p }
    } catch { Say ("  " + $_.Exception.Message) }
  }
}

# 插件给的 JSON 数组 → 字符串数组
function Read-List([string]$json) {
  if (-not $json) { return @() }
  try { return @((ConvertFrom-Json $json) | ForEach-Object { [string]$_ } | Where-Object { $_ }) } catch { return @() }
}
# 这个文件夹里还没转成 PSD 的图片
function Get-Unconverted([string]$dir) {
  return @(Get-ChildItem -LiteralPath $dir -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '\.(png|jpe?g|tiff?)$' -and -not (Test-Psd (Get-PsdPath $_.FullName)) } | ForEach-Object { $_.FullName })
}

function Write-Utf8Bom([string]$path, [string]$text) {
  [IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($true)))
}

# 一张图片转好后的 PSD：和图片在同一个文件夹、同名、后缀 .psd
function Get-PsdPath([string]$path) { return [IO.Path]::ChangeExtension($path, ".psd") }

# PSD 存完了没有。存到一半断电、磁盘满，会留下空的或者少一截的 .psd，有这个文件不等于转好了。
# PSD 自己写着每一段有多长，最后一段要真的在。打不开（正在存）的算没存完。排版工具里也是这样查的（Scan.ps1）
try {
  if (-not ("HyPsd" -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
public static class HyPsd {
  static readonly Dictionary<string, bool> known = new Dictionary<string, bool>();
  public static bool Whole(string path) {
    var f = new FileInfo(path); if (!f.Exists || f.Length == 0) return false;
    var key = path + "|" + f.Length + "|" + f.LastWriteTimeUtc.Ticks; bool b;
    if (known.TryGetValue(key, out b)) return b;
    try { using (var s = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 4096)) b = Read(s); }
    catch { return false; }
    known[key] = b; return b;
  }
  static bool Read(Stream s) {
    long all = s.Length; if (all < 26) return false;
    var h = Take(s, 26);
    if (h[0] != '8' || h[1] != 'B' || h[2] != 'P' || h[3] != 'S') return false;
    int v = h[5]; if (v != 1 && v != 2) return true;
    long channels = Num(h, 12, 2), height = Num(h, 14, 4), width = Num(h, 18, 4), depth = Num(h, 22, 2), at = 26;
    for (int part = 0; part < 3; part++) {
      int n = part == 2 && v == 2 ? 8 : 4;
      if (at + n > all) return false;
      s.Position = at; at += n + Num(Take(s, n), 0, n);
      if (at > all) return false;
    }
    if (at + 2 > all) return false;
    s.Position = at; long how = Num(Take(s, 2), 0, 2); at += 2;
    if (how == 0) return at + channels * height * ((width * depth + 7) / 8) <= all;
    if (how == 1) {
      int n = v == 2 ? 4 : 2; long rows = channels * height;
      if (rows <= 0 || rows > 20000000) return true;
      if (at + rows * n > all) return false;
      var t = Take(s, (int)(rows * n)); long sum = 0; for (int i = 0; i < t.Length; i += n) sum += Num(t, i, n);
      return at + rows * n + sum <= all;
    }
    return true;
  }
  static long Num(byte[] b, int at, int n) { long x = 0; for (int i = 0; i < n; i++) x = x << 8 | b[at + i]; return x; }
  static byte[] Take(Stream s, int n) { var b = new byte[n]; int k = 0, r; while (k < n && (r = s.Read(b, k, n - k)) > 0) k += r; if (k < n) throw new EndOfStreamException(); return b; }
}
'@
  }
} catch {}
$script:PsdCheck = [bool]("HyPsd" -as [type])
function Test-Psd([string]$path) {
  if ($script:PsdCheck) { return [HyPsd]::Whole($path) }
  # 编译不了（被安全软件拦了）：至少不是空的
  $f = Get-Item -LiteralPath $path -ErrorAction SilentlyContinue
  return ($null -ne $f -and $f.Length -gt 0)
}
# 没存完的 .psd 不挪开的话，Photoshop 会以为转过了。不删，改个名字留在旁边（万一其实是好的）：a1.psd → a1.psd.没存完
# 重转后是好的，才删掉挪开的那份；重转后一张都没有，就把它放回来；重转后还是查不过，就留着新的，不再自己转（Test-OddPsd）
function Get-AsidePsd([string]$image) {
  $psd = Get-PsdPath $image
  $all = @(); $p = "$psd.没存完"
  for ($i = 2; [IO.File]::Exists($p); $i++) { $all += $p; $p = "$psd.没存完$i" }
  return $all
}
function Test-BrokenPsd([string]$image) {
  $psd = Get-PsdPath $image
  return ($psd -ne $image -and [IO.File]::Exists($psd) -and [IO.File]::Exists($image) -and -not (Test-Psd $psd))
}
# 重转过一次，出来的还是像没存完：可能是盘满了，也可能是我们看错了。让人看一眼，不自己再转
function Test-OddPsd([string]$image) { return ((Test-BrokenPsd $image) -and @(Get-AsidePsd $image).Count -gt 0) }
# 刚写过的可能还在存：等到它满一分钟没动过。等不到的交回去，这次不算试过
function Wait-FreshPsd($images) {
  $until = (Get-Date).AddSeconds($SettleSeconds + 15); $told = $false
  while ($true) {
    $fresh = @($images | Where-Object { (Test-BrokenPsd $_) -and [Math]::Abs(((Get-Date) - [IO.File]::GetLastWriteTime((Get-PsdPath $_))).TotalSeconds) -lt $SettleSeconds })
    if (-not $fresh.Count -or (Get-Date) -gt $until) { return $fresh }
    if (-not $told) { $told = $true; Step ("有 {0} 张 PSD 刚写了一半，等它一分钟没动静再重新转" -f $fresh.Count) }
    Start-Sleep -Milliseconds ([Math]::Min(1000, $PollMs))
  }
}
function Move-BrokenPsd($images, $fresh) {
  $n = 0
  foreach ($p in $images) {
    if ($fresh -contains $p -or -not (Test-BrokenPsd $p)) { continue }
    $psd = Get-PsdPath $p; $to = "$psd.没存完"
    for ($i = 2; [IO.File]::Exists($to) -and $i -lt 100; $i++) { $to = "$psd.没存完$i" }
    try { [IO.File]::Move($psd, $to); $n++ } catch {}
  }
  return $n
}
function Complete-AsidePsd($images) {
  foreach ($p in $images) {
    $aside = @(Get-AsidePsd $p); if (-not $aside.Count) { continue }
    $psd = Get-PsdPath $p
    try {
      if (-not [IO.File]::Exists($psd)) { [IO.File]::Move($aside[-1], $psd) }
      elseif ($script:PsdCheck -and (Test-Psd $psd)) { foreach ($x in $aside) { [IO.File]::Delete($x) } }
    } catch {}
  }
}
# Photoshop 转的时候记下的出错原因（第一条）
function Get-PsReason {
  try {
    if (-not (Test-Path -LiteralPath $errPath)) { return "" }
    $b = [IO.File]::ReadAllBytes($errPath)
    try { $t = (New-Object System.Text.UTF8Encoding($false, $true)).GetString($b) } catch { $t = [Text.Encoding]::Default.GetString($b) }
    $lines = @($t -split '[\r\n]+' | ForEach-Object { $_.Trim([char]0xFEFF, ' ', "`t") } | Where-Object { $_ })
    $hit = @($lines | Where-Object { $_ -match '错误|無法|无法|不能|已满|Error|could not|disk' }) + $lines | Select-Object -First 1
    $hit = ([string]$hit) -replace '（', '(' -replace '）', ')'
    if ($hit.Length -gt 120) { $hit = $hit.Substring(0, 120) + "…" }
    return $hit
  } catch { return "" }
}
# 图所在的盘快满了：转不出来多半就是它
function Get-DiskNote([string]$path) {
  try { $d = New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($path)); if ($d.AvailableFreeSpace -lt 1GB) { return ("，{0} 盘只剩 {1} MB 了" -f $d.Name.TrimEnd('\', ':'), [int]($d.AvailableFreeSpace / 1MB)) } } catch {}
  return ""
}
# 这台电脑上的「转PS」是不是把 PSD 存在图片旁边：成过一次就记住；没记过的，看看同一天别的计划里有没有
function Test-PsdBeside($images) {
  if (Test-Path -LiteralPath (Get-StateFile "psd_beside.txt")) { return $true }
  foreach ($root in @($images | ForEach-Object { Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $_)) } | Where-Object { $_ -and (Split-Path -Leaf $_) -like '提前打印*' } | Select-Object -Unique)) {
    try { foreach ($f in [IO.Directory]::EnumerateFiles($root, "*.psd", [IO.SearchOption]::AllDirectories)) { foreach ($x in ".png", ".jpg", ".jpeg", ".tif", ".tiff") { if (Test-Path -LiteralPath ([IO.Path]::ChangeExtension($f, $x))) { return $true } } } } catch {}
  }
  return $false
}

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
  $found = Resolve-Photoshop
  $all = @(Find-PhotoshopAll)
  if ($found.path) {
    $info = Get-PsInfo $found.path
    Say ("Photoshop：找到了，{0}（{1}）{2}" -f (Get-PsLabel $info), $info.path, $(if ($found.saved) { "，是你选的" } else { "" }))
    $direct = $false
    foreach ($id in @(Get-PsProgIds $info ($all.Count -le 1))) { try { if ([Type]::GetTypeFromProgID($id)) { $direct = $true } } catch {} }
    if ($direct) { Say "转PS 自动开始：可以，下载完直接开始，不用点确定" }
    else { Say "转PS 自动开始：这台电脑上 Photoshop 没登记自动化接口，会改成打开脚本文件，Photoshop 可能会问一次要不要运行" }
  } else {
    if ($Ask) { $Ask.need = $found.need; $Ask.list = @(Convert-PsList $found.list); $Ask.text = Get-PsNeedText $found }
    Say ("Photoshop：{0}" -f (Get-PsNeedText $found))
  }
  if ($all.Count -gt 1 -or -not $found.path) { foreach ($i in $all) { Say ("    {0}{1}：{2}" -f $(if ($i.running) { "[开着] " } else { "" }), (Get-PsLabel $i), $i.path) } }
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
            if ((Test-Path -LiteralPath (Join-Path $dir $name)) -or (Test-Psd (Join-Path $dir ($base + ".psd")))) { $done = $true }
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
  if (Test-Psd (Get-PsdPath $e.Path)) { continue }                                  # 已经转好了
  if (($nowTicks - $e.At) -gt ([TimeSpan]::FromDays(3)).Ticks) { continue }         # 三天前的不再管
  if (Test-OddPsd $e.Path) { continue }                                             # 重转过还是查不过的，等人看
  if ($e.Tries -ge 2) { Complete-AsidePsd @($e.Path); $gaveUp += $e.Path; continue }                              # 试过两次都没转成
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
  # 用哪个 Photoshop
  $ps = $Photoshop
  if (-not $ps) { $ps = $env:ZHUANPS_PHOTOSHOP }
  $found = $null
  if (-not $ps) {
    $found = Resolve-Photoshop
    if ($found.need -and -not $Ask -and -not $NoPause) { $found = Read-PsPick $found }
    $ps = $found.path
  }
  $info = $null; $wantMajor = 0
  if ($ps) { $info = Get-PsInfo $ps; $wantMajor = $info.major }
  $jsx = @"
#target photoshop
app.bringToFront();
(function () {
  var QUIET = $quietJs;
  var WANT = $wantMajor;      // 选好的 Photoshop 的主版本号，0 = 不知道
  function note(path, text) {
    try { var m = new File(path); m.encoding = "UTF-8"; if (m.open("w")) { m.write(text); m.close(); } } catch (e1) {}
  }
  // 一开始运行就留个记号：本地助手看到它就知道 Photoshop 已经开始了，不会再叫第二遍
  note("$($startPath -replace '\\', '/')", "START");
  // 转完（或出错）时留一个记号，本地助手靠它知道 Photoshop 这边结束了
  function mark(text) { note("$($markPath -replace '\\', '/')", text); }
  // 叫来的是另一个版本（装了两个、另一个正开着）：不转，免得用错动作
  if (WANT && parseInt(app.version, 10) !== WANT) { mark("WRONG " + app.version); return; }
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
  // 动作面板里找动作：先找「默认动作 → 转PS」；动作组换了名字（别的版本、别的电脑）就用别的组里唯一同名的那个
  function plain(t) { return String(t).toLowerCase().replace(/[\s\u3000]+/g, "").replace(/\u8f49/g, "\u8f6c"); }
  function readActions() {
    var c = charIDToTypeID, all = [];
    for (var i = 1; i < 500; i++) {
      var d, set = { name: "", actions: [] };
      try { var q = new ActionReference(); q.putIndex(c("ASet"), i); d = executeActionGet(q); set.name = d.getString(c("Nm  ")); } catch (e3) { break; }
      var n = 0;
      try { n = d.getInteger(c("NmbC")); } catch (e4) {}
      for (var j = 1; j <= n; j++) {
        try { var q2 = new ActionReference(); q2.putIndex(c("Actn"), j); q2.putIndex(c("ASet"), i); set.actions.push(executeActionGet(q2).getString(c("Nm  "))); } catch (e5) {}
      }
      all.push(set);
    }
    return all;
  }
  var ACTION = "$ActionName", SET = "$ActionSet", note2 = "";
  var sets = [];
  try { sets = readActions(); } catch (e6) {}
  if (sets.length && files.length) {
    var same = [], hits = [], have = [];
    for (var a = 0; a < sets.length; a++) {
      have.push(sets[a].name + "\uff08" + sets[a].actions.slice(0, 8).join("\u3001") + "\uff09");
      for (var b = 0; b < sets[a].actions.length; b++) {
        if (plain(sets[a].actions[b]) !== plain(ACTION)) { continue; }
        var hit = { set: sets[a].name, name: sets[a].actions[b] };
        hits.push(hit);
        if (hit.set === SET && hit.name === ACTION) { same = [hit]; break; }
        if (plain(hit.set) === plain(SET) && !same.length) { same = [hit]; }
      }
      if (same.length && same[0].set === SET && same[0].name === ACTION) { break; }
    }
    if (!same.length && hits.length === 1) { same = hits; }
    if (!same.length) {
      var why = hits.length ? "有 " + hits.length + " 个动作组里都有「" + ACTION + "」，但没有一个叫「" + SET + "」，不知道用哪个" : "动作面板里没有「" + ACTION + "」这个动作";
      mark("ERROR " + why + "。现在有：" + have.slice(0, 10).join("；"));
      tell("转PS 出错：" + why + "。\n把用来转PS 的动作改名叫「" + ACTION + "」，放在动作组「" + SET + "」里，再试一次。");
      return;
    }
    if (same[0].set !== SET || same[0].name !== ACTION) { SET = same[0].set; ACTION = same[0].name; note2 = "\nSET " + SET + " → " + ACTION; }
  }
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
    app.batch(files, ACTION, SET, o);
    mark("OK " + files.length + note2);
    tell("转PS 完成：" + files.length + " 张图片。" + (missing ? "\n有 " + missing + " 张图片找不到，没有转。" : ""));
  } catch (e) {
    mark("ERROR " + e.message);
    tell("转PS 出错：" + e.message + "\n请确认“动作”面板里有动作组“$ActionSet”和动作“$ActionName”。");
  }
})();
"@
  $jsxPath = Join-Path $tmp "zhengli_zhuanps.jsx"
  # 中文都写成 \uXXXX：老版本（CS3）不管电脑是什么语言、认不认文件开头的编码记号，读到的都一样
  $jsx = [regex]::Replace($jsx, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
  [IO.File]::WriteAllText($jsxPath, $jsx, (New-Object System.Text.ASCIIEncoding))
  if (-not $ps) {
    # 要人选：图片先留在清单里（不算试过），选好以后接着转。插件去问；双击 bat 的就在窗口里问（上面问过了没选）
    Write-Pending $keep
    if ($Ask) { $Ask.need = $found.need; $Ask.list = @(Convert-PsList $found.list); $Ask.text = Get-PsNeedText $found; $Ask.waiting = $todo.Count }
    Say (Get-PsNeedText $found)
    foreach ($i in $found.list) { Say ("    {0}：{1}" -f (Get-PsLabel $i), $i.path) }
    Say ("{0} 张图片先留着，选好以后接着转。也可以自己在 Photoshop 里：文件 → 脚本 → 浏览，选这个文件运行：{1}" -f $todo.Count, $jsxPath)
  } else {
    $fresh = @(Wait-FreshPsd $todo)
    foreach ($e in $keep) { if ($fresh -notcontains $e.Path) { $e.Tries = [int]$e.Tries + 1 } }
    Write-Pending $keep
    $redo = Move-BrokenPsd $todo $fresh
    if ($redo) { Say ("有 {0} 张的 PSD 上次没存完（空的或者少一截），先挪开，重新转。" -f $redo) }
    foreach ($old in @($markPath, $errPath, $startPath, $howPath)) { try { if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Force } } catch {} }
    $tip = "（Photoshop 里完成后会弹出提示）"
    if ($Quiet) { $tip = "" }
    Say ("正在用 Photoshop 转PS：{0} 张新图片…{1}" -f $todo.Count, $tip)
    Say ("  用的是 {0}（{1}）" -f (Get-PsLabel $info), $info.folder)
    # 选好的没开，却开着另一个：两个版本的 Photoshop 平常不能同时开，多半叫不动。照样试，没动静就早点说，不干等
    $open = @(Find-PhotoshopAll)
    $otherOpen = @($open | Where-Object { $_.running -and $_.path -ne $info.path }) | Select-Object -First 1
    if ($otherOpen -and @($open | Where-Object { $_.running -and $_.path -eq $info.path }).Count) { $otherOpen = $null }
    if ($otherOpen) { $IdleSeconds = [Math]::Min($IdleSeconds, 100) }
    $asAdmin = ($script:PsHidden -or (Test-PsAdmin $info.path))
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
      $ids = @(Get-PsProgIds $info ($open.Count -le 1)) -join ","
      if ($ids) { $arg += @("-ProgIds", $ids) }
      if ($wantMajor) { $arg += @("-Major", $wantMajor) }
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
        foreach ($p in $todo) { if (Test-Psd (Get-PsdPath $p)) { $done++ } }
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
      Complete-AsidePsd $todo
      $left = New-Object System.Collections.Generic.List[object]
      $odd = New-Object System.Collections.Generic.List[string]
      foreach ($e in $keep) {
        if (Test-Psd (Get-PsdPath $e.Path)) { continue }
        # Photoshop 这次真的转完了，才说得上「重转过还是这样」
        if ($outcome -eq "mark" -and $markText -notlike "WRONG*" -and (Test-OddPsd $e.Path)) { $odd.Add($e.Path) } else { $left.Add($e) }
      }
      $done = $total - $left.Count - $odd.Count
      if ($done) { try { [IO.File]::WriteAllText((Get-StateFile "psd_beside.txt"), "1") } catch {} }
      $why = ""
      if ($left.Count) { $why = Get-PsReason; $disk = Get-DiskNote $left[0].Path }
      $used = [regex]::Match($markText, '\nSET (.+)')
      if ($used.Success) { Say ("  动作组「{0}」里没有「{1}」，用的是：{2}" -f $ActionSet, $ActionName, $used.Groups[1].Value.Trim()) }
      # Photoshop 根本没开始转：不算试过一次，下次接着来
      $began = (Test-Path -LiteralPath $startPath) -and $markText -notlike "WRONG*"
      if (-not $began -and $done -eq 0) { foreach ($e in $left) { $e.Tries = [Math]::Max(0, [int]$e.Tries - 1) } }
      if ($left.Count -and $done -eq 0 -and ($markText -like "WRONG*" -or (-not $began -and $otherOpen))) {
        Write-Pending $left
        $which = "另一个版本"
        if ($otherOpen) { $which = Get-PsLabel $otherOpen }
        Say ("Photoshop 转PS 出错：开着的是 {0}，选好的是 {1}，两个不能同时开。先把开着的那个存好关掉，再试一次；想换用哪个，点「⋯」→「设置和检查」→「转PS 用哪个 Photoshop」" -f $which, (Get-PsLabel $info))
      } elseif ($left.Count -and -not $began -and $done -eq 0 -and $asAdmin) {
        Write-Pending $left
        Say "Photoshop 转PS 出错：Photoshop 是用管理员身份运行的，插件叫不动它。先关掉它；右键它的图标，点「属性」里的「兼容性」，去掉「以管理员身份运行此程序」，再试一次"
      } elseif ($outcome -eq "mark" -and $markText -like "ERROR*") {
        Write-Pending $left
        Say ("Photoshop 转PS 出错：{0}（转好 {1}/{2} 张）。" -f ($markText -replace '^ERROR\s*', ''), $done, $total)
      } elseif ($left.Count -eq 0) {
        Write-Pending @()
        if ($done) { Say ("转PS 完成：{0} 张。" -f $done) }
      } elseif ($outcome -eq "mark" -and $done -eq 0 -and ($why -or $markText -eq "OK 0" -or (Test-PsdBeside $todo))) {
        # Photoshop 说转完了，但一张 PSD 都没有。以前是存在图片旁边的，或者它记下了出错原因：就是没转成
        Write-Pending $left
        $half = @($left | Where-Object { Test-BrokenPsd $_.Path }).Count
        if (-not $why) { $why = $(if ($half -eq $left.Count) { "PSD 只存了一半" } elseif ($half) { "有 $half 张 PSD 只存了一半，别的没有 PSD" } else { "图片旁边一张 PSD 都没有" }) }
        Say ("Photoshop 转PS 出错：它说转完了，其实 {0} 张都没转成，{1}{2}（转好 0/{3} 张）。" -f $left.Count, $why, $disk, $total)
      } elseif ($outcome -eq "mark" -and $done -eq 0) {
        # 从来没见过这台电脑把 PSD 存在图片旁边，也没有出错原因：多半是动作把 PSD 存到了别的地方，不当成失败
        $elsewhere = $true
        Write-Pending @()
        Say ("Photoshop 转完了 {0} 张（没在图片旁边看到 PSD，可能存到了别的地方）。" -f $total)
      } elseif ($outcome -eq "mark") {
        Write-Pending $left
        Say ("转PS 完成：{0} 张；另有 {1} 张没转成，下次整理时会自动再试一次。" -f $done, $left.Count)
        if ($why -or $disk) { Say ("Photoshop 记下的原因：{0}{1}" -f $why, $disk).Replace("：，", "：") }
      } else {
        Write-Pending $left
        Say ("Photoshop 已经 {0} 秒没有转出新的 PSD（转好 {1}/{2} 张）。可能 Photoshop 没打开，或者在等你点提示框。没转好的下次整理时会自动再试。" -f $IdleSeconds, $done, $total)
      }
      if ($odd.Count) { Say ("有 {0} 张 PSD 重转过一次，查着还是像没存完：{1}。没有删，也不再自动转，请在 Photoshop 里打开看一眼。" -f $odd.Count, ((@($odd | Select-Object -First 3 | ForEach-Object { Split-Path -Leaf (Get-PsdPath $_) }) -join "、") + $(if ($odd.Count -gt 3) { " 等" }))) }
    }
  }
}

# 每个压缩包弄成什么样，告诉插件。left：还有几张没转成 PSD
if ($Report) {
  foreach ($dir in @(Read-List $FoldersJson)) {
    if (@($results | Where-Object { $_.folder -eq $dir }).Count -eq 0) { $results.Add(@{ zip = ""; folder = $dir; opened = $true; images = 0; bad = 0; why = "" }) }
  }
  foreach ($r in $results) {
    $not = @(Get-Unconverted $r.folder)
    $r.left = $not.Count; $r.odd = @($not | Where-Object { Test-OddPsd $_ }).Count      # odd：里面有几张是重转过还查不过、等人看的
    if ($elsewhere) { $r.left = 0; $r.odd = 0 }
    & $Report $r
  }
}

Say ""
if ($NoPause) { return }
if ($problems.Count) { Read-Host "有压缩包没处理好，看完按回车关闭" | Out-Null }
else { Say "这个窗口 15 秒后自动关闭。"; Start-Sleep -Seconds 15 }
