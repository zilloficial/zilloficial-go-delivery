#!/usr/bin/env bash
# Instalador Linux (systemd do usuario). Windows: use instalar.bat
set -e
cd "$(dirname "$0")"
command -v python3 >/dev/null || { echo "Instale o Python 3 primeiro (ex.: sudo apt install python3 python3-pip)"; exit 1; }
python3 -m pip install --user --quiet pymysql || pip3 install --user pymysql
# Configurar e uma vez so: se ja existe config.env, mantem.
if [ -f config.env ]; then
  echo "Configuracao ja existe e sera mantida."
  read -r -p "Refazer a configuracao mesmo assim? (s/N) " refazer
  case "$refazer" in s|S) python3 ponte.py --configurar ;; esac
else
  python3 ponte.py --configurar
fi
read -r -p "Instalar servico do usuario (inicia sozinho)? (s/N) " r
case "$r" in s|S)
  mkdir -p ~/.config/systemd/user
  cat > ~/.config/systemd/user/go-ponte.service <<EOF
[Unit]
Description=Ponte GO Delivery (MySQL -> GO)
After=network.target
[Service]
WorkingDirectory=$PWD
ExecStart=$(command -v python3) $PWD/ponte.py
Restart=always
RestartSec=10
[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now go-ponte.service
  echo "Servico go-ponte rodando. Log: ponte.log / journalctl --user -u go-ponte -f"
  ;;
*) echo "Sem servico. Rode manualmente: python3 ponte.py" ;;
esac
