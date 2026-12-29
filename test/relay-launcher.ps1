# Windows PowerShell 5.1. A temporary, inert java.exe only validates the
# arguments and holds a file. No Java installation, network or task registration.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run this contract on Windows.' }
$base = Join-Path ([IO.Path]::GetTempPath()) ('relay launcher ' + [guid]::NewGuid().ToString('N'))
$root = Join-Path $base 'native-relay'
$bin = Join-Path $base 'runtime\fixture\bin'
$script = Join-Path $root 'start-relay.ps1'
$bound = Join-Path $root 'bound'
$release = Join-Path $root 'release'
$liveLock = Join-Path $root 'relay.lock'
$startLock = Join-Path $root 'relay.launch.lock'
$shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$children = [Collections.Generic.List[Diagnostics.Process]]::new()
function Start-TestLauncher {
    $process = Start-Process -FilePath $shell -ArgumentList ('-NoLogo -NonInteractive -NoProfile -File "' + $script + '"') -PassThru -WindowStyle Hidden
    $null = $process.Handle
    $children.Add($process)
    return $process
}
function Wait-TestMarker([string]$Path, [Diagnostics.Process]$Process) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while (-not (Test-Path -LiteralPath $Path)) {
        if ($Process.HasExited -or $clock.Elapsed.TotalSeconds -gt 20) { throw ('Missing marker ' + [IO.Path]::GetFileName($Path)) }
        Start-Sleep -Milliseconds 50
    }
}
function Wait-TestExit([Diagnostics.Process]$Process, [int]$Code) {
    if (-not $Process.WaitForExit(20000) -or $Process.ExitCode -ne $Code) { throw ('Expected launcher exit ' + $Code + ', received [' + $Process.ExitCode + ']') }
}
$prior = $null
try {
    foreach ($dir in @($bin, (Join-Path $base 'lib'), (Join-Path $root 'classes'))) {
        [void][IO.Directory]::CreateDirectory($dir)
    }
    foreach ($file in @('relay.properties','classes\NativeRelaySupervisor.class','classes\NativeTransportRelay.class')) {
        [IO.File]::WriteAllText((Join-Path $root $file), 'fixture')
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\scripts\start-relay.ps1') -Destination $script
    Add-Type -OutputAssembly (Join-Path $bin 'java.exe') -OutputType ConsoleApplication -TypeDefinition @'
using System;
using System.IO;
using System.Threading;
public static class Fixture {
    public static int Main(string[] args) {
        string dir = Environment.CurrentDirectory;
        string key = "-Dagentspaces.relay.parentPid=";
        string cp = Path.Combine(dir,"classes") + ";" + Path.Combine(Directory.GetParent(dir).FullName,"lib","*");
        if (args.Length != 7 || !args[2].StartsWith(key) || args[3] != "-cp" || args[4] != cp ||
            args[5] != "NativeTransportRelay" || args[6] != Path.Combine(dir,"relay.properties")) return 30;
        using (var held = File.Open("relay.lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None)) {
            File.AppendAllText("starts", "1");
            File.WriteAllText("parent.tmp",args[2].Substring(key.Length));
            File.Move("parent.tmp","bound");
            for (int i = 0; i < 600; i++) {
                if (File.Exists("release")) return 23;
                Thread.Sleep(50);
            }
            return 31;
        }
    }
}
'@
    # Refuse a mixed installation before the JVM can load an old library.
    $incomplete = Start-TestLauncher
    if (-not $incomplete.WaitForExit(10000) -or $incomplete.ExitCode -eq 0 -or (Test-Path -LiteralPath $bound)) {
        throw 'Missing QUIC overlay did not block start'
    }
    $overlay = Join-Path $root 'classes\ai\badmonkey\agentspaces\transport\quic\QuicTransport.class'
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($overlay))
    [IO.File]::WriteAllText($overlay,'fixture')
    $incompleteTls = Start-TestLauncher
    if (-not $incompleteTls.WaitForExit(10000) -or $incompleteTls.ExitCode -eq 0 -or (Test-Path -LiteralPath $bound)) {
        throw 'Missing TLS overlay did not block start'
    }
    $tls = Join-Path $root 'classes\ai\badmonkey\agentspaces\peering\transport\TlsTcpTransport.class'
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($tls))
    [IO.File]::WriteAllText($tls,'fixture')
    # A previous JVM can still be draining after its launcher exits.
    Remove-Item -LiteralPath $startLock
    $prior = [IO.File]::Open($liveLock, 'OpenOrCreate', 'ReadWrite', 'None')
    $first = Start-TestLauncher
    Wait-TestMarker $startLock $first
    Start-Sleep -Milliseconds 350
    if ((Test-Path -LiteralPath $bound) -or $first.HasExited) { throw 'Did not wait for prior owner' }
    $prior.Dispose()
    $prior = $null
    Wait-TestMarker $bound $first
    if ([IO.File]::ReadAllText($bound) -ne [string]$first.Id) { throw 'Incorrect parent PID' }
    $duplicate = Start-TestLauncher
    if (-not $duplicate.WaitForExit(10000) -or $duplicate.ExitCode -eq 0 -or $first.HasExited) {
        throw 'Second launcher failed to defer to live owner'
    }
    [IO.File]::WriteAllText($release,'done')
    Wait-TestExit $first 23
    if ([IO.File]::ReadAllText((Join-Path $root 'starts')) -ne '1') { throw 'An overlapping JVM started' }
    # An operator stop is sticky. A restart never deletes it.
    $marker = Join-Path $root 'relay.stop'
    [IO.File]::WriteAllText($marker,'stop')
    Wait-TestExit (Start-TestLauncher) 0
    if (-not (Test-Path -LiteralPath $marker)) { throw 'Stop marker was consumed' }
    Remove-Item -LiteralPath $marker,$bound
    Wait-TestExit (Start-TestLauncher) 23
    if ([IO.File]::ReadAllText((Join-Path $root 'starts')) -ne '11') { throw 'Restart count incorrect' }
    Write-Host 'Relay launcher passed. Old owner drained, duplicate refused, manual stop preserved, restart clean.'
} finally {
    if ($null -ne $prior) { $prior.Dispose() }
    if (Test-Path -LiteralPath $root) { [IO.File]::WriteAllText($release,'done') }
    foreach ($child in $children) { [void]$child.WaitForExit(35000); $child.Dispose() }
    if (Test-Path -LiteralPath $base) { Remove-Item -LiteralPath $base -Force -Recurse }
}
