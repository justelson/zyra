# Sample a known Desktop instance without starting it, attaching a debugger,
# opening a window, or collecting chat contents / process command lines.
param([Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$DesktopPid,
      [ValidateRange(1,300)][int]$Seconds = 10)
$ErrorActionPreference = 'Stop'
$tree = @(Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,CreationDate)
$root = $tree | Where-Object ProcessId -eq $DesktopPid
if (!$root -or $root.Name -notmatch '^(Zyra.*|electron)\.exe$') { throw 'Expected a running Zyra Desktop PID.' }
$parents = @($root); $members = @($root)
while ($parents.Count) {
  $children = @($tree | Where-Object { $p = $_; ($p.ProcessId -notin $members.ProcessId) -and ($p.ParentProcessId -in $parents.ProcessId) -and ($parents | Where-Object { $_.ProcessId -eq $p.ParentProcessId -and $_.CreationDate -le $p.CreationDate }) })
  $members += $children; $parents = $children
}
$filter = ($members | ForEach-Object { 'IDProcess=' + $_.ProcessId }) -join ' OR '
function Sample { $result = @{}; Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter $filter | ForEach-Object { $result[[int]$_.IDProcess] = $_ }; return $result }
$before = Sample; Start-Sleep -Seconds $Seconds; $after = Sample
$rows = foreach ($member in $members) {
  $a = $before[[int]$member.ProcessId]; $b = $after[[int]$member.ProcessId]; if (!$a -or !$b -or $a.ElapsedTime -ne $b.ElapsedTime) { continue }
  $elapsed = [double]$b.Timestamp_Sys100NS - [double]$a.Timestamp_Sys100NS; if ($elapsed -le 0) { continue }
  [pscustomobject]@{ pid=$member.ProcessId; parent=$member.ParentProcessId; name=$member.Name; privateMiB=[math]::Round($b.WorkingSetPrivate/1MB,1); committedMiB=[math]::Round($b.PrivateBytes/1MB,1); machineCpuPercent=[math]::Round((([double]$b.PercentProcessorTime - [double]$a.PercentProcessorTime)/$elapsed)*100/[Environment]::ProcessorCount,2) }
}
[pscustomobject]@{ utc=[DateTime]::UtcNow.ToString('o'); requestedSeconds=$Seconds; scope='Matched processes alive at both sample boundaries; excludes detached services and new/exited children'; processes=@($rows) } | ConvertTo-Json -Depth 4
