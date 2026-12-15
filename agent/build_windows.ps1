# Builds the Windows agent: PyInstaller folder build + Inno Setup installer.
# Run on Windows 10/11 x64 from the agent\ folder:  powershell -ExecutionPolicy Bypass -File build_windows.ps1
# Needs: Python 3.12 x64 (py launcher) and, for the installer, Inno Setup 6.3+ (winget install JRSoftware.InnoSetup).
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$Version = (Get-Content VERSION -Raw).Trim()
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "agent\VERSION must look like 1.2.3 (got '$Version')" }

$py = 'py'
& $py -3.12 --version | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Python 3.12 x64 is required (https://www.python.org/downloads/windows/)' }

Remove-Item -Recurse -Force build, dist, .venv-win -ErrorAction SilentlyContinue
& $py -3.12 -m venv .venv-win
$vpy = '.\.venv-win\Scripts\python.exe'
& $vpy -m pip install --upgrade pip --quiet
& $vpy -m pip install --quiet -r requirements-windows.txt -r requirements-build.txt
if ($LASTEXITCODE -ne 0) { throw 'pip install failed' }

# The agent logic is the same file the web app offers for download.
New-Item -ItemType Directory -Force build | Out-Null
Copy-Item ..\src\docs\windows-agent.py build\monisys_platform_agent.py

& $vpy -m PyInstaller --noconfirm --clean --onedir --noconsole `
  --name monisys-agent `
  --paths build `
  --hidden-import monisys_platform_agent `
  --hidden-import win32timezone `
  --collect-submodules watchdog.observers `
  --distpath dist --workpath build\pyi --specpath build `
  launcher.py
if ($LASTEXITCODE -ne 0) { throw 'PyInstaller failed' }

& .\dist\monisys-agent\monisys-agent.exe --version
if ($LASTEXITCODE -ne 0) { throw 'built executable does not start' }

$iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe", "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) {
  Write-Warning 'Inno Setup not found: skipping installer. Portable build is in dist\monisys-agent\'
  exit 0
}
& $iscc "/DAppVersion=$Version" windows\installer.iss
if ($LASTEXITCODE -ne 0) { throw 'Inno Setup failed' }
Write-Host "Installer: dist\MoniSysAgent-Setup-$Version.exe"
