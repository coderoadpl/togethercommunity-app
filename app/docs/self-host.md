# Self-host Together

Prerequisites: Git, Docker Engine with Compose v2, and a machine with at least
2 GB RAM. Clone the repository, enter `app/`, and create the only configuration
file the stack reads:

```bash
git clone https://github.com/coderoadpl/togethercommunity-app.git together
cd together/app
cp .env.self-host.example .env
```

Fill every empty value in `.env`. Generate URL-safe secrets with
`openssl rand -hex 32`; use `openssl rand -base64 32` for
`SECRETS_MASTER_KEY`. `POSTGRES_PASSWORD` must remain URL-safe. Keep
`APP_BASE_DOMAIN` empty for single-tenant mode. The included Caddy proxy
overwrites `X-Forwarded-For`, matching the template's sanctioned
`AUTH_TRUSTED_PROXY_HEADER=x-forwarded-for`. `NODE_ENV=production` with
`APP_ENV=self-host` enables the strict production gate, so a real self-hoster
must set `PAYMENT_PROVIDER=stripe`, `EMAIL_PROVIDER=smtp` or `ses`, a matching
`EMAIL_FROM`, and `SECURE_COOKIES=true`. The template already selects Stripe,
SMTP, and secure cookies; fill its SMTP connection values before starting
Postgres, Together, and Caddy:

```bash
docker compose up -d --build
```

Open <http://localhost/register>, create the owner account, name the first
workspace, and the setup checklist appears in the authenticated panel. In
production, `TENANT_CREATION=open` is a bootstrap mode: the server atomically
allows the first workspace and rejects every later attempt. Set it to `closed`
after setup to make the intended steady-state configuration explicit.

The example uses Stripe and SMTP so a production installation never silently
accepts free fake purchases or discards outgoing mail. After creating the
workspace, add its Stripe credentials in the integration settings before
publishing paid offers. `PAYMENT_PROVIDER=fake`, `EMAIL_PROVIDER=dev`, and
`SECURE_COOKIES=false` are only accepted under an explicitly non-production
posture such as `APP_ENV=staging`; fake payments complete without charging and
the development mail sink sends nothing externally.

For a public domain, set `APP_BASE_URL=https://community.example.com` and keep
ports 80/443 reachable. Point DNS at this host.
Caddy obtains certificates on demand only after the hostname is a verified
tenant domain, matches the host in `APP_BASE_URL`, or is a one-level subdomain
of `APP_BASE_DOMAIN`; its approval endpoint is available solely inside the
Compose network. Set `APP_BASE_DOMAIN` only when running subdomain-based
multi-tenancy. TLS for unrelated custom tenant domains remains unavailable
until the domain-management package provides a verification flow.

`strict_sni_host on` makes Caddy reject a TLS request whose `Host` header does
not match the certificate name it served, so only admitted hostnames reach the
app. A static host matcher is not used in front of `reverse_proxy` because
on-demand TLS admits tenant custom domains that the Caddyfile cannot enumerate;
the approval endpoint stays the single admission gate. A different proxy must
provide the equivalent host allow-list.

Persistent data lives in the `postgres_data`, `caddy_data`, and `caddy_config`
volumes. Back up PostgreSQL before upgrades. To upgrade, check out the intended
release and run `docker compose up -d --build` again. Inspect health and logs
with `docker compose ps` and `docker compose logs -f app`.

Stopping or replacing the app container sends it `SIGTERM`, and the server
drains as described in the [Kubernetes shutdown contract](kubernetes.md#shutdown):
usually it exits as soon as the requests and background work in progress end,
at worst after 75 seconds. Docker kills a container 10 seconds after the signal
unless told otherwise, which would cut off that work and the pending
authentication e-mail, so the app service sets `stop_grace_period: 90s`. Keep it
when you adapt the Compose file.

Images are pulled from the AWS public mirror of Docker official images and from GitHub's registry for Mailpit because Docker Hub rate-limits anonymous pulls.
ECR Public allows one unauthenticated pull per second, so the quickstart probe,
Caddyfile test, and browser suites pull images one at a time with retries for
throttling and transient network failures.

## Clone-to-panel budget

`pnpm run quickstart:probe` performs a clean local Git clone, builds the real
production image, and runs it with the documented `APP_ENV=self-host`
production posture. Its disposable Compose override provides an SMTP capture
service. Before browser setup, the probe requires the built image's `/api/health`
to report `ksefValidator: ok`. It then registers an owner, creates the single
workspace, and waits for the setup checklist in Chrome. The probe also verifies
that running the seed twice leaves every table's row count unchanged. It fails when
clone-to-authenticated-panel takes 900 seconds or more, and the CI smoke job
executes that same automated path on every pull request. The first workspace
can be created before the registered address is verified; verification is
required for any later workspace creation where instance policy permits it.
