# Backup image licensing

The database backup image built from `deploy/backup.Dockerfile` ships only the
closed list of Debian system libraries below. Programs load them as unmodified,
separately packaged shared libraries. Each library stays unmodified, the image
carries its copyright notice, licence text and exact source version, and no code
from these libraries is copied into the application. Any other copyleft
dependency, including any AGPL library, needs a new dated decision.

## System libraries

This repository narrows the exception to this closed
list: GNU Readline `libreadline8` (GPL-3.0-or-later), the GNU C Library
  `libc6` (LGPL-2.1-or-later), the GCC runtime libraries `libgcc-s1` and
  `libstdc++6` (GPL-3.0-or-later WITH GCC-exception-3.1), GnuTLS `libgnutls30`
  (LGPL-2.1-or-later), Libtasn1 `libtasn1-6` (LGPL-2.1-or-later), Nettle
  `libnettle8` and `libhogweed6` (LGPL-3.0-or-later OR GPL-2.0-or-later), GMP
  `libgmp10` (LGPL-3.0-or-later OR GPL-2.0-or-later), Libidn2 `libidn2-0`
  (LGPL-3.0-or-later OR GPL-2.0-or-later), libunistring `libunistring2`
  (LGPL-3.0-or-later OR GPL-2.0-or-later) and keyutils `libkeyutils1`
  (LGPL-2.0-or-later).
- The notices in the image give clear directions to where the corresponding
  source of each exact version can be obtained, and the source stays obtainable
  there for as long as the image is offered.

## CA certificates and licence texts

- The same image may ship the CA certificate bundle from the Debian
  `ca-certificates` package (Mozilla certificate data, MPL-2.0), unmodified,
  with its copyright notice and exact source version.
- The same image may ship the Debian licence texts from `base-files`.
- Any other copyleft dependency needs a new dated decision.

The image carries `/usr/share/licenses/PACKAGES.tsv` and
`/usr/share/licenses/SOURCES.tsv` so recipients can locate the exact sources.
See [the backup runtime contract](../kubernetes.md#database-backup-runner) and
[the distribution notices](../../../THIRD-PARTY-LICENSES.md).
