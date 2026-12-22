# The desktop layer of the work image (msc set desktop on), for computer use and the remote desktop inside
# the container: a virtual X display with its VNC server (TigerVNC's Xvnc, which also syncs the clipboard both
# ways), a second, view-only VNC server (x11vnc), a small window manager with a taskbar (jwm), a terminal, and
# a sound server (PulseAudio, one virtual output) for the remote desktop's audio, on top of the work image (BASE
# is its local tag). About 200 MB more.
#
# Nothing listens outside the container: msc reaches VNC through `docker exec -i … socat` (127.0.0.1:5900 to
# control, :5901 view-only), records audio with `docker exec … parec` while a viewer has it on, and drives mouse, keyboard and screenshots with `docker exec … msc desktop` (XTest
# and XGetImage, no xdotool or Python), so no port is published and it works with the network off too.
#
# Kept small on purpose (a full XFCE with cua's computer-server was 1.4 GB more):
#  - jwm + xterm instead of XFCE (GTK 3 and icon themes).
#  - Removed after install, with dpkg --force-depends (commands run as a non-root user, so nobody runs apt in
#    this container afterwards):
#    - Mesa: the X server only links libGL, nothing here renders OpenGL, and it drops LLVM (~180 MB).
#    - libasound2-plugins and the video codecs only it pulls in (libavcodec, x264, x265, aom…, ~58 MB): the
#      ALSA plugins aren't used, apps reach PulseAudio directly.
#    - systemd and iso-codes (~39 MB): PulseAudio's packaging depends on them, the daemon here doesn't.
#  - No docs, man pages or translations (dpkg path-exclude); fonts-droid-fallback covers CJK in 7 MB (xterm
#    draws with Xft fonts, so it shows CJK too; its default core fonts have none).
#
# With CHROME=1 (msc set browser on) it also carries Chrome for the browser tool: msc downloads Chrome for
# Testing into chrome/ (trimmed, about 370 MB) and the libraries it needs come from apt here (about 90 MB, and
# libgbm1 stays). With CHROME=0, chrome/ is empty. msc browser starts Chrome on the desktop when first used.
ARG BASE
FROM ${BASE}
ARG CHROME=0

USER root
COPY desktop.sh /opt/agentspace/
RUN sed -i 's/\r$//' /opt/agentspace/desktop.sh \
 && chmod 755 /opt/agentspace/desktop.sh \
 && printf 'path-exclude=/usr/share/doc/*\npath-exclude=/usr/share/man/*\npath-exclude=/usr/share/info/*\npath-exclude=/usr/share/locale/*\n' > /etc/dpkg/dpkg.cfg.d/01-slim \
 && export DEBIAN_FRONTEND=noninteractive \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      tigervnc-standalone-server x11vnc socat jwm xterm libxtst6 fonts-dejavu-core fonts-droid-fallback \
      pulseaudio pulseaudio-utils \
 && if [ "$CHROME" = 1 ]; then apt-get install -y --no-install-recommends \
      libnss3 libnspr4 libatk-bridge2.0-0t64 libatk1.0-0t64 libcups2t64 libxkbcommon0 libxcomposite1 libxdamage1 \
      libxrandr2 libgtk-3-0t64 libgbm1 libasound2t64 libpango-1.0-0 libcairo2 libdbus-1-3 libudev1 fonts-liberation; \
    else dpkg --purge --force-depends libgbm1; fi \
 && dpkg --purge --force-depends libgl1-mesa-dri libglx-mesa0 mesa-libgallium libllvm20 \
      libasound2-plugins libavcodec60 libaom3 libcodec2-1.2 libdav1d7 libgsm1 libjxl0.7 liblcms2-2 libopenjp2-7 \
      librav1e0 libshine3 libsnappy1v5 libspeex1 libsvtav1enc1d1 libswresample4 libtheora0 libtwolame0 libvpx9 \
      libwebpmux3 libx264-164 libx265-199 libxvidcore4 libzvbi0t64 libavutil58 libhwy1t64 libnuma1 libva-drm2 \
      libva-x11-2 libva2 libvdpau1 libxcb-dri3-0 libzvbi-common ocl-icd-libopencl1 \
      systemd libsystemd-shared libpam-systemd systemd-dev iso-codes \
 && printf 'XTerm*faceName: DejaVu Sans Mono\nXTerm*faceSize: 10\nXTerm*faceNameDoublesize: Droid Sans Fallback\n' >> /etc/X11/app-defaults/XTerm \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/*

# Its own layer, after apt: a new Chrome rebuilds only this. --chmod because a zip unpacked on Windows has no
# executable bits (and a later chmod would copy every file into a new layer).
COPY --chmod=755 chrome/ /opt/chrome/

# Apps find the sound server on the tmpfs (desktop.sh starts it).
ENV LANG=C.UTF-8 DISPLAY=:1 PULSE_SERVER=unix:/tmp/pulse/native
USER agent
# The desktop runs as long as the container: closing it would close the windows the agent opened.
CMD ["sh", "-c", "/opt/agentspace/desktop.sh >/dev/null; exec sleep infinity"]
