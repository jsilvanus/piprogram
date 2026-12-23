#!/bin/sh
# Runs LibreOffice in its own systemd scope with a memory limit, so a heavy slide file cannot take the
# memory of the running services (or get piprogram itself stopped by the out-of-memory killer).
# Use it with PIPGM_SOFFICE=/home/pi/apps/piprogram/deploy/soffice-scope.sh
exec systemd-run --user --scope --quiet -p MemoryMax=1200M -p MemorySwapMax=0 -p CPUWeight=20 soffice "$@"
