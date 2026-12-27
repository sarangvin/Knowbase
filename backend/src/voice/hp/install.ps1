# Keeps worker.py running on the HP laptop, from boot on, signed in or not.
# Run from the folder worker.py is in. "install.ps1 remove" stops it.
$name = 'RabbitholeVoice'
$dir = $PSScriptRoot
Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
if ($args[0] -eq 'remove') { return }
# Only this account may read the key.
icacls "$dir\key.txt" /inheritance:r /grant:r "${env:USERNAME}:R" | Out-Null
$run = "/c set PYTHONUTF8=1&& `"$dir\venv\Scripts\python.exe`" `"$dir\worker.py`" >> `"$dir\worker.log`" 2>&1"
Register-ScheduledTask -TaskName $name `
  -Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $run -WorkingDirectory $dir) `
  -Trigger (New-ScheduledTaskTrigger -AtStartup) `
  -Principal (New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U) `
  -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 5) -ExecutionTimeLimit 0) | Out-Null
Start-ScheduledTask -TaskName $name
Write-Output "Running. Log: $dir\worker.log"
