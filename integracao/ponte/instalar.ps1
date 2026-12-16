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

# --- config ---
if (Test-Path "config.env") {
  $r = Read-Host "Ja existe config.env. Refazer as perguntas? (s/N)"
  if ($r -notmatch "^[sS]") { $pularConfig = $true }
}
if (-not $pularConfig) {
  Write-Host ""
  Write-Host "Dados do MySQL do sistema de pedidos (Enter aceita o padrao):"
  $host_ = Read-Host "Host do MySQL [localhost]"; if (-not $host_) { $host_ = "localhost" }
  $porta = Read-Host "Porta [3306]"; if (-not $porta) { $porta = "3306" }
  $banco = Read-Host "Nome do banco de dados"
  $usuario = Read-Host "Usuario do MySQL"
  $senhaSegura = Read-Host "Senha do MySQL (nao aparece na tela)" -AsSecureString
  $senha = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($senhaSegura))
  $tabela = Read-Host "Tabela de pedidos [pedidos]"; if (-not $tabela) { $tabela = "pedidos" }
  Write-Host ""
  Write-Host "Chave do GO: no app, Perfil > Integracao de pedidos > gerar chave."
  $chave = Read-Host "Cole a chave do GO Delivery"

  $cfg = Get-Content "config.example" -Raw
  $cfg = $cfg -replace "(?m)^MYSQL_HOST=.*", "MYSQL_HOST=$host_"
  $cfg = $cfg -replace "(?m)^MYSQL_PORT=.*", "MYSQL_PORT=$porta"
  $cfg = $cfg -replace "(?m)^MYSQL_DATABASE=.*", "MYSQL_DATABASE=$banco"
  $cfg = $cfg -replace "(?m)^MYSQL_USER=.*", "MYSQL_USER=$usuario"
  $cfg = $cfg -replace "(?m)^MYSQL_PASSWORD=.*", "MYSQL_PASSWORD=$senha"
  $cfg = $cfg -replace "(?m)^MYSQL_ORDERS_TABLE=.*", "MYSQL_ORDERS_TABLE=$tabela"
  $cfg = $cfg -replace "(?m)^GO_API_KEY=.*", "GO_API_KEY=$chave"
  Set-Content "config.env" $cfg -Encoding UTF8
  Write-Host "config.env criado. Se os nomes das colunas do seu PDV forem diferentes,"
  Write-Host "ajuste as linhas COL_* do config.env (veja o README, parte do tecnico)."
}

Write-Host ""
Write-Host "Testando conexoes..."
& $py ponte.py --test
if ($LASTEXITCODE -ne 0) {
  Write-Host "Teste falhou. Corrija o config.env e rode instalar.bat de novo." -ForegroundColor Red
  Read-Host "Enter para sair"; exit 1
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
