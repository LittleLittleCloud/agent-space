#!/bin/sh
# Shared by Dockerfile and Dockerfile.cuda: the tools every command can count on, and the
# non-root user commands run as. NODE_VERSION comes from the Dockerfile.
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates curl wget git jq ripgrep less nano unzip xz-utils procps openssh-client \
  python3 python3-pip python3-venv build-essential
rm -rf /var/lib/apt/lists/*

# Node LTS from nodejs.org (Ubuntu's own is older), checked against the published checksums.
case "$(dpkg --print-architecture)" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) echo "unsupported architecture" >&2; exit 1 ;; esac
file="node-${NODE_VERSION}-linux-${arch}.tar.xz"
cd /tmp
curl -fsSLO "https://nodejs.org/dist/${NODE_VERSION}/${file}"
curl -fsSL "https://nodejs.org/dist/${NODE_VERSION}/SHASUMS256.txt" | grep " ${file}\$" | sha256sum -c -
tar -xJf "${file}" -C /usr/local --strip-components=1 --exclude CHANGELOG.md --exclude LICENSE --exclude README.md
rm "${file}"

# Ubuntu images ship a user "ubuntu" with uid 1000; commands run as "agent" with that uid instead.
userdel -r ubuntu 2>/dev/null || true
useradd -m -u 1000 -s /bin/bash agent
mkdir -p /workspace /jobs /shares /opt/agentspace
# /home/agent becomes a named volume (pip/npm installs persist); 1777 so any uid can use it.
chmod 1777 /home/agent /workspace /jobs
