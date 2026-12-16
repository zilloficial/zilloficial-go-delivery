@echo off
chcp 65001 >nul
schtasks /End /TN "GO Delivery Ponte"
echo Ponte parada. Para religar, use o iniciar.bat.
pause
