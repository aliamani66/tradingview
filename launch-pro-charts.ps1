$ErrorActionPreference = 'SilentlyContinue'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $Root 'backend'
$FrontendDir = Join-Path $Root 'frontend'
$PythonExe = Join-Path $BackendDir '.venv\Scripts\python.exe'

function Test-LocalPort([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        $ok = $iar.AsyncWaitHandle.WaitOne(350, $false)
        if ($ok -and $client.Connected) {
            $client.EndConnect($iar)
            return $true
        }
    } catch {}
    finally {
        $client.Close()
    }
    return $false
}

# 1. Bootstrap venv if ever deleted
if (-not (Test-Path $PythonExe)) {
    Write-Host "[Pro-Charts] Setting up Python virtual environment..." -ForegroundColor Cyan
    Start-Process -FilePath 'python' -ArgumentList '-m', 'venv', (Join-Path $BackendDir '.venv') -WorkingDirectory $BackendDir -Wait
    & $PythonExe -m pip install -r (Join-Path $BackendDir 'requirements.txt')
}

# 2. Bootstrap node_modules if ever deleted
if (-not (Test-Path (Join-Path $FrontendDir 'node_modules'))) {
    Write-Host "[Pro-Charts] Installing frontend packages..." -ForegroundColor Cyan
    Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', 'npm install' -WorkingDirectory $FrontendDir -Wait
}

# 3. Start Backend on port 8000 if not already running
if (-not (Test-LocalPort 8000)) {
    Write-Host "[Pro-Charts] Starting Backend Engine (Port 8000)..." -ForegroundColor Green
    $backendCmd = "title Pro-Charts Backend (Port 8000) && set PYTHONUNBUFFERED=1 && cd /d `"$BackendDir`" && `"$PythonExe`" -u -m uvicorn main:app --host 0.0.0.0 --port 8000"
    Start-Process -FilePath 'cmd.exe' -ArgumentList '/k', $backendCmd -WorkingDirectory $BackendDir -WindowStyle Minimized
}

# 4. Start Frontend on port 5173 if not already running
if (-not (Test-LocalPort 5173)) {
    Write-Host "[Pro-Charts] Starting Frontend UI (Port 5173)..." -ForegroundColor Green
    $frontendCmd = "title Pro-Charts Frontend (Port 5173) && cd /d `"$FrontendDir`" && npm run dev -- --port 5173 --strictPort"
    Start-Process -FilePath 'cmd.exe' -ArgumentList '/k', $frontendCmd -WorkingDirectory $FrontendDir -WindowStyle Minimized
}

# 5. Wait until both ports respond (up to 20 seconds)
$deadline = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $deadline) {
    if ((Test-LocalPort 8000) -and (Test-LocalPort 5173)) {
        break
    }
    Start-Sleep -Milliseconds 400
}

# 6. Open default browser to Pro-Charts
Start-Process 'http://localhost:5173'
