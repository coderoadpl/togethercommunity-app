FROM --platform=$BUILDPLATFORM public.ecr.aws/docker/library/node:24-bookworm@sha256:19cd848a0e073d34bd8cd5545a1b6b4d28489b3e3b607366621ced442bd5f6b4 AS builder
WORKDIR /build
ENV CI=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs ./
RUN corepack enable && corepack prepare --activate && pnpm install --frozen-lockfile
COPY scripts/backup-runner.ts ./scripts/backup-runner.ts
COPY scripts/backup/ ./scripts/backup/
RUN test -s /etc/ssl/certs/ca-certificates.crt && pnpm run build:backup
RUN test -s /usr/share/doc/ca-certificates/copyright && \
    LC_ALL=C dpkg-query -W -f='${Package}\t${Version}\t${source:Package}\t${source:Version}\n' ca-certificates > /build/ca-certificates.tsv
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
    export LC_ALL=C; \
    mkdir -p /runtime/usr/local/bin /runtime/work /runtime/etc; \
    cp /usr/local/bin/node /usr/local/bin/age /usr/lib/postgresql/17/bin/psql /usr/lib/postgresql/17/bin/pg_dump /runtime/usr/local/bin/; \
    for binary in node pg_dump psql; do ldd "/runtime/usr/local/bin/$binary"; done > /tmp/backup-libraries; \
    if grep -F 'not found' /tmp/backup-libraries; then exit 1; fi; \
    awk '$3 ~ /^\// { print $3 } $1 ~ /^\// { print $1 }' /tmp/backup-libraries | sort -u > /tmp/backup-library-paths; \
    xargs -r cp -L --parents -t /runtime < /tmp/backup-library-paths; \
    printf 'backup:x:65532:65532:backup:/work:/nonexistent\n' > /runtime/etc/passwd; \
    printf 'backup:x:65532:\n' > /runtime/etc/group; \
    chown 65532:65532 /runtime/work; \
    for binary in node psql pg_dump age; do chroot /runtime "/usr/local/bin/$binary" --version; done

COPY --from=builder /build/ca-certificates.tsv /tmp/backup-ca-certificates.tsv
COPY backup-image-libraries.tsv /tmp/backup-library-allowlist.tsv
RUN set -eu; \
    export LC_ALL=C; \
    query_package_owners() { \
      dpkg-query -S -- "$1" 2>/dev/null || return 1; \
    }; \
    package_owners() { \
      resolved=$(readlink -f -- "$1") || return 1; \
      case "$resolved" in \
        /usr/lib/*|/usr/lib64/*) alternate=${resolved#/usr} ;; \
        /lib/*|/lib64/*) alternate=/usr$resolved ;; \
        *) alternate= ;; \
      esac; \
      for path in "$resolved" "$alternate"; do \
        [ -n "$path" ] || continue; \
        owners=$(query_package_owners "$path") || continue; \
        owners=$(printf '%s\n' "$owners" | awk -F ': ' -v path="$path" '$2 == path && $1 !~ /^diversion / { gsub(/, /, "\n", $1); print $1 }') || return 1; \
        if [ -n "$owners" ]; then printf '%s\n' "$owners"; return $?; fi; \
      done; \
      return 1; \
    }; \
    while IFS= read -r path; do \
      if ! owners=$(package_owners "$path"); then \
        printf 'No Debian package owns %s\n' "$path" >&2; exit 1; \
      fi; \
      printf '%s\n' "$owners"; \
    done < /tmp/backup-library-paths > /tmp/backup-library-packages; \
    while IFS= read -r package; do \
      name=${package%%:*}; \
      if ! awk -F '\t' -v package="$name" '$1 == package { found = 1 } END { exit !found }' /tmp/backup-library-allowlist.tsv; then \
        printf 'Unapproved backup library package: %s\n' "$name" >&2; exit 1; \
      fi; \
    done < /tmp/backup-library-packages; \
    { cat /tmp/backup-library-paths; printf '%s\n' /usr/lib/postgresql/17/bin/psql /usr/lib/postgresql/17/bin/pg_dump /usr/share/common-licenses; } > /tmp/backup-debian-paths; \
    while IFS= read -r path; do \
      if ! owners=$(package_owners "$path"); then \
        printf 'No Debian package owns %s\n' "$path" >&2; exit 1; \
      fi; \
      printf '%s\n' "$owners"; \
    done < /tmp/backup-debian-paths > /tmp/backup-package-owners; \
    sort -u /tmp/backup-package-owners > /tmp/backup-packages; \
    mkdir -p /runtime/usr/share/licenses; \
    cp -a /usr/share/common-licenses /runtime/usr/share/common-licenses; \
    while IFS= read -r package; do \
      name=${package%%:*}; \
      copyright=/usr/share/doc/$name/copyright; \
      if [ ! -s "$copyright" ]; then \
        printf 'Missing Debian copyright for %s\n' "$package" >&2; exit 1; \
      fi; \
      cp -L -- "$copyright" "/runtime/usr/share/licenses/$name"; \
      dpkg-query -W -f='${Package}\t${Version}\t${source:Package}\t${source:Version}\n' "$package"; \
    done < /tmp/backup-packages > /tmp/backup-package-rows; \
    sort -u /tmp/backup-package-rows /tmp/backup-ca-certificates.tsv > /runtime/usr/share/licenses/PACKAGES.tsv; \
    awk -F '\t' 'function encode(value) { gsub(/%/, "%25", value); gsub(/:/, "%3A", value); gsub(/\+/, "%2B", value); gsub(/~/, "%7E", value); return value } { if ($4 ~ /\.pgdg/) { version = $4; sub(/^[0-9]+:/, "", version); url = "https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/" $3 "/" $3 "_" encode(version) ".dsc" } else { url = "https://snapshot.debian.org/package/" encode($3) "/" encode($4) "/" } print $1 "\t" $3 "\t" $4 "\t" url }' \
      /runtime/usr/share/licenses/PACKAGES.tsv > /runtime/usr/share/licenses/SOURCES.tsv

FROM scratch
ARG APP_VERSION=
ARG APP_COMMIT_SHA=
LABEL org.opencontainers.image.version="$APP_VERSION" \
      org.opencontainers.image.revision="$APP_COMMIT_SHA"
ENV HOME=/work TMPDIR=/work NODE_ENV=production NODE_NO_WARNINGS=1
COPY --from=runtime-files /runtime/ /
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=builder /usr/share/doc/ca-certificates/copyright /usr/share/licenses/ca-certificates
COPY --chmod=0444 backup-image-NOTICE.txt /usr/share/licenses/NOTICE
COPY --from=runtime-files /usr/share/doc/postgresql-client-17/copyright /usr/share/licenses/postgresql
COPY --from=node /usr/local/LICENSE /usr/share/licenses/node
COPY --from=builder /build/age/LICENSE /usr/share/licenses/age
COPY --from=builder /build/dist/backup/runner.cjs /opt/backup/runner.cjs
COPY --from=builder --chmod=0444 /build/dist/backup/THIRD-PARTY-NOTICES.txt /usr/share/licenses/runner/THIRD-PARTY-NOTICES.txt
WORKDIR /work
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/node", "/opt/backup/runner.cjs"]
