@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist ponte.log (powershell -NoProfile -Command "Get-Content ponte.log -Tail 50 -Wait") else (echo Ainda nao ha log. Inicie a ponte primeiro. & pause)
