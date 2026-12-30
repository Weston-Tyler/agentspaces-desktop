# Windows PowerShell 5.1. Install beside the owner-private relay.properties.
# Run in a dedicated powershell.exe -NoProfile -NonInteractive -File process.
# Repair changes only an existing standard per-user task and known launchers.
# No mode reads credentials, signals a process or removes an operator stop.
param([switch]$InstallRecovery, [switch]$RepairOnly)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This launcher requires Windows.' }
if ($args.Count -or $PSBoundParameters.Count -gt 1) { throw 'Choose only one relay operation.' }

function Test-RelayPath([string]$Path) {
    # Refuse junctions and links in the private installation, including parents.
    while ($Path) {
        if (![IO.File]::Exists($Path) -and ![IO.Directory]::Exists($Path)) { return $false }
        if ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) { return $false }
        $Path = [IO.Path]::GetDirectoryName($Path)
    }
    return $true
}

function Get-RelayRuntime([string]$Directory) {
    if ($Directory -match '[;"\r\n]' -or !(Test-RelayPath $Directory)) { return }
    $config = Join-Path $Directory 'relay.properties'
    if (![IO.File]::Exists($config) -or !(Test-RelayPath $config)) { return }
    # Match the supervised, bounded class layout. Reject an older unpatched
    # transport in the overlay path even when the file names happen to match.
    # The JVM independently exercises those APIs before starting the network.
    $classes = @{
        'NativeRelaySupervisor' = @('agentspaces.relay.parentPid','isAlive')
        'NativeTransportRelay' = @('NativeRelaySupervisor','watchUdp','handshakeTimeoutMillis')
        'ai\badmonkey\agentspaces\transport\quic\QuicTransport' = @('openUdpChannels','peakUdpChannels','udpLimit','bindUdp','closeFuture')
        'ai\badmonkey\agentspaces\peering\transport\TlsTcpTransport' = @('handshakeTimeoutMillis','setSoTimeout')
    }
    foreach ($name in $classes.Keys) {
        $file = Join-Path $Directory ('classes\' + $name + '.class')
        if (!(Test-RelayPath $file) -or (Get-Item -LiteralPath $file).Length -gt 1048576) { return }
        $bytes = [IO.File]::ReadAllBytes($file)
        if ($bytes.Length -lt 8 -or [BitConverter]::ToString($bytes,0,8) -ne 'CA-FE-BA-BE-00-00-00-41') { return }
        $symbols = [Text.Encoding]::ASCII.GetString($bytes)
        foreach ($symbol in $classes[$name]) { if (!$symbols.Contains($symbol)) { return } }
    }
    $gateway = Split-Path -Parent $Directory
    $runtime = Join-Path $gateway 'runtime'
    if (!(Test-RelayPath $runtime) -or !(Test-RelayPath (Join-Path $gateway 'lib'))) { return }
    $java = @(Get-ChildItem -LiteralPath $runtime -Directory |
        ForEach-Object { Join-Path $_.FullName 'bin\java.exe' } |
        Where-Object { [IO.File]::Exists($_) })
    if ($java.Count -eq 1 -and (Test-RelayPath $java[0])) { return $java[0] }
}

function Test-RelayUser([string]$Identity) {
    if (!$Identity) { return $false }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    if ($sid.Value -eq $Identity) { return $true }
    try { return [Security.Principal.NTAccount]::new($Identity).Translate([Security.Principal.SecurityIdentifier]).Equals($sid) }
    catch { return $false }
}

function Get-RelaySchedule([string]$Directory) {
    $task = Get-ScheduledTask -TaskName 'AgentSpaces Native QUIC Relay' -TaskPath '\' -ErrorAction SilentlyContinue
    if (!$task -or $task.State -notin @('Running','Ready') -or !$task.Settings.Enabled -or
        $task.Settings.MultipleInstances -ne 'IgnoreNew' -or $task.Settings.ExecutionTimeLimit -ne 'PT0S' -or
        $task.Settings.StopIfGoingOnBatteries -or $task.Settings.DisallowStartIfOnBatteries -or
        $task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited' -or
        !(Test-RelayUser $task.Principal.UserId)) { return }
    $expected = '-NoProfile -NonInteractive -WindowStyle Hidden -File "' + (Join-Path $Directory 'start-relay.ps1') + '"'
    if ($task.Actions.Count -ne 1 -or $task.Actions[0].WorkingDirectory -ne $Directory -or
        $task.Actions[0].Execute -ne (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -or
        $task.Actions[0].Arguments -ne $expected) { return }
    $login = @($task.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' })
    if ($login.Count -ne 1 -or !$login[0].Enabled -or !(Test-RelayUser $login[0].UserId) -or
        $login[0].EndBoundary -or $login[0].Repetition.Interval -or $login[0].StartBoundary) { return }
    if ($task.Triggers.Count -eq 1) { return $task }
    $timer = @($task.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskTimeTrigger' })
    if ($task.Triggers.Count -eq 2 -and $timer.Count -eq 1 -and $timer[0].Enabled -and
        !$timer[0].EndBoundary -and !$timer[0].Repetition.Duration -and $timer[0].Repetition.Interval -eq 'PT5M') { return $task }
}

function Update-RelayRecovery([string]$Directory,[string]$Source,[string[]]$PreviousHashes,[switch]$Install) {
    $file = Join-Path $Directory 'start-relay.ps1'
    $marker = Join-Path $Directory 'relay.stop'
    if ((Test-Path -LiteralPath $marker) -or !(Test-RelayPath $file) -or
        (Get-Item -LiteralPath $file).Length -gt 1048576 -or !(Get-RelayRuntime $Directory)) { return 'skipped' }
    $current = (Get-FileHash -LiteralPath $Source -Algorithm SHA256).Hash
    $prior = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    $upgrade = $prior -ne $current
    if ($upgrade -and (!$Install -or $prior -notin $PreviousHashes)) { return 'skipped' }
    $task = Get-RelaySchedule $Directory
    if (!$task) { return 'skipped' }
    if (!$upgrade -and $task.Triggers.Count -eq 2) { return 'current' }

    # Serialize Desktop upgrade and launcher self-repair separately from the
    # long-lived JVM lock. A running launcher keeps its current child and pipes.
    $lock = [IO.FileStream]::new((Join-Path $Directory 'relay.recovery.lock'),[IO.FileMode]::CreateNew,
        [IO.FileAccess]::ReadWrite,[IO.FileShare]::None,4096,[IO.FileOptions]::DeleteOnClose)
    $suffix = [guid]::NewGuid().ToString('N')
    $temp = $file + '.pending-' + $suffix
    $backup = $file + '.before-' + $suffix
    $replaced = $changed = $false
    try {
        $task = Get-RelaySchedule $Directory
        if (!$task -or (Test-Path -LiteralPath $marker) -or (Get-FileHash -LiteralPath $file).Hash -ne $prior) { return 'skipped' }
        if ($upgrade) {
            [IO.File]::Copy($Source,$temp)
            if ((Get-FileHash -LiteralPath $temp).Hash -ne $current) { throw 'Launcher staging mismatch.' }
            [IO.File]::Replace($temp,$file,$backup)
            $replaced = $true
            if ((Get-FileHash -LiteralPath $backup).Hash -ne $prior) { throw 'Launcher changed during update.' }
        }
        if ($task.Triggers.Count -eq 1) {
            $original = @($task.Triggers)
            $timer = New-ScheduledTaskTrigger -Once -At ([DateTime]::Now.AddMinutes(5)) -RepetitionInterval (New-TimeSpan -Minutes 5)
            if (Test-Path -LiteralPath $marker) { throw 'Relay stopped during update.' }
            $changed = $true
            Set-ScheduledTask -TaskName $task.TaskName -TaskPath '\' -Trigger ($original + @($timer)) -ErrorAction Stop | Out-Null
        }
        $check = Get-RelaySchedule $Directory
        if (!$check -or $check.Triggers.Count -ne 2 -or (Get-FileHash -LiteralPath $file).Hash -ne $current) {
            throw 'Could not verify the relay upgrade.'
        }
        if ($upgrade) { return 'installed' }
        return 'repaired'
    } catch {
        try {
            # Never roll back an unrelated concurrent task edit.
            if ($changed) {
                $after = Get-RelaySchedule $Directory
                if ($after -and $after.Triggers.Count -eq 2 -and
                    @($after.Triggers | Where-Object { $_.StartBoundary -eq $timer.StartBoundary }).Count -eq 1) {
                    Set-ScheduledTask -TaskName $task.TaskName -TaskPath '\' -Trigger $original -ErrorAction Stop | Out-Null
                }
            }
        } finally {
            if ($replaced -and (Get-FileHash -LiteralPath $file).Hash -eq $current) {
                [IO.File]::Replace($backup,$file,$temp)
            }
        }
        throw
    } finally {
        $lock.Dispose()
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

$canonical = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AgentSpacesFabric\native-relay'
$maintenance = $PSBoundParameters.Count -gt 0
if ($maintenance -or $PSScriptRoot -eq $canonical) {
    # Only the shipped, supervised alpha.6 launcher (LF or CRLF) is eligible.
    $previous = @('A6C28629C565407E577DD4B8C728693979486DCBB81F67713B5AE59E2A9D1688',
                  '04477D6AB23A5DF55F3475E47700FE399AD6516CF1DD28AC56CD3EE4833C4E5F')
    try {
        $result = Update-RelayRecovery -Directory $canonical -Source $PSCommandPath -PreviousHashes $previous -Install:$InstallRecovery
        if ($maintenance) { Write-Output ('relay-recovery: ' + $result); exit 0 }
    } catch {
        if ($maintenance) { Write-Output 'relay-recovery: failed'; exit 1 }
        Write-Warning 'Could not update the relay recovery schedule. Preserving normal startup.'
    }
}

$root = $PSScriptRoot
$gateway = Split-Path -Parent $root
$stop = Join-Path $root 'relay.stop'
if (Test-Path -LiteralPath $stop) { exit 0 }

# Serialize scheduled/manual starts before opening either process log. Keep
# both lock files in place permanently. A crashed owner drops its OS handle.
$launcher = [IO.File]::Open((Join-Path $root 'relay.launch.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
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
                # Hold the launch reservation while an orphan is actually
                # draining. Stale health cannot keep the launcher waiting.
                $healthFile = Join-Path $root 'relay-health.json'
                $fresh = Get-Item -LiteralPath $healthFile -ErrorAction SilentlyContinue
                if (!$fresh -or $fresh.Length -gt 65536 -or !(Test-RelayPath $healthFile) -or
                    [Math]::Abs(([DateTime]::UtcNow - $fresh.LastWriteTimeUtc).TotalSeconds) -ge 6 -or
                    ([IO.File]::ReadAllText($healthFile) | ConvertFrom-Json).draining -ne $true) {
                    throw 'Another relay still holds the lock. No second relay was started.'
                }
                Start-Sleep -Seconds 2
                continue
            }
            Start-Sleep -Milliseconds 250
        }
    }
    if (Test-Path -LiteralPath $stop) { exit 0 }
    # A maintenance window might have changed the classes during the wait.
    $runtime = Get-RelayRuntime $root
    if (!$runtime) { throw 'The relay requires a complete supervised build, bounded overlays and one bundled Java runtime.' }
    if (Test-Path -LiteralPath $stop) { exit 0 }
    $classpath = (Join-Path $root 'classes') + ';' + (Join-Path $gateway 'lib\*')
    $config = Join-Path $root 'relay.properties'
    $launchArgs = '-Xmx128m -XX:ActiveProcessorCount=2 -Dagentspaces.relay.parentPid=' + $PID +
        ' -cp "' + $classpath + '" NativeTransportRelay "' + $config + '"'
    # Start-Process -PassThru on Windows PowerShell 5.1 can lose ExitCode
    # after the child exits. Start it directly and own its handle throughout.
    $options = [Diagnostics.ProcessStartInfo]::new()
    $options.FileName = $runtime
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
