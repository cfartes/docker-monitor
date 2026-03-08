param(
  [switch]$InstallDeps
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$backendDir = Join-Path $root "backend"
$frontendDir = Join-Path $root "frontend"
$backendPort = 18000
$backendVenv = Join-Path $backendDir ".venv"
$backendActivate = Join-Path $backendVenv "Scripts\Activate.ps1"
$backendEnv = Join-Path $backendDir ".env"
$backendEnvExample = Join-Path $backendDir ".env.example"

if (!(Test-Path $backendDir)) { throw "Diretorio backend nao encontrado: $backendDir" }
if (!(Test-Path $frontendDir)) { throw "Diretorio frontend nao encontrado: $frontendDir" }

if (!(Test-Path $backendEnv) -and (Test-Path $backendEnvExample)) {
  Copy-Item $backendEnvExample $backendEnv
  Write-Host "Criado backend/.env a partir de .env.example"
}

if (!(Test-Path $backendActivate)) {
  Write-Host "Criando virtualenv do backend..."
  python -m venv $backendVenv
}

if ($InstallDeps) {
  Write-Host "Instalando dependencias do backend..."
  & powershell -NoProfile -ExecutionPolicy Bypass -Command "Set-Location '$backendDir'; . '$backendActivate'; pip install -r requirements.txt"

  Write-Host "Instalando dependencias do frontend..."
  & powershell -NoProfile -ExecutionPolicy Bypass -Command "Set-Location '$frontendDir'; npm install"
}

$backendCmd = "Set-Location '$backendDir'; . '$backendActivate'; uvicorn app.main:app --reload --reload-dir app --host 127.0.0.1 --port $backendPort"
$frontendCmd = "Set-Location '$frontendDir'; npm run dev"

Start-Process powershell -ArgumentList @("-NoExit", "-ExecutionPolicy", "Bypass", "-Command", $backendCmd) | Out-Null
Start-Process powershell -ArgumentList @("-NoExit", "-ExecutionPolicy", "Bypass", "-Command", $frontendCmd) | Out-Null

Write-Host "Backend e frontend iniciados em janelas separadas."
Write-Host "Backend:  http://127.0.0.1:$backendPort/api/health"
Write-Host "Frontend: http://localhost:5177 (ou proxima porta livre)"
