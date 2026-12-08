# The work container: where every command from the space runs. Built locally by the connector
# (tagged with a hash of this folder), started read-only, without capabilities, as a non-root user.
FROM debian:bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl wget git jq ripgrep less nano unzip xz-utils procps openssh-client \
      python3 python3-pip python3-venv nodejs npm build-essential \
 && rm -rf /var/lib/apt/lists/*

# /home/agent is a named volume (packages installed with pip/npm persist); 1777 so any uid can use it.
RUN useradd -m -u 1000 -s /bin/bash agent \
 && mkdir -p /workspace /jobs /opt/agentspace \
 && chmod 1777 /home/agent /workspace /jobs

COPY jobrun.py /opt/agentspace/jobrun.py

ENV HOME=/home/agent \
    PATH=/home/agent/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    PIP_USER=1 \
    PIP_BREAK_SYSTEM_PACKAGES=1 \
    NPM_CONFIG_PREFIX=/home/agent/.local \
    PYTHONUNBUFFERED=1

USER agent
WORKDIR /workspace
CMD ["sleep", "infinity"]
