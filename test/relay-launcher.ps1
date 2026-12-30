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
function Write-FixtureClass([string]$Path, [string]$Symbols) {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path))
    [IO.File]::WriteAllBytes($Path, [byte[]](202,254,186,190,0,0,0,65) + [Text.Encoding]::ASCII.GetBytes($Symbols))
}

function Test-RelayScheduleRepair {
    # Only exercise the shipped functions. The command entry point is never
    # invoked here. No real task scheduler or Windows account is consulted.
    $source = Join-Path $base 'product.ps1'
    Copy-Item -LiteralPath $script -Destination $source
    $code = [IO.File]::ReadAllText($source)
    $tokens = $errors = $null
    $parsed = [Management.Automation.Language.Parser]::ParseInput($code,[ref]$tokens,[ref]$errors)
    if ($errors.Count -or $code -notmatch 'InstallRecovery' -or $code -notmatch 'RepairOnly') { throw 'Missing recovery entry points' }
    foreach ($def in $parsed.EndBlock.Statements) {
        if ($def -is [Management.Automation.Language.FunctionDefinitionAst]) {
            . ([scriptblock]::Create($def.Extent.Text))
        }
    }
    $login = [pscustomobject]@{
        CimClass = @{CimClassName='MSFT_TaskLogonTrigger'}
        UserId='fixture-owner'; Enabled=$true
    }
    $action = [pscustomobject]@{
        Execute=$shell; WorkingDirectory=$root
        Arguments='-NoProfile -NonInteractive -WindowStyle Hidden -File "'+$script+'"'
    }
    $task = [pscustomobject]@{
        TaskName='AgentSpaces Native QUIC Relay'; TaskPath='\'; State='Running'
        Principal=@{UserId='fixture-owner';LogonType='Interactive';RunLevel='Limited'}
        Triggers=@($login); Actions=@($action)
        Settings=@{Enabled=$true;MultipleInstances='IgnoreNew';ExecutionTimeLimit='PT0S'
                   StopIfGoingOnBatteries=$false;DisallowStartIfOnBatteries=$false}
    }
    $fixture = @{Writes=0;Missing=$false;Reject=$false}
    function Test-RelayUser([string]$Identity) { return $Identity -eq 'fixture-owner' }
    function Get-ScheduledTask($TaskName,$TaskPath,$ErrorAction) {
        if ($TaskName -ne $task.TaskName -or $TaskPath -ne '\') { throw 'Wrong task lookup' }
        if (!$fixture.Missing) { return $task }
    }
    function New-ScheduledTaskTrigger([switch]$Once,$At,$RepetitionInterval) {
        if (!$Once -or $RepetitionInterval.TotalMinutes -ne 5) { throw 'Wrong recovery cadence' }
        return [pscustomobject]@{CimClass=@{CimClassName='MSFT_TaskTimeTrigger'}; Repetition=@{Interval='PT5M'}; StartBoundary=$At; Enabled=$true}
    }
    function Set-ScheduledTask($TaskName,$TaskPath,$Trigger,$ErrorAction) {
        if ($TaskName -ne $task.TaskName -or $TaskPath -ne '\' -or $Trigger[0] -ne $login -or $args.Count) { throw 'Unexpected task change' }
        $fixture.Writes++
        $task.Triggers=@($Trigger)
        if ($fixture.Reject -and $Trigger.Count -eq 2) { throw 'Injected failed scheduler write' }
    }
    $previous = 'previous approved launcher'
    [IO.File]::WriteAllText($script,$previous)
    $oldHash = (Get-FileHash -LiteralPath $script).Hash
    function Invoke-FixtureRecovery([string]$Expected,[switch]$Repair) {
        $actual=Update-RelayRecovery -Directory $root -Source $source -PreviousHashes @($oldHash) -Install:(!$Repair)
        if ($actual -ne $Expected) { throw ('Expected recovery ' + $Expected + ', got ' + $actual) }
    }
    Invoke-FixtureRecovery 'skipped' -Repair
    $fixture.Missing=$true
    Invoke-FixtureRecovery 'skipped'
    $fixture.Missing=$false
    $task.Settings.Enabled=$false
    Invoke-FixtureRecovery 'skipped'
    $task.Settings.Enabled=$true
    $task.Principal.UserId='other'
    Invoke-FixtureRecovery 'skipped'
    $task.Principal.UserId='fixture-owner'
    $task.Principal.RunLevel='Highest'
    Invoke-FixtureRecovery 'skipped'
    $task.Principal.RunLevel='Limited'
    $task.Triggers=@($login,$login)
    Invoke-FixtureRecovery 'skipped'
    $task.Triggers=@($login)
    $task.Settings.MultipleInstances='Parallel'
    Invoke-FixtureRecovery 'skipped'
    $task.Settings.MultipleInstances='IgnoreNew'
    $original=$action.Arguments
    $action.Arguments+=' -Other'
    Invoke-FixtureRecovery 'skipped'
    $action.Arguments=$original
    [IO.File]::WriteAllText($script,'operator custom')
    Invoke-FixtureRecovery 'skipped'
    if ([IO.File]::ReadAllText($script) -ne 'operator custom') { throw 'Overwrote custom launcher' }
    [IO.File]::WriteAllText($script,$previous)
    $stopFile=Join-Path $root 'relay.stop'
    [IO.File]::WriteAllText($stopFile,'operator')
    Invoke-FixtureRecovery 'skipped'
    if ([IO.File]::ReadAllText($stopFile) -ne 'operator') { throw 'Overwrote operator stop' }
    [IO.File]::Delete($stopFile)
    $bytes=[IO.File]::ReadAllBytes($overlay)
    Write-FixtureClass $overlay 'obsolete version'
    Invoke-FixtureRecovery 'skipped'
    [IO.File]::WriteAllBytes($overlay,$bytes)
    if ($fixture.Writes -or [IO.File]::ReadAllText($script) -ne $previous) { throw 'Changed unsupported installation' }
    $fixture.Reject=$true
    $failed=$false
    try { Invoke-FixtureRecovery 'installed' } catch { $failed=$true }
    if (!$failed -or $fixture.Writes -ne 2 -or $task.Triggers.Count -ne 1 -or [IO.File]::ReadAllText($script) -ne $previous) {
        throw 'Failed to roll back launcher and task'
    }
    $fixture.Reject=$false
    # Neither repair nor upgrade may signal the process holding a live lock.
    $held = [IO.File]::Open($startLock,'OpenOrCreate','ReadWrite','None')
    try {
        Invoke-FixtureRecovery 'installed'
        Invoke-FixtureRecovery 'current'
        Invoke-FixtureRecovery 'current' -Repair
        if ($fixture.Writes -ne 3 -or $task.Triggers.Count -ne 2 -or [IO.File]::ReadAllText($script) -ne $code) { throw 'Upgrade or idempotence failed' }
        $backups=@(Get-ChildItem -LiteralPath $root -Filter 'start-relay.ps1.before-*' | Where-Object { [IO.File]::ReadAllText($_.FullName) -eq $previous })
        if (!$backups.Count) { throw 'No previous launcher backup' }
        $task.Triggers=@($login)
        Invoke-FixtureRecovery 'repaired' -Repair
        if ($fixture.Writes -ne 4 -or $task.Triggers.Count -ne 2 -or (Test-Path -LiteralPath $bound)) { throw 'Repair did not restore the missing trigger safely' }
    } finally { $held.Dispose() }
    Write-Host 'Task recovery passed. Eligible upgrades, sticky stop, custom task refusal, rollback, repair and duplicate suppression.'
}

$prior = $null
try {
    foreach ($dir in @($bin, (Join-Path $base 'lib'), (Join-Path $root 'classes'))) {
        [void][IO.Directory]::CreateDirectory($dir)
    }
    [IO.File]::WriteAllText((Join-Path $root 'relay.properties'),'fixture')
    Write-FixtureClass (Join-Path $root 'classes\NativeRelaySupervisor.class') 'agentspaces.relay.parentPid isAlive'
    Write-FixtureClass (Join-Path $root 'classes\NativeTransportRelay.class') 'NativeRelaySupervisor watchUdp handshakeTimeoutMillis'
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
    Write-FixtureClass $overlay 'openUdpChannels peakUdpChannels udpLimit bindUdp closeFuture'
    $incompleteTls = Start-TestLauncher
    if (-not $incompleteTls.WaitForExit(10000) -or $incompleteTls.ExitCode -eq 0 -or (Test-Path -LiteralPath $bound)) {
        throw 'Missing TLS overlay did not block start'
    }
    $tls = Join-Path $root 'classes\ai\badmonkey\agentspaces\peering\transport\TlsTcpTransport.class'
    Write-FixtureClass $tls 'handshakeTimeoutMillis setSoTimeout'
    Test-RelayScheduleRepair
    # A previous JVM can still be draining after its launcher exits.
    Remove-Item -LiteralPath $startLock
    $prior = [IO.File]::Open($liveLock, 'OpenOrCreate', 'ReadWrite', 'None')
    $first = Start-TestLauncher
    Wait-TestMarker $startLock $first
    # Exercise a genuine lock conflict beyond the old 15-second cutoff.
    $health = Join-Path $root 'relay-health.json'
    [IO.File]::WriteAllText($health,'{"draining":true,"activeStreams":1}')
    for ($i=0; $i -lt 17; $i++) {
        [IO.File]::SetLastWriteTimeUtc($health,[DateTime]::UtcNow)
        Start-Sleep -Seconds 1
        if ((Test-Path -LiteralPath $bound) -or $first.HasExited) { throw 'Did not wait for prior owner' }
    }
    $prior.Dispose()
    $prior = $null
    Wait-TestMarker $bound $first
    [IO.File]::Delete($health)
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
