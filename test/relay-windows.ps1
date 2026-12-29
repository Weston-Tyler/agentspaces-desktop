# Exercise the candidate classes with an isolated loopback peer. Never stop a running relay.
param([Parameter(Mandatory=$true)][string]$Java,
      [Parameter(Mandatory=$true)][string]$Classpath)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
if ($Classpath -match '["\r\n]') { throw 'Unexpected classpath delimiter.' }
$stage = Join-Path ([IO.Path]::GetTempPath()) ('udp-contract-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($stage)
$process=$null
try {
    # Warm up the CIM provider before starting the short-lived sample window.
    [void]@(Get-NetUDPEndpoint -ErrorAction Stop)
    $launch='-Xmx128m -XX:ActiveProcessorCount=2 -cp "' + $Classpath + '" NativeRelayLeakContract'
    $options=New-Object Diagnostics.ProcessStartInfo
    $options.FileName=$Java
    $options.Arguments=$launch
    $options.WorkingDirectory=$stage
    $options.UseShellExecute=$false
    $options.CreateNoWindow=$true
    $options.RedirectStandardOutput=$true
    $options.RedirectStandardError=$true
    $process=[Diagnostics.Process]::Start($options)
    $errors=$process.StandardError.ReadToEndAsync()
    $line=$process.StandardOutput.ReadLineAsync()
    $text=''
    $watch=[Diagnostics.Stopwatch]::StartNew()
    $peak=0
    $samples=0
    $warm=$null
    $idle=$null
    $retried=$null
    while (!$process.HasExited) {
        if ($watch.Elapsed.TotalSeconds -gt 80) { throw 'Timeout waiting for the UDP test.' }
        while ($line.IsCompleted -and $null -ne $line.Result) {
            $text += $line.Result + [Environment]::NewLine
            $line=$process.StandardOutput.ReadLineAsync()
        }
        if ($text -match 'phase=warm') {
            $process.Refresh()
            $count=@(Get-NetUDPEndpoint -ErrorAction Stop | Where-Object OwningProcess -eq $process.Id).Count
            if ($process.HasExited) { break }
            $observed=Get-Process -Id $process.Id -ErrorAction SilentlyContinue
            if (!$observed -or $observed.HandleCount -lt 1) { continue }
            $peak=[Math]::Max($peak,$count)
            if ($count -gt 16) { throw 'Too many process UDP endpoints' }
            $samples++
            if ($count -eq 1 -and $text -notmatch 'phase=timeout') { $warm=$observed.HandleCount }
            if ($count -eq 1 -and $text -match 'phase=retried' -and $text -notmatch 'phase=saturated') {
                $retried=$observed.HandleCount
            }
            if ($text -match 'phase=idle') {
                if ($count -eq 0 -and $null -ne $idle) { break }
                $idle=$observed.HandleCount
                if ($count -ne 1) { throw "Expected the silent fixture only, found $count UDP endpoints" }
            }
        }
        Start-Sleep -Milliseconds 100
    }
    $process.WaitForExit()
    if ($null -ne $line.Result) { $text += $line.Result + [Environment]::NewLine }
    $text += $process.StandardOutput.ReadToEnd()
    Write-Output $text
    if ($process.ExitCode -ne 0) { throw $errors.Result }
    if ($text -notmatch 'phase=idle pid=\d+ attempts=300 current=0 peak=8 limit=8' -or
        $samples -lt 3 -or $null -eq $warm -or $null -eq $retried -or $null -eq $idle -or
        $peak -lt 2 -or $retried -gt ($warm+16)) {
        throw "Missing proof or sustained handle growth after failed dials. Samples=$samples peak=$peak warm=$warm retried=$retried idle=$idle"
    }
    Write-Output "Windows samples=$samples peakUdp=$peak idleUdp=1 handlesDuringWarmup=$warm handlesAfterRetries=$retried handlesIdle=$idle"
} finally {
    if ($null -ne $process) {
        # Only the disposable child started directly above is owned by this check.
        if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
    }
    [IO.Directory]::Delete($stage,$true)
}
