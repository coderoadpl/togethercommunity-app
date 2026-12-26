# Captured subprocess stderr

These files contain complete stderr, including final newlines, captured from
`psql (PostgreSQL) 17.12 (Debian 17.12-1.pgdg12+1)` with matching libpq 17.12
and `age v1.4.0`. PostgreSQL used `LC_ALL=C`, `-X -w -v VERBOSITY=verbose`,
`PGPASSFILE=/dev/null`, a test role and a test database. All subprocesses exited
with status 2 for psql or 1 for age. Tests replay the complete files through both
the subprocess capture boundary and the backup runner.

The PostgreSQL captures were made in disposable user/network namespaces. All
addresses were documentation ranges from the outset; no operational hosts or
credentials were used. The multi-address name is `multi.example.invalid`, mapped
to two documentation addresses in a namespace-local hosts file.

| Fixture | Reproduction |
| --- | --- |
| `refused.stderr` | Connect to an unused port on a documentation address assigned to loopback. |
| `unreachable.stderr` | Connect to an IPv6 documentation address without a route. |
| `no-route.stderr` | Connect through an explicit unreachable route. |
| `connection-timed-out.stderr` | Connect through a namespace-local veth pair to an unanswered address with a fixed neighbour entry; set the namespace's TCP SYN retry count to one and the libpq timeout to ten seconds. The kernel reports `Connection timed out` before libpq's deadline. |
| `timeout.stderr` | A local socket accepts TCP but never answers the SSL request; libpq's two-second deadline expires. |
| `dns.stderr` | Resolve `example.invalid` without a DNS route. |
| `multi-address.stderr` | Connect to two loopback-assigned documentation addresses for one hosts-file name, with no listener on either address. |
| `dns-no-password.stderr`, `timeout-no-password.stderr` | Repeat the corresponding case without `PGPASSWORD`. |
| `no-password.stderr` | A local protocol stub requests cleartext password authentication; real psql, with no password and SSL disabled for this fixture only, reports `fe_sendauth: no password supplied`. This is a client capture, not a capture from a PostgreSQL server. |
| `age-header.stderr` | Encrypt to `/dev/full`. |
| `age-nonce.stderr` | Encrypt to an append-open stdout file in a full, disposable tmpfs, leaving exactly enough of the file's last allocated page for the header but not the nonce. |
| `age-body.stderr` | Repeat with room for both the header and nonce but not the encrypted body. |

age used an ephemeral generated test recipient and non-sensitive input. Its
second report-guidance line is retained in every fixture. The tests that mutate
these captures or construct localized SQLSTATE messages are synthetic negative
tests, not additional captured output.
