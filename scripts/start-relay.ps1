# Windows PowerShell 5.1. Install beside the owner-private relay.properties.
# Run in a dedicated powershell.exe -NoProfile -NonInteractive -File process.
# This script never reads the contents of the configuration, signals another
# process, deletes stop markers or creates a competing network listener.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This launcher requires Windows.' }
$root = $PSScriptRoot
$gateway = Split-Path -Parent $root
if ($root -match '[;"\r\n]') { throw 'Unsupported delimiter in relay classpath.' }
$stop = Join-Path $root 'relay.stop'
if (Test-Path -LiteralPath $stop) { exit 0 }

# Serialize scheduled/manual starts before opening either process log. Keep
# both lock files in place permanently. A crashed owner drops its OS handle.
$launcher = [IO.File]::Open((Join-Path $root 'relay.launch.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    foreach ($name in @('relay.properties','classes\NativeRelaySupervisor.class','classes\NativeTransportRelay.class',
        'classes\ai\badmonkey\agentspaces\transport\quic\QuicTransport.class',
        'classes\ai\badmonkey\agentspaces\peering\transport\TlsTcpTransport.class')) {
        if (-not (Test-Path -LiteralPath (Join-Path $root $name) -PathType Leaf)) {
            throw 'Install the complete supervised relay build and private configuration before starting.'
        }
    }
    $runtimes = @(Get-ChildItem -LiteralPath (Join-Path $gateway 'runtime') -Directory |
        ForEach-Object { Join-Path $_.FullName 'bin\java.exe' } |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
    if ($runtimes.Count -ne 1) { throw 'Expected one bundled Java runtime.' }

    # The previous launcher may have died with its relay still finishing work.
    # Its Java FileChannel remains open until cleanup. A fresh relay must also
    # acquire that same OS lock before it can create any transport.
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        if (Test-Path -LiteralPath $stop) { exit 0 }
        try {
            $prior = [IO.File]::Open((Join-Path $root 'relay.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
            $prior.Dispose()
            break
        } catch [IO.IOException] {
            if ($clock.Elapsed.TotalSeconds -ge 15) {
                throw 'Another relay is still running or draining. Retry later. No second relay was started.'
            }
            Start-Sleep -Milliseconds 250
        }
    }
    if (Test-Path -LiteralPath $stop) { exit 0 }
    $classpath = (Join-Path $root 'classes') + ';' + (Join-Path $gateway 'lib\*')
    $config = Join-Path $root 'relay.properties'
    $launchArgs = '-Xmx128m -XX:ActiveProcessorCount=2 -Dagentspaces.relay.parentPid=' + $PID +
        ' -cp "' + $classpath + '" NativeTransportRelay "' + $config + '"'
    # Start-Process -PassThru on Windows PowerShell 5.1 can lose ExitCode
    # after the child exits. Start it directly and own its handle throughout.
    $options = [Diagnostics.ProcessStartInfo]::new()
    $options.FileName = $runtimes[0]
    $options.Arguments = $launchArgs
    $options.WorkingDirectory = $root
    $options.UseShellExecute = $false
    $options.CreateNoWindow = $true
    $options.RedirectStandardOutput = $true
    $options.RedirectStandardError = $true
    $stdout = $stderr = $child = $null
    try {
        $stdout = [IO.File]::Open((Join-Path $root 'relay.stdout.log'), 'Create', 'Write', 'Read')
        $stderr = [IO.File]::Open((Join-Path $root 'relay.stderr.log'), 'Create', 'Write', 'Read')
        $child = [Diagnostics.Process]::Start($options)
        $outputCopy = $child.StandardOutput.BaseStream.CopyToAsync($stdout)
        $errorCopy = $child.StandardError.BaseStream.CopyToAsync($stderr)
        $child.WaitForExit()
        $code = $child.ExitCode
        [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($outputCopy,$errorCopy))
    } finally {
        if ($null -ne $child) { $child.Dispose() }
        if ($null -ne $stderr) { $stderr.Dispose() }
        if ($null -ne $stdout) { $stdout.Dispose() }
    }
} finally {
    $launcher.Dispose()
}
exit $code
