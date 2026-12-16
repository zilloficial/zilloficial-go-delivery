# Instalador da Ponte GO Delivery (Windows)
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
Write-Host "=== Ponte GO Delivery - instalacao ===" -ForegroundColor Cyan

function Achar-Python {
  foreach ($cmd in @("py", "python", "python3")) {
    $p = Get-Command $cmd -ErrorAction SilentlyContinue
    if ($p) {
      $v = & $cmd --version 2>&1
      if ($v -match "Python 3") { return $cmd }
    }
  }
  return $null
}

$py = Achar-Python
if (-not $py) {
  Write-Host "Python nao encontrado. Tentando instalar pelo winget..."
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    winget install --id Python.Python.3.12 -e --silent --accept-package-agreements --accept-source-agreements
    $env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
    $py = Achar-Python
  }
}
if (-not $py) {
  Write-Host ""
  Write-Host "Nao consegui instalar o Python automaticamente." -ForegroundColor Yellow
  Write-Host "1) Baixe em https://www.python.org/downloads/ (marque 'Add python.exe to PATH')"
  Write-Host "2) Instale e rode este instalar.bat de novo."
  Start-Process "https://www.python.org/downloads/"
  Read-Host "Pressione Enter para sair"
  exit 1
}
Write-Host "Python: $py"

Write-Host "Instalando PyMySQL..."
& $py -m pip install --quiet --upgrade pymysql
if ($LASTEXITCODE -ne 0) { Write-Host "Falha no pip. Confira a internet e tente de novo." -ForegroundColor Red; Read-Host "Enter para sair"; exit 1 }

# --- config: uma vez so. Se ja existe, mantem (atualizar nao reconfigura).
if (Test-Path "config.env") {
  Write-Host "Configuracao ja existe e sera mantida (configurar e uma vez so)."
  $r = Read-Host "Refazer a configuracao mesmo assim? (s/N)"
  if ($r -notmatch "^[sS]") { $pularConfig = $true }
}
if (-not $pularConfig) {
  Write-Host ""
  Write-Host "Assistente: ele detecta sozinho a tabela de pedidos/cupons do"
  Write-Host "seu sistema e mostra um cupom de exemplo para voce confirmar."
  & $py ponte.py --configurar
  if ($LASTEXITCODE -ne 0) {
    Write-Host "Configuracao nao concluida. Rode instalar.bat de novo." -ForegroundColor Red
    Read-Host "Enter para sair"; exit 1
  }
  $configurado = $true
}

if (-not $configurado) {
Write-Host ""
Write-Host "Testando conexoes..."
& $py ponte.py --test
if ($LASTEXITCODE -ne 0) {
  Write-Host "Teste falhou. Rode instalar.bat de novo para reconfigurar." -ForegroundColor Red
  Read-Host "Enter para sair"; exit 1
}
}

# --- tarefa agendada: inicia no logon e reinicia se cair ---
$pyw = (Get-Command $py).Source
if ($py -eq "py") { $exe = "pyw.exe"; $arg = "-3 `"$PSScriptRoot\ponte.py`"" }
else {
  $dirPy = Split-Path $pyw
  if (Test-Path "$dirPy\pythonw.exe") { $exe = "$dirPy\pythonw.exe" } else { $exe = $pyw }
  $arg = "`"$PSScriptRoot\ponte.py`""
}
try {
  $acao = New-ScheduledTaskAction -Execute $exe -Argument $arg -WorkingDirectory $PSScriptRoot
  $gatilho = New-ScheduledTaskTrigger -AtLogOn
  $conf = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Hours 0)
  Register-ScheduledTask -TaskName "GO Delivery Ponte" -Action $acao -Trigger $gatilho -Settings $conf -Force | Out-Null
  Start-ScheduledTask -TaskName "GO Delivery Ponte"
  Write-Host "Ponte instalada e rodando. Ela inicia sozinha com o Windows."
} catch {
  Write-Host "Nao consegui criar a tarefa agendada: $_" -ForegroundColor Yellow
  Write-Host "Use o iniciar.bat para ligar a ponte manualmente."
}

# --- atalhos na area de trabalho ---
try {
  $ws = New-Object -ComObject WScript.Shell
  $desktop = [Environment]::GetFolderPath("Desktop")
  foreach ($a in @(@("GO Ponte - Iniciar","iniciar.bat"), @("GO Ponte - Parar","parar.bat"), @("GO Ponte - Ver log","ver-log.bat"))) {
    $atalho = $ws.CreateShortcut("$desktop\$($a[0]).lnk")
    $atalho.TargetPath = "$PSScriptRoot\$($a[1])"
    $atalho.WorkingDirectory = $PSScriptRoot
    $atalho.Save()
  }
  Write-Host "Atalhos criados na area de trabalho."
} catch { Write-Host "Atalhos nao criados (sem problema): use os .bat desta pasta." }
Read-Host "Pronto. Pressione Enter para fechar"
