# The work container: where every command from the space runs. Built locally by the connector
# (tagged with a hash of this folder and its own version), started read-only, without capabilities, as a non-root user.
FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391

ARG NODE_VERSION=v26.14.0
COPY setup.sh /opt/agentspace/
# Strip CR in case a Windows checkout converted line endings.
RUN sed -i 's/\r$//' /opt/agentspace/setup.sh \
 && NODE_VERSION=${NODE_VERSION} sh /opt/agentspace/setup.sh

ENV HOME=/home/agent \
    PATH=/home/agent/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    PIP_USER=1 \
    PIP_BREAK_SYSTEM_PACKAGES=1 \
    NPM_CONFIG_PREFIX=/home/agent/.local \
    PYTHONUNBUFFERED=1

# The Linux msc of the connector's own version: it runs every job (msc jobrun: the command in its own process
# group, output and meta.json in /jobs/<id>). Last, so a new msc version reuses the layers above.
COPY --chmod=755 msc /opt/agentspace/msc

USER agent
WORKDIR /workspace
CMD ["sleep", "infinity"]
