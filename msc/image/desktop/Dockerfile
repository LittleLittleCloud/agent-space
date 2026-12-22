# The desktop layer of the work image (msc set desktop on), for computer use and the remote desktop inside
# the container: a virtual X display (Xvfb), a small window manager with a taskbar (jwm), a terminal and a VNC
# server, on top of the work image (BASE is its local tag). About 150 MB more.
#
# Nothing listens outside the container: msc reaches VNC through `docker exec -i … socat` (127.0.0.1:5900 to
# control, :5901 view-only) and drives mouse, keyboard and screenshots with `docker exec … msc desktop` (XTest
# and XGetImage, no xdotool or Python), so no port is published and it works with the network off too.
#
# Kept small on purpose (a full XFCE with cua's computer-server was 1.4 GB more):
#  - jwm + xterm instead of XFCE (GTK 3 and icon themes).
#  - Mesa is removed after install: Xvfb only links libGL, nothing here renders OpenGL, and it drops LLVM
#    (~180 MB). Commands run as a non-root user, so nobody runs apt in this container afterwards.
#  - No docs, man pages or translations (dpkg path-exclude); fonts-droid-fallback covers CJK in 7 MB.
ARG BASE
FROM ${BASE}

USER root
COPY desktop.sh /opt/agentspace/
RUN sed -i 's/\r$//' /opt/agentspace/desktop.sh \
 && chmod 755 /opt/agentspace/desktop.sh \
 && printf 'path-exclude=/usr/share/doc/*\npath-exclude=/usr/share/man/*\npath-exclude=/usr/share/info/*\npath-exclude=/usr/share/locale/*\n' > /etc/dpkg/dpkg.cfg.d/01-slim \
 && export DEBIAN_FRONTEND=noninteractive \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      xvfb x11vnc socat jwm xterm libxtst6 fonts-dejavu-core fonts-droid-fallback \
 && dpkg --purge --force-depends libgl1-mesa-dri libglx-mesa0 mesa-libgallium libllvm20 libgbm1 \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/*

ENV LANG=C.UTF-8 DISPLAY=:1
USER agent
# The desktop runs as long as the container: closing it would close the windows the agent opened.
CMD ["sh", "-c", "/opt/agentspace/desktop.sh >/dev/null; exec sleep infinity"]
