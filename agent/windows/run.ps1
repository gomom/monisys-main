# One-command install + background start for the MoniSys Windows agent.
# Usage: powershell -ExecutionPolicy Bypass -File run.ps1
#        (or run as a Scheduled Task, see README.md)

Set-Location -Path $PSScriptRoot

$PidFile = Join-Path $PSScriptRoot "agent.pid"
$LogDir  = Join-Path $PSScriptRoot "logs"
$LogFile = Join-Path $LogDir "agent.log"
$ErrFile = Join-Path $LogDir "agent_error.log"

if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }

if (Test-Path $PidFile) {
    $existingPid = Get-Content $PidFile -ErrorAction SilentlyContinue
    if ($existingPid -and (Get-Process -Id $existingPid -ErrorAction SilentlyContinue)) {
        Write-Host "Agent already running (PID $existingPid). Run stop.ps1 first to restart."
        exit 0
    }
}

Write-Host "Installing requirements..."
$venvPython = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
$venvPip    = Join-Path $PSScriptRoot ".venv\Scripts\pip.exe"

if (-not (Test-Path $venvPython)) {
    python -m venv .venv
}

$pythonExe = "python"
if (Test-Path $venvPip) {
    & $venvPip install -q -r requirements.txt
    if ($LASTEXITCODE -eq 0) {
        $pythonExe = $venvPython
        # pywin32 needs its post-install step once per environment
        $postinstall = Join-Path $PSScriptRoot ".venv\Scripts\pywin32_postinstall.py"
        if (Test-Path $postinstall) {
            & $venvPython $postinstall -install -quiet 2>$null
        }
    } else {
        Write-Host "venv pip install failed - falling back to system 'python -m pip'."
        python -m pip install -q -r requirements.txt
    }
} else {
    Write-Host "venv unavailable - falling back to system 'python -m pip'."
    python -m pip install -q -r requirements.txt
}

Write-Host "Starting agent in background..."
$proc = Start-Process -FilePath $pythonExe -ArgumentList "agent.py" `
    -WorkingDirectory $PSScriptRoot -WindowStyle Hidden `
    -RedirectStandardOutput $LogFile -RedirectStandardError $ErrFile -PassThru

$proc.Id | Out-File -FilePath $PidFile -Encoding ascii
Start-Sleep -Seconds 1

if (Get-Process -Id $proc.Id -ErrorAction SilentlyContinue) {
    Write-Host "Agent started (PID $($proc.Id)). Logs: $LogFile"
} else {
    Write-Host "Agent failed to start - check $ErrFile"
    exit 1
}
