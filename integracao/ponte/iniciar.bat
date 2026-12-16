@echo off
chcp 65001 >nul
schtasks /Run /TN "GO Delivery Ponte" 2>nul
if %errorlevel% neq 0 (
  echo Tarefa nao encontrada. Rodando direto nesta janela (feche para parar)...
  cd /d "%~dp0"
  py -3 ponte.py 2>nul || python ponte.py
) else (
  echo Ponte iniciada.
  timeout /t 2 >nul
)
