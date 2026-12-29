# Runs a benchmark script under watch (Windows). Samples its processes, memory, CPU clock, temperature and disk,
# and stops the benchmark, and nothing else, if the computer runs short of memory or disk, gets too hot,
# goes on battery, or if other programs keep it busy.
#   powershell -ExecutionPolicy Bypass -File bench/monitor.ps1 bench/repeat.mjs
# Samples go to bench/work/monitor.csv. Memory is the sum of private memory of all processes of the benchmark.
param([Parameter(Mandatory)][string]$Script, [int]$Every = 5)
$repo = Split-Path (Split-Path $MyInvocation.MyCommand.Path)
$null = New-Item -ItemType Directory -Force "$repo\bench\work"
$csv = "$repo\bench\work\monitor.csv"
$inv = [cultureinfo]::InvariantCulture
# Keeps the computer awake while this process lives. No system setting is changed.
$power = Add-Type -PassThru -Name Power -Namespace Bench -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
$null = $power::SetThreadExecutionState([uint32]2147483649)
$p = Start-Process node -ArgumentList $Script -WorkingDirectory $repo -NoNewWindow -PassThru
$null = $p.Handle
$start = Get-Date; $hot = 0; $low = 0; $busy = 0; $last = $null; $why = $null
'seconds,render,processes,privateMB,freeRamMB,freeCommitMB,freeDiskGB,cpuZoneC,clockPercent,cpuPercent,otherProgramsPercent' | Set-Content $csv -Encoding ascii
$windows = 'System', 'MsMpEng.exe', 'Registry', 'Memory Compression', 'MemCompression', 'WmiPrvSE.exe', 'svchost.exe'

function Get-Mine($all) {
  $kids = $all | Group-Object ParentProcessId -AsHashTable
  $queue = @($all | Where-Object ProcessId -eq $p.Id)
  while ($queue.Count) {
    $x, $queue = $queue
    $queue = @($queue | Where-Object { $_ })
    $x
    foreach ($k in $kids[$x.ProcessId]) { if ($k.CreationDate -ge $x.CreationDate -and $k.ProcessId -ne $x.ProcessId) { $queue += $k } }
  }
}

while (-not $p.HasExited) {
  $all = @(Get-CimInstance Win32_Process); $mine = @(Get-Mine $all); $ids = @{}; foreach ($x in $mine) { $ids[$x.ProcessId] = 1 }
  $os = Get-CimInstance Win32_OperatingSystem
  $zone = Get-CimInstance Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction SilentlyContinue | Sort-Object HighPrecisionTemperature -Descending | Select-Object -First 1
  $cpu = Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Filter "Name='_Total'"
  $now = Get-Date; $current = @{}; $other = 0
  foreach ($x in $all) {
    if ($x.ProcessId -eq 0 -or $ids[$x.ProcessId] -or $x.ProcessId -eq $PID -or $x.Name -in $windows) { continue }
    $key = "$($x.ProcessId)/$($x.CreationDate)"; $current[$key] = ($x.KernelModeTime + $x.UserModeTime) / 1e7
    if ($last -and $last.ContainsKey($key)) { $other += $current[$key] - $last[$key] }
  }
  $otherPercent = if ($last) { [int](100 * $other / (($now - $lastAt).TotalSeconds * [Environment]::ProcessorCount)) } else { 0 }
  $last = $current; $lastAt = $now
  $render = '-'; foreach ($x in $mine) { if ($x.CommandLine -match '([\w-]+)\.mp4' -and $x.Name -eq 'node.exe') { $render = $Matches[1]; break } }
  $private = [int](($mine | Measure-Object PageFileUsage -Sum).Sum / 1KB)
  $ram = [int]($os.FreePhysicalMemory / 1KB); $commit = [int]($os.FreeVirtualMemory / 1KB)
  $disk = [math]::Round((Get-Item $repo).PSDrive.Free / 1GB, 2)
  $temp = if ($zone) { [math]::Round($zone.HighPrecisionTemperature / 10 - 273.15, 1) } else { 0 }
  Add-Content $csv -Encoding ascii (@([int]($now - $start).TotalSeconds, $render, $mine.Count, $private, $ram, $commit, $disk.ToString($inv), $temp.ToString($inv), $cpu.PercentProcessorPerformance, $cpu.PercentProcessorTime, $otherPercent) -join ',')
  if ($temp -ge 95) { $hot++ } else { $hot = 0 }
  if ($commit -lt 1500 -or $ram -lt 300) { $low++ } else { $low = 0 }
  if ($otherPercent -ge 25) { $busy++ } else { $busy = 0 }
  if ($hot -ge 3) { $why = "the CPU is at $temp C" }
  elseif ($low -ge 3) { $why = "only $ram MB of memory is free" }
  elseif ($busy -ge 4) { $why = "other programs use $otherPercent% of the CPU" }
  elseif ($disk -lt 8) { $why = "only $disk GB of disk is free" }
  elseif ((Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue).BatteryStatus -eq 1) { $why = 'the computer runs on battery' }
  if ($why) { foreach ($x in @(Get-Mine @(Get-CimInstance Win32_Process))) { Stop-Process -Id $x.ProcessId -Force -ErrorAction SilentlyContinue }; Write-Host "Stopped: $why"; exit 1 }
  Start-Sleep $Every
}
$p.WaitForExit()
exit $p.ExitCode
