#!/bin/sh
# Starts the desktop inside the work container, idempotently (the container's command runs it, and msc runs it
# again before each remote desktop session, which restarts whatever stopped): Xvfb on :1 (1280x800), jwm, and
# two x11vnc servers on loopback, 5900 for control and 5901 view-only. Logs go to /tmp/desktop/*.log.
set -eu
export DISPLAY=:1 LANG=C.UTF-8
SIZE="${DESKTOP_SIZE:-1280x800}"
LOGS=/tmp/desktop
mkdir -p "$LOGS"

# Whether the process in pid file $1 still runs.
alive() { [ -f "$LOGS/$1.pid" ] && kill -0 "$(cat "$LOGS/$1.pid")" 2>/dev/null; }
start() { name=$1; shift; "$@" >"$LOGS/$name.log" 2>&1 & echo $! >"$LOGS/$name.pid"; }

if ! alive xvfb; then
  rm -f /tmp/.X1-lock /tmp/.X11-unix/X1
  start xvfb Xvfb :1 -screen 0 "${SIZE}x24" -nolisten tcp
  for _ in $(seq 50); do [ -S /tmp/.X11-unix/X1 ] && break; sleep 0.1; done
fi
alive jwm || start jwm jwm
# Loopback only and no password: only a docker exec into this container can reach them.
alive vnc || start vnc x11vnc -display :1 -localhost -rfbport 5900 -forever -shared -nopw -noxdamage -quiet
alive vnc-view || start vnc-view x11vnc -display :1 -localhost -rfbport 5901 -viewonly -forever -shared -nopw -noxdamage -quiet
for _ in $(seq 50); do socat -u OPEN:/dev/null TCP:127.0.0.1:5901 2>/dev/null && socat -u OPEN:/dev/null TCP:127.0.0.1:5900 2>/dev/null && break; sleep 0.1; done
echo ok
