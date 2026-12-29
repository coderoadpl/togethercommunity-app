# Self-host Together

Prerequisites: Git, Docker Engine with Compose v2, and a machine with at least
2 GB RAM. Clone the repository, enter `app/`, and create the only configuration
file the stack reads:

```bash
git clone https://github.com/coderoadpl/togethercommunity-app.git together
cd together/app
cp .env.self-host.example .env
```

Fill the required values in `.env`. Generate URL-safe secrets with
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
tenant domain, matches the host in `APP_BASE_URL`, or is an existing workspace's
one-level subdomain of `APP_BASE_DOMAIN`; its approval endpoint is solely inside the
Compose network. Set `APP_BASE_DOMAIN` only when running subdomain-based
multi-tenancy. In manual mode, a pending custom domain does not route to
that workspace even on a single-workspace installation.

`strict_sni_host on` makes Caddy reject a TLS request whose `Host` header does
not match the certificate name it served. A static host matcher is not used
in front of `reverse_proxy` because on-demand TLS admits tenant custom domains
that the Caddyfile cannot enumerate. A different proxy must provide the
equivalent certificate admission and keep the private endpoint unexposed.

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

## Enable self-service custom domains

Manual activation is the default. To enable the [DNS verification flow](custom-domains.md#dns-mode-on-a-self-hosted-edge),
deploy the updated Caddy configuration before selecting `DOMAIN_PROVISIONER=dns`.
In `.env`, set `APP_CUSTOM_DOMAIN_TARGET` to a public edge hostname such as
`edge.example.org`, set a dedicated `DOMAIN_CHECK_SECRET` generated with
`openssl rand -hex 32`, and leave all four Vercel provisioning settings unset.
Set `DOMAIN_PROVISIONER_APEX_A_RECORD` to your public edge IPv4 only if you
want to offer apex attachments. Keep the same signing key on every web replica.

The app needs access to its recursive resolver, to public authoritative DNS
servers over UDP/TCP 53, and to the public edge over TCP 80, including from
inside the Compose network. Verify that your firewall and NAT allow those paths
without allowing private challenge destinations. A custom proxy must preserve
Host, path and query for only the exact, unencoded
`/.well-known/together-domain-check` path, with or without a query, on port 80
without redirecting it. Leave `/.well-known/acme-challenge/*` to the
certificate server. Other public HTTP requests still redirect to HTTPS, and
local Compose setup keeps its usual HTTP behavior.

Owners can press **Check now** as soon as their records are published. To run
automatic checks, configure one scheduler to call `/api/internal/domain-check`
every 15 minutes using `CRON_SECRET`; Compose does not schedule this endpoint
itself. The check processes pending domains and, among the active ones, only the
hosts that hold a Studio override; without the scheduler
[Studio recovery](custom-domains.md#recover-studio-when-its-address-breaks) does
not start by itself.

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
