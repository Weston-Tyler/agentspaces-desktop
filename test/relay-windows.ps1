# Exercise the candidate classes with an isolated loopback peer. Never stop a running relay.
param([Parameter(Mandatory=$true)][string]$Java,
      [Parameter(Mandatory=$true)][string]$Classpath)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
if ($Classpath -match '["\r\n]') { throw 'Unexpected classpath delimiter.' }
# Interrupting all eight dials can retire Java's channels just before the OS
# retires the endpoints. Allow only a bounded decline to the original sink.
function Assert-UdpBound([int]$Count) {
    if ($Count -gt 16) { throw "Too many process UDP endpoints ($Count)" }
}
function Assert-IdleUdpSamples([int[]]$Counts, [long[]]$Millis) {
    $confirmed=0
    $previous=16
    for ($i=0; $i -lt $Counts.Length; $i++) {
        $count=$Counts[$i]
        Assert-UdpBound $count
        if ($count -gt $previous) { throw 'UDP endpoints grew after the idle marker' }
        if ($confirmed -lt 2) {
            if ($Millis[$i] -gt 2000) { throw 'Idle UDP deadline exceeded' }
            if ($count -eq 0) { throw 'Silent sink closed prematurely' }
        }
        if ($count -eq 1) { $confirmed++ }
        $previous=$count
    }
    if ($confirmed -lt 2) { throw 'Missing two idle observations of the silent sink' }
}

# Exercise the same gate deterministically before the live loopback contract.
Assert-IdleUdpSamples @(6,3,1,1,0) @(0,100,200,300,2500)
foreach ($case in @(
    @{Counts=@(6,6,6); Times=@(0,1000,2001); Error='deadline'}
    @{Counts=@(6,1); Times=@(0,100); Error='Missing two'}
    @{Counts=@(1,0); Times=@(0,100); Error='prematurely'}
    @{Counts=@(1,1,2); Times=@(0,100,200); Error='grew'}
    @{Counts=@(17,1,1); Times=@(0,100,200); Error='Too many'}
)) {
    try { Assert-IdleUdpSamples $case.Counts $case.Times }
    catch {
        if ($_.Exception.Message -notmatch $case.Error) { throw }
        continue
    }
    throw "Idle gate failed to detect $($case.Error)"
}

$stage = Join-Path ([IO.Path]::GetTempPath()) ('udp-contract-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($stage)
$process=$null
try {
    # Warm up the CIM provider before starting the short-lived sample window.
    [void]@(Get-NetUDPEndpoint -ErrorAction Stop)
    $launch='-Xmx128m -XX:ActiveProcessorCount=2 -cp "' + $Classpath + '" NativeRelayLeakContract --windows-sampler'
    $options=New-Object Diagnostics.ProcessStartInfo
    $options.FileName=$Java
    $options.Arguments=$launch
    $options.WorkingDirectory=$stage
    $options.UseShellExecute=$false
    $options.CreateNoWindow=$true
    $options.RedirectStandardInput=$true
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
    $sinkPort=$null
    $warmCount=$retriedCount=0
    $idleSince=$null
    $idleCounts=@()
    $idleMillis=@()
    while (!$process.HasExited) {
        if ($watch.Elapsed.TotalSeconds -gt 80) { throw 'Timeout waiting for the UDP test.' }
        while ($line.IsCompleted -and $null -ne $line.Result) {
            $text += $line.Result + [Environment]::NewLine
            $line=$process.StandardOutput.ReadLineAsync()
        }
        if ($text -match 'phase=warm') {
            $process.Refresh()
            if ($null -eq $idleSince -and $text -match 'phase=idle') { $idleSince=$watch.ElapsedMilliseconds }
            $endpoints=@(Get-NetUDPEndpoint -ErrorAction Stop | Where-Object OwningProcess -eq $process.Id)
            $count=$endpoints.Count
            Assert-UdpBound $count
            if ($process.HasExited) { break }
            $observed=Get-Process -Id $process.Id -ErrorAction SilentlyContinue
            if (!$observed -or $observed.HandleCount -lt 1) { continue }
            $peak=[Math]::Max($peak,$count)
            $samples++
            # Keep the child at each checkpoint for three observations.
            # Neither asynchronous CIM sampling nor an old stdout snapshot
            # can accidentally include the next phase's eight new workers.
            if ($null -eq $warm -and $count -eq 1 -and (++$warmCount) -ge 3) {
                $warm=$observed.HandleCount
                $sinkPort=$endpoints[0].LocalPort
                $process.StandardInput.BaseStream.WriteByte(87) # W
                $process.StandardInput.BaseStream.Flush()
            }
            if ($null -eq $retried -and $text -match 'phase=retried' -and
                $count -eq 1 -and (++$retriedCount) -ge 3) {
                if ($endpoints[0].LocalPort -ne $sinkPort) { throw 'The original sink was replaced' }
                $retried=$observed.HandleCount
                $process.StandardInput.BaseStream.WriteByte(82) # R
                $process.StandardInput.BaseStream.Flush()
            }
            if ($null -ne $idleSince) {
                if ($count -gt 0 -and $endpoints.LocalPort -notcontains $sinkPort) {
                    throw 'Silent fixture port disappeared while UDP endpoints remained'
                }
                $idleCounts+=$count
                $idleMillis+=($watch.ElapsedMilliseconds-$idleSince)
                if ($count -eq 1) { $idle=$observed.HandleCount }
            }
        }
        Start-Sleep -Milliseconds 100
    }
    $process.WaitForExit()
    if ($null -ne $line.Result) { $text += $line.Result + [Environment]::NewLine }
    $text += $process.StandardOutput.ReadToEnd()
    Write-Output $text
    if ($process.ExitCode -ne 0) { throw $errors.Result }
    Write-Output "Idle UDP samples=$($idleCounts -join ',') elapsedMs=$($idleMillis -join ',')"
    Assert-IdleUdpSamples $idleCounts $idleMillis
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
