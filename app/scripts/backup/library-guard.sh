#!/bin/sh
set -eu
export LC_ALL=C

runtime=$1
allowlist=$2
work=$3
share=${4:-/usr/share}

if [ ! -s "$allowlist" ]; then
  printf 'Empty backup library allowlist\n' >&2
  exit 1
fi

package_owners() {
  resolved=$(readlink -f -- "$1") || return 1
  case "$resolved" in
    /usr/lib/*|/usr/lib64/*) alternate=${resolved#/usr} ;;
    /lib/*|/lib64/*) alternate=/usr$resolved ;;
    *) alternate= ;;
  esac
  for path in "$resolved" "$alternate"; do
    [ -n "$path" ] || continue
    owners=$(dpkg-query -S -- "$path" 2>/dev/null) || continue
    owners=$(printf '%s\n' "$owners" | awk -F ': ' -v path="$path" '$2 == path && $1 !~ /^diversion / { gsub(/, /, "\n", $1); print $1 }') || return 1
    if [ -n "$owners" ]; then printf '%s\n' "$owners"; return 0; fi
  done
  return 1
}

find "$runtime" \( -type f -o -type l \) -name '*.so*' > "$work/backup-runtime-libraries"
while IFS= read -r file; do
  library=${file#"$runtime"}
  if ! owners=$(package_owners "$library"); then
    printf 'No Debian package owns %s\n' "$library" >&2
    exit 1
  fi
  printf '%s\n' "$owners"
done < "$work/backup-runtime-libraries" > "$work/backup-library-packages"

while IFS= read -r package; do
  name=${package%%:*}
  if ! awk -F '\t' -v package="$name" '$1 == package { found = 1 } END { exit !found }' "$allowlist"; then
    printf 'Unapproved backup library package: %s\n' "$name" >&2
    exit 1
  fi
done < "$work/backup-library-packages"

printf '%s\n' /usr/lib/postgresql/17/bin/psql /usr/lib/postgresql/17/bin/pg_dump /usr/share/common-licenses > "$work/backup-debian-paths"
while IFS= read -r path; do
  if ! owners=$(package_owners "$path"); then
    printf 'No Debian package owns %s\n' "$path" >&2
    exit 1
  fi
  printf '%s\n' "$owners"
done < "$work/backup-debian-paths" > "$work/backup-package-owners"
sort -u "$work/backup-library-packages" "$work/backup-package-owners" > "$work/backup-packages"
mkdir -p "$runtime/usr/share/licenses"
cp -a "$share/common-licenses" "$runtime/usr/share/common-licenses"
while IFS= read -r package; do
  name=${package%%:*}
  copyright=$share/doc/$name/copyright
  if [ ! -s "$copyright" ]; then
    printf 'Missing Debian copyright for %s\n' "$package" >&2
    exit 1
  fi
  cp -L -- "$copyright" "$runtime/usr/share/licenses/$name"
  dpkg-query -W -f='${Package}\t${Version}\t${source:Package}\t${source:Version}\n' "$package"
done < "$work/backup-packages" > "$work/backup-package-rows"
sort -u "$work/backup-package-rows" "$work/backup-ca-certificates.tsv" > "$runtime/usr/share/licenses/PACKAGES.tsv"
