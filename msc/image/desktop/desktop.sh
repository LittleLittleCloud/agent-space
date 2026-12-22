#!/bin/sh
# Starts the desktop inside the work container, idempotently (msc runs it on the first computer or browser action, and
# again before each remote desktop session, which restarts whatever stopped): Xvnc on :1 (1280x800) serving
# VNC for control on loopback 5900, jwm, x11vnc view-only on loopback 5901, and PulseAudio with one virtual
# output ("desk") on /tmp/pulse/native. Logs go to /tmp/desktop/*.log.
set -eu
export DISPLAY=:1 LANG=C.UTF-8
SIZE="${DESKTOP_SIZE:-1280x800}"
LOGS=/tmp/desktop
mkdir -p "$LOGS"

# Whether the process in pid file $1 still runs.
alive() { [ -f "$LOGS/$1.pid" ] && kill -0 "$(cat "$LOGS/$1.pid")" 2>/dev/null; }
start() { name=$1; shift; "$@" >"$LOGS/$name.log" 2>&1 & echo $! >"$LOGS/$name.pid"; }

# Loopback only and no password: only a docker exec into this container can reach the VNC servers.
if ! alive xvnc; then
  rm -f /tmp/.X1-lock /tmp/.X11-unix/X1
  # The size stays fixed (the agent's screenshots keep one size). The clipboard syncs both ways.
  start xvnc Xvnc :1 -geometry "$SIZE" -depth 24 -nolisten tcp -localhost=1 -rfbport 5900 -FrameRate 30 -SecurityTypes None -UseBlacklist=0 \
    -AlwaysShared -AcceptSetDesktopSize=0
  for _ in $(seq 50); do [ -S /tmp/.X11-unix/X1 ] && break; sleep 0.1; done
fi
alive jwm || start jwm jwm
if ! alive pulse; then
  mkdir -p /tmp/pulse
  rm -f /tmp/pulse/native
  # One virtual output; the remote desktop records its monitor while a viewer has the sound on.
  # Its own HOME: PulseAudio won't start in a home it doesn't own, and the image's belongs to uid 1000,
  # while on Linux the container runs as the computer's own uid.
  start pulse env HOME=/tmp/pulse XDG_RUNTIME_DIR=/tmp/pulse pulseaudio -n --daemonize=no --exit-idle-time=-1 --use-pid-file=no \
    --load="module-null-sink sink_name=desk sink_properties=device.description=Desktop" \
    --load="module-native-protocol-unix socket=/tmp/pulse/native auth-anonymous=1"
fi
alive vnc-view || start vnc-view x11vnc -display :1 -localhost -rfbport 5901 -viewonly -forever -shared -nopw -noxdamage -quiet
# Wait until both ports listen. Look in /proc rather than connecting: Xvnc counts a connection that
# closes before the handshake as a failed login, and after five it greets everyone with RFB 003.003 and
# "too many security failures" (the blacklist), which every action calling this script would trip.
listening() { cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | grep -qi ":$(printf %04X "$1") [0-9A-F:]* 0A "; }
for _ in $(seq 50); do listening 5900 && listening 5901 && [ -S /tmp/pulse/native ] && break; sleep 0.1; done
echo ok
