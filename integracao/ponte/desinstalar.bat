@echo off
chcp 65001 >nul
schtasks /End /TN "GO Delivery Ponte" 2>nul
schtasks /Delete /TN "GO Delivery Ponte" /F 2>nul
del "%USERPROFILE%\Desktop\GO Ponte - Iniciar.lnk" 2>nul
del "%USERPROFILE%\Desktop\GO Ponte - Parar.lnk" 2>nul
del "%USERPROFILE%\Desktop\GO Ponte - Ver log.lnk" 2>nul
echo Ponte desinstalada (tarefa e atalhos removidos).
echo Os arquivos desta pasta, incluindo config.env e logs, foram mantidos.
echo Apague a pasta manualmente se quiser remover tudo.
pause
