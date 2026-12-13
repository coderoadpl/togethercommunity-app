FROM --platform=$BUILDPLATFORM public.ecr.aws/docker/library/node:24-bookworm@sha256:19cd848a0e073d34bd8cd5545a1b6b4d28489b3e3b607366621ced442bd5f6b4 AS builder
WORKDIR /build
ENV CI=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs ./
RUN corepack enable && corepack prepare --activate && pnpm install --frozen-lockfile
COPY scripts/backup-runner.ts ./scripts/backup-runner.ts
COPY scripts/backup/ ./scripts/backup/
RUN test -s /etc/ssl/certs/ca-certificates.crt && pnpm run build:backup
ARG TARGETARCH
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) sha=63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd ;; \
      arm64) sha=2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436 ;; \
      *) exit 1 ;; \
    esac; \
    curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location \
      "https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-${TARGETARCH}.tar.gz" -o age.tar.gz; \
    printf '%s  %s\n' "$sha" age.tar.gz | sha256sum --check; \
    tar -xzf age.tar.gz age/age age/LICENSE

FROM public.ecr.aws/docker/library/node:24-bookworm-slim@sha256:235600a8101ab264e117b1768e925532262668dc9b581ef1dd7d96ced463b8e7 AS node

FROM docker.io/library/postgres:17.12-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7 AS runtime-files
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=builder /build/age/age /usr/local/bin/age
RUN set -eu; \
    mkdir -p /runtime/usr/local/bin /runtime/work /runtime/etc; \
    cp /usr/local/bin/node /usr/local/bin/age /usr/lib/postgresql/17/bin/psql /usr/lib/postgresql/17/bin/pg_dump /runtime/usr/local/bin/; \
    for binary in node pg_dump psql; do LC_ALL=C ldd "/runtime/usr/local/bin/$binary"; done > /tmp/backup-libraries; \
    if grep -F 'not found' /tmp/backup-libraries; then exit 1; fi; \
    awk '$3 ~ /^\// { print $3 } $1 ~ /^\// { print $1 }' /tmp/backup-libraries | sort -u > /tmp/backup-library-paths; \
    xargs -r cp -L --parents -t /runtime < /tmp/backup-library-paths; \
    printf 'backup:x:65532:65532:backup:/work:/nonexistent\n' > /runtime/etc/passwd; \
    printf 'backup:x:65532:\n' > /runtime/etc/group; \
    chown 65532:65532 /runtime/work; \
    for binary in node psql pg_dump age; do chroot /runtime "/usr/local/bin/$binary" --version; done

FROM scratch
ARG APP_VERSION=
ARG APP_COMMIT_SHA=
LABEL org.opencontainers.image.version="$APP_VERSION" \
      org.opencontainers.image.revision="$APP_COMMIT_SHA"
ENV HOME=/work TMPDIR=/work NODE_ENV=production NODE_NO_WARNINGS=1
COPY --from=runtime-files /runtime/ /
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=runtime-files /usr/share/doc/postgresql-client-17/copyright /usr/share/licenses/postgresql
COPY --from=node /usr/local/LICENSE /usr/share/licenses/node
COPY --from=builder /build/age/LICENSE /usr/share/licenses/age
COPY --from=builder /build/dist/backup/runner.cjs /opt/backup/runner.cjs
WORKDIR /work
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/node", "/opt/backup/runner.cjs"]
