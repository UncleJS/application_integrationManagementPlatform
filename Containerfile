# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
#
# IMP dev image: Bun on UBI 10 minimal. Source is baked in and the web UI is
# built at image build time (no bind mounts); rebuild with ./scripts/build.sh
# (or ./scripts/restart.sh --build) after code changes.
ARG UBI_IMAGE=registry.access.redhat.com/ubi10/ubi-minimal:10.3-1795196920
FROM ${UBI_IMAGE}

# Early label so every layer of this build is attributable to the repo
# (scripts/uninstall.sh removes images by this label).
LABEL io.imp.project=imp

ARG BUN_VERSION=1.4.4

# git-core: design releases are committed and pushed with the git CLI (optional Git target).
RUN microdnf install -y --nodocs curl tar gzip ca-certificates shadow-utils gawk procps-ng \
        iputils bind-utils nmap-ncat unzip findutils git-core \
    && microdnf clean all

# Pinned Bun release, verified against the release's SHASUMS256.txt.
RUN set -eux; \
    case "$(uname -m)" in \
      x86_64)  bun_arch=x64 ;; \
      aarch64) bun_arch=aarch64 ;; \
      *) echo "unsupported arch $(uname -m)" >&2; exit 1 ;; \
    esac; \
    tmp="$(mktemp -d)"; cd "${tmp}"; \
    base="https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}"; \
    curl -fsSLO "${base}/bun-linux-${bun_arch}.zip"; \
    curl -fsSLO "${base}/SHASUMS256.txt"; \
    grep " bun-linux-${bun_arch}.zip\$" SHASUMS256.txt | sha256sum -c -; \
    unzip -q "bun-linux-${bun_arch}.zip"; \
    install -m 0755 "bun-linux-${bun_arch}/bun" /usr/local/bin/bun; \
    ln -s bun /usr/local/bin/bunx; \
    cd /; rm -rf "${tmp}"; \
    bun --version

# Unprivileged runtime user, created before any COPY so files are owned by it
# from the start (no separate chown layer).
RUN useradd -m -u 10001 -d /home/bun -s /bin/bash bun \
    && install -d -o bun -g bun /workspace /workspace-state

USER bun
WORKDIR /workspace
ENV IMP_NODE_ENV=development

# Dependencies first, so source edits don't invalidate the install layer.
# bun.lock* matches nothing when the lockfile is absent (run ./scripts/lock.sh).
COPY --chown=bun:bun package.json bunfig.toml bun.lock* ./
RUN if [ -f bun.lock ]; then bun install --frozen-lockfile --no-progress; \
    else bun install --no-progress; fi

COPY --chown=bun:bun tsconfig.json tsconfig.base.json ./
COPY --chown=bun:bun scripts ./scripts
COPY --chown=bun:bun tests ./tests
COPY --chown=bun:bun docs ./docs
COPY --chown=bun:bun src ./src

# Build the web UI once, at image build time. The API process serves
# src/web/dist (see src/api/server.ts); there is no Vite dev server in the
# container. Rebuild the image (./scripts/restart.sh --build) after UI changes.
RUN bun x vite build --config src/web/vite.config.ts \
    && test -f src/web/dist/index.html

CMD ["bash", "scripts/dev-entrypoint.sh"]
