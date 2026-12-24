# Move a shop address to the built-in storefront

This runbook moves a workspace's shop address from an [external
storefront](shop-integration.md#built-in-or-external-storefront) to the
[built-in one](shop.md#built-in-storefront) while the address keeps answering. It
carries out [section 9.2 of the
PRD](../tasks/prd-builtin-storefront-and-surface-domains.md#92-a-workspace-that-replaces-an-external-storefront-on-its-shop-address)
step by step. The external storefront keeps running until the last step, so every
step before it can be undone.

It assumes an installation whose edge sends the shop address to an external
storefront and every other admitted name to Together. Two people are involved:

- the **owner** of the workspace, in Studio or with the [CLI](cli.md);
- the **operator** of the installation, at the edge.

The examples use the workspace `acme`, its main address
`https://main.example.com` and its shop address `https://shop.example.com`. Run
the commands from `app/`. The CLI commands need `--api-url` with the main address
and an owner's session (`login --email <email> --password <password>`, see
[CLI](cli.md)).

## What cannot be done yet

Read this before you plan a date. These parts of the PRD's steps have no
counterpart in the application today:

| Missing | Consequence |
|---|---|
| The cart `/cart`: it answers `404` ([Shop](shop.md#built-in-storefront)) | "A test-mode purchase from the built-in cart" is not possible. A buyer pays for one product at a time, with **Buy now** on its page `/p/<slug>`, or for a [sales link](shop.md#sales-link-page) |
| A price that the comparison script can read on every built-in page | Where a page states none in its head tags or structured data, the price is `could not compare`; compare it by eye. [Step 3](#step-3-compare) shows how to find out |
| CLI commands to add, check or remove a custom domain: `domain show` only reads | Step 1 and its rollback are done in Studio |

**Do not carry out step 5 for a live shop that sells from a cart until your
release has one.** Steps 1–4 can be rehearsed on a workspace that does not sell.

## The order Together enforces

An `external` storefront and a domain assigned to the Storefront exclude each
other. Together refuses the change that would combine them, with exit status `2`,
and saves nothing of the refused command:

| Direction | First | Then | Refused in the other order with |
|---|---|---|---|
| Switch | step 2: mode `builtin` | step 4: assign the shop address | `The storefront role cannot be assigned while the storefront mode is external; switch the storefront mode to builtin first` |
| Rollback | undo step 4: clear the assignment | undo step 2: mode `external` | `The storefront mode cannot be external while a domain is assigned to the storefront role; clear that assignment first` |

A workspace that already had both when this rule arrived keeps them. The
prerequisites say what to do with it.

## Prerequisites

### The installation

- **The built-in storefront is on.** The operator sets
  `BUILTIN_STOREFRONT=enabled` for the application; the default is `disabled`, and
  server environment validation refuses `enabled` on the static edge
  ([Shop](shop.md#built-in-storefront)). The switch covers the whole installation:
  it makes the shop pages public for **every** workspace whose [storefront
  setting](settings.md#storefront) is `builtin`. That is the default of every
  workspace except those that listed checkout return origins when the setting was
  introduced. It also changes where the [anonymous
  home](shop.md#links-from-the-anonymous-home) of those workspaces links. Set a
  workspace that must not show a built-in shop to `external` first.
- **Custom domains are on**, preferably in [DNS
  mode](custom-domains.md#dns-mode-on-a-self-hosted-edge). In [manual
  mode](custom-domains.md#manual-mode) the operator approves the domain in step 1.
- **The operator can change one route at the edge**: which upstream receives
  `shop.example.com`, over HTTPS and over public HTTP. They must be able to apply
  the change by a reload that does not drop open connections, to put the previous
  route back the same way, and to send a request directly to the application
  behind the edge.

### The workspace

- **A main address that is not the shop address.** Run
  `tenant surfaces show`. If `main` already names another domain, nothing is
  needed. If it shows `-` and the workspace has no verified custom domain, the
  first one that becomes verified [is made
  `main`](custom-domains.md#surfaces-card). Connect another domain
  first. If you do not want one, the main address is the workspace's platform
  subdomain, for example `https://acme.platform.example`: use it wherever this
  runbook says `https://main.example.com`, sign in to the CLI there before step 1,
  because sessions belong to one address, and follow point 5 of step 1.
- **No domain is assigned to the Storefront.** `tenant surfaces show` prints `-`
  for the role `storefront`. If an older assignment names the shop address, run
  `tenant surfaces clear storefront` before step 2: with it, the main address
  would send the shop to the external storefront and step 3 could not compare.
  You can assign the address again only after step 2.
- **Terms and privacy addresses** are set. Check them in Studio under **Settings →
  Legal**: the commands below do not print them. Without them the checkout handoff
  at `/offer/<slug>` answers `503`.
- **Payment test mode** is configured in **Integrations → Payments → Test mode**
  ([Payments](payments.md#test-mode-for-staff)). The check is
  `stripe test-mode status`. Pick a paid product for the test purchases: a coupon
  or a zero price is refused in test mode.
- **Payment and carrier connections are saved before step 1** when the shop address
  will be the workspace's first verified custom domain. A webhook address registered
  with a provider uses the [canonical
  address](custom-domains.md#canonical-address), the earliest verified custom
  domain, whatever the surfaces say. Between steps 1 and 5 that would be the
  external storefront, and the provider's events would not reach Together.
- **A list of recorded addresses** of the external storefront: its sitemap, plus
  addresses from campaigns, printed codes, search results and access logs, and the
  pages it sends buyers back to after a purchase. A sitemap alone misses old links.

Save the state you will return to if you roll back:

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme tenant surfaces show
pnpm --silent run cli --api-url https://main.example.com --tenant acme tenant settings
pnpm --silent run cli --api-url https://main.example.com --tenant acme redirect list
```

From `tenant settings` you need the lines `checkout return origins:` and
`storefront:`.

### How long changes take

Each server process keeps the surface addresses for up to 60 seconds, and the
[surface map](custom-domains.md#surface-map-of-a-host) can stay in a shared cache
for 30 seconds more. Wait 90 seconds after steps 1, 2 and 4, and after undoing
them, before you run the check.

The approval of a domain, by hand too, also takes up to 60 seconds to reach every
server process. This covers the shop address in step 1 and a main address that you
have just connected: until then a sign-in there can fail with `Authentication failed`.

## Step 1: Prepare

**Who:** the owner. The operator, if the edge answers the challenge path itself or
custom domains are in manual mode.

**Before:** the prerequisites hold and the external storefront serves the shop
address.

**Action:**

1. Operator, in DNS mode only, because manual mode does not use this path: make sure
   `http://shop.example.com/.well-known/together-domain-check` reaches Together on
   public HTTP, with the original Host, path and query
   ([routing](kubernetes.md#routing)). If the route of the shop address answers
   that path itself, send this one path to Together. Leave the rest of the route
   alone. To check it, send any 32 hexadecimal digits as the `nonce`:

   ```sh
   curl -s -w '\n%{http_code}\n' 'http://shop.example.com/.well-known/together-domain-check?nonce=00000000000000000000000000000000'
   ```

   Together answers with 64 hexadecimal digits and `200`. Any other answer means that
   the path does not reach it.
2. Owner: in **Settings → Addresses**, enter `shop.example.com` under **Add a
   domain** and press **Add domain**. There is no CLI command for this.
3. In DNS mode, publish the `TXT` record that Studio shows. The address record stays
   as it is when it already points at the same edge. In manual mode there is no `TXT`
   record and DNS stays as it is.
4. In DNS mode, press **Check now**. A scheduled check runs every 15 minutes and can
   verify the domain without you. In manual mode **Check now** does not verify the
   domain: the operator approves it with the [statement for manual
   mode](custom-domains.md#manual-mode).
5. Only if this was the workspace's first verified custom domain: it has just
   become `main`, and links to Studio, the Member area and the checkout now lead to
   an address that the external storefront serves. Clear it at once on the platform
   subdomain, which keeps working:

   ```sh
   pnpm --silent run cli --api-url https://acme.platform.example --tenant acme tenant surfaces clear main
   ```

**Check:**

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme domain show
pnpm --silent run cli --api-url https://main.example.com --tenant acme tenant surfaces show
```

`shop.example.com` is `active`, and no line of `tenant surfaces show` names it.
In Studio the domain has the **Active** [chip](custom-domains.md#status-chips).
The shop address still shows the external storefront.

**Rollback of this step:** press **Remove** on the domain in **Settings →
Addresses**. The operator removes the challenge route if they added one.

**Not yet:** do not assign the shop address to any surface, and do not change its
DNS or its route.

## Step 2: Shadow

**Who:** the owner.

**Before:** step 1 is checked, you saved `checkout return origins:`, and no domain
is assigned to the Storefront.

**Action:** switch the mode and keep the shop address as a listed return origin in
the same command:

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme tenant settings-set --storefront-mode builtin --checkout-return-origins https://shop.example.com
```

`--checkout-return-origins` replaces the whole list. Give every origin that was
listed before and the shop address, separated by commas, five at most.

The second option matters: `builtin` [clears the external
address](settings.md#storefront), and with it the permission to return buyers
there. With the mode alone, the external storefront's checkout requests that name
a return address would be refused until step 4.

In Studio: first add the address in **Settings → Sales and invoicing → Return to
your shop**, then choose **Built-in storefront** in **Settings → Addresses →
Storefront** and press **Save storefront**.

**Check:**

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme tenant settings
pnpm --silent run cli --api-url https://main.example.com --tenant acme --json public payment-config
```

`tenant settings` prints `storefront: built-in`. `checkoutReturnOrigins` in the
second answer contains `https://shop.example.com`. `https://main.example.com/shop`
shows the catalogue, and a product in it opens at
`https://main.example.com/p/<slug>`. If that page answers `404`, your release has no
product pages yet: do not go on to step 5. The shop address still shows the external
storefront, and a purchase started there through a checkout request or a
`/checkout/…` link still returns to it.

Until step 4 the workspace's own pages link to the shop on the main address.

**Which return addresses on the shop address are accepted:**

| When | Checkout requests and `/checkout/…?return=` | `/offer/<slug>?return=` |
|---|---|---|
| Before step 2, `external` with the shop address saved | accepted | accepted |
| After step 2, until step 4 | accepted, only because the address is listed | **ignored**, unless the sales link's own cancel return address is on the shop address |
| From step 4 on, also after step 7 | accepted, listed or not | accepted |

`/offer/<slug>` [does not read the listed origins](settings.md#storefront). Where it
ignores the parameter the purchase still works, but a buyer who cancels gets the
sales link's own cancel return address or the checkout's cancelled page. If the
external storefront uses that parameter, keep steps 2–4 close together, or set the
cancel return address of those sales links to the shop address first. Undoing a step
brings back the row before it.

**Rollback of this step:** undo step 4 first if it was done; until then the command
is [refused](#the-order-together-enforces) and Studio asks you to set the Storefront
to inherit under **Surfaces**. The refusal ends as soon as the assignment is cleared.
Then restore the mode, the address and the list you saved (an empty string clears
the list):

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme tenant settings-set --storefront-mode external --storefront-external-origin https://shop.example.com --checkout-return-origins ''
```

**Not yet:** do not assign the shop address to the Storefront.

## Step 3: Compare

**Who:** the owner, with a checkout of this repository.

**Before:** step 2 is checked and step 4 is **not** done. After step 4 the main
address sends `/shop` to the shop address, and the script reports a redirect that
leaves the origin as no answer.

**Action:**

1. Write the recorded addresses to `paths.txt`, one path or full shop address per
   line. Leave out:

   - pages of the Member area, Studio and the account, such as `/my` or `/login`.
     The web app answers them, and unknown paths, with the same document, so the
     script counts them as no answer (`made-up address page`);
   - static files of the external storefront, such as its scripts and images. A
     stored redirect [never answers](custom-domains.md#redirects-for-links-minted-elsewhere)
     a static file path;
   - addresses with side effects. The script sends `GET` requests to both origins.

2. Compare. The first form takes the paths from the external storefront's sitemap,
   the second from your file:

   ```sh
   pnpm --silent run storefront:compare -- --first https://shop.example.com --second https://main.example.com --sitemap /sitemap.xml
   pnpm --silent run storefront:compare -- --first https://shop.example.com --second https://main.example.com --paths paths.txt
   ```

3. For every `NO ANSWER` row add a redirect to the built-in page of the same
   product, temporary for now. The destination is `/p/<slug>` for a product and
   `/offer/<slug>` for a sales link:

   ```sh
   pnpm --silent run cli --api-url https://main.example.com --tenant acme redirect create --from /products/bundle --path /p/bundle --temporary
   ```

   In Studio: **Settings → Addresses → Redirects → Manage → Add a redirect**, with
   **Permanent redirect (301)** off. For many addresses use the `redirect` kind of
   the [import API](import-api.md#redirect) with `"permanent": false`.

   A redirect does not help a sales link that opens the workspace's own checkout
   page: one with a shipped product, a choice of variants, or extra consents or
   details to collect. While the main address also serves the checkout, its row stays
   `NO ANSWER` with `made-up address page` until step 5. Open it on the main address
   and check it by eye.

4. Repeat 2 and 3 until only those sales links and addresses you accept to lose are
   left, then save the result. Step 6 needs this file:

   ```sh
   pnpm --silent run storefront:compare -- --first https://shop.example.com --second https://main.example.com --paths paths.txt --json > before.json
   ```

5. Make a [test purchase](#test-purchase) of a product through `/offer/<slug>` or
   `/checkout/<product>` on the main address.

**What to know about redirects:**

- A row answers on every host of the workspace at once, and before other pages.
  Do not add one for a path that the main address uses itself.
- No row can be stored for `/` or under the [roots the platform
  serves](custom-domains.md#managing-redirects), `shop`, `p` and `cart` among them.
  The CLI answers `The platform serves "/cart" itself`. An old address there that
  is not a built-in page answers `404` after the switch. An old `/p/<slug>` answers
  only when a published product has that slug, and it may be another product.
  **List every such address and have the owner accept the list before step 5.**
- On an edge that forwards only a fixed list of prefixes, a row answers ordinary
  browser requests [only under a forwarded
  prefix](custom-domains.md#redirects-for-links-minted-elsewhere). Behind an edge
  like the repository's `Caddyfile` it answers on every path except static files.
- Keep the rows temporary (`302`) until step 8. Browsers cache a permanent
  redirect, so it would outlive a rollback.

**Check:** the last run ends with exit status `0`, or with `1` and only the rows
the owner accepted and the sales links you checked by eye.

| Exit status | Meaning | What to do |
|---|---|---|
| `0` | every path that answers on the shop address answers on the main address | read the counts below |
| `1` | at least one path has no answer on the main address | add a redirect, check a sales link by eye (point 3), or put the path on the owner's list |
| `2` | the comparison is incomplete: wrong arguments, an unusable list, a failed request for the made-up address, no path that answers on the first origin, or a path whose request failed there | fix the cause and run it again; a `2` proves nothing |

When one path calls for `1` and another for `2`, the status is `1`, so look for
`first failed` rows as well.

**`PASS` is not enough.** A different product or price does not change the exit
status, and the summary still says `PASS`. Read these two numbers in its last line
every time:

```text
product or price: 2 differ, 3 could not be compared
```

- For each `differs`, open both addresses and decide whether it is the same
  product. A catalogue instead of a product page also shows up here.
- For each `could not compare`, check by eye. To see whether your release's
  product pages state a product and a price where the script reads them, run
  `curl -s https://main.example.com/p/bundle | grep -c 'application/ld+json'`. With
  `0`, expect `could not compare` for every price, and for the product as well when
  the page has no `og:title`.
- The row `/` says nothing about the shop's first page: on the main address `/` is the
  workspace's home, and the catalogue is at `/shop`. Check `/` on the shop address
  after step 5.
- `NO ANSWER` with `429` or `5xx` in the `SECOND` column can be a passing failure.
  The script does not try again, so run it once more before you treat the path as
  missing.
- `not on first` rows did not answer on the external storefront either. They do not
  fail the run.

"No answer" also covers a request over 20 seconds, more than 5 redirects and a
redirect to another origin. A run reads at most 5000 paths and 50 sitemap files.
The full rules are in [Compare two storefront
origins](shop.md#compare-two-storefront-origins) and in `--help`.

**Rollback of this step:** delete the rows you added, with the ids from
`redirect list`:

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme redirect delete <id>
```

**Not yet:** do not make the rows permanent, and do not assign the shop address
while a row is unexplained.

## Step 4: Assign

**Who:** the owner.

**Before:** step 2 is done, because in `external` mode the assignment is
[refused](#the-order-together-enforces). `before.json` is saved, the owner accepted
the list of lost addresses, and the operator is ready for step 5. From here until
step 5 the main address redirects `/shop`, `/p/…` and `/cart` to the shop address,
where the external storefront still answers and may not know `/p/<slug>`. Keep this
window short.

**Action:**

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme tenant surfaces set storefront shop.example.com
```

In Studio: **Settings → Addresses → Surfaces**, choose the shop address for
**Storefront**, read **What will happen** and press **Save surfaces**.

**Check:**

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme tenant surfaces show
```

The storefront's origin is `https://shop.example.com`; the origins of `studio`,
`member` and `checkout` did not change. The shop address still shows the external
storefront, and a purchase started there still returns to it.

Operator: ask the application directly, behind the edge, for the shop address. The
[`Caddyfile`](../Caddyfile) calls this upstream `app:48730`:

```sh
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Host: shop.example.com' http://app:48730/
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Host: shop.example.com' http://app:48730/products/bundle
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Host: shop.example.com' http://app:48730/p/bundle
```

The first answers `200`, the second `302` to the row's destination, the third `200`.
The command prints the destination as a full address on the upstream:

```text
200
302 http://app:48730/p/bundle
200
```

Do not go on to step 5 without all three. The `Host` header is what selects the
workspace: a request that names it only with `x-tenant` gets `404` from every shop
page and proves nothing.

**Rollback of this step:**

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme tenant surfaces clear storefront
```

`https://main.example.com/shop` shows the catalogue again. The mode is still
`builtin`, so the shop address is again accepted as a return address only because it
is listed, and `/offer/<slug>?return=` ignores it until step 2 is undone as well.

**Not yet:** do not take the shop address off the listed return origins: undoing this
step needs it there. Do not stop the external storefront.

## Step 5: Switch

**Who:** the operator.

**Before:** every check of step 4 passed, the current edge configuration is saved,
and the owner is available for step 6.

**Action:** change the edge so that `shop.example.com` reaches Together instead of
the external storefront, and apply it with a reload. In the terms of the
[`Caddyfile`](../Caddyfile):

- **HTTPS:** the shop address must fall through to the catch-all `https://` site,
  which issues certificates on demand and proxies to `app:48730`. That means
  removing the more specific route that names the shop address.
- **Public HTTP:** the shop address must fall through to the `http://` site, which
  proxies the challenge path to Together and redirects the rest to HTTPS.
- The original Host must reach Together. It decides which workspace and which
  surface answers.

DNS does not change. The edge keeps the certificate it holds for the name or
issues one on demand, because the domain is verified. Whether open requests finish
on the old upstream depends on the edge: check that on a test address first.

**Check:**

```sh
pnpm --silent run cli --api-url https://shop.example.com --tenant acme public surfaces
curl -s -o /dev/null -w '%{http_code}\n' https://shop.example.com/brand.css
```

The first line is `surfaces: storefront`, and `/brand.css` answers `200`. The shop
address shows the built-in catalogue at `/` with a valid certificate.

**Rollback of this step:** [step 7](#step-7-roll-back-if-needed).

**Not yet:** do not stop or change the external storefront, and do not remove its
route from your saved configuration.

## Step 6: Verify

**Who:** the owner, right after step 5. The operator stays ready for step 7.

**Before:** the check of step 5 passed.

**Action and check:**

1. Compare the shop address with the result saved in step 3. The script takes the
   paths and the first storefront's answers from the file and asks only the shop
   address:

   ```sh
   pnpm --silent run storefront:compare -- --saved before.json --second https://shop.example.com
   ```

   `--saved` replaces `--first`, `--paths` and `--sitemap`; giving one of them too
   is refused with exit status `2`. Expected: the exit status of step 3 or `0`, with
   no new `NO ANSWER` row. A path that failed on the first origin in step 3 is still
   `first failed` here, so save a file without such rows.
2. Read the same two numbers as in step 3. `PASS` does not say that products and
   prices match. The rows that differ or could not be compared must be the ones you
   already checked by eye; open any other.
3. Run it again before you act on `NO ANSWER` with `429` or `5xx`.
4. Open a sample of the recorded addresses in a browser, with a campaign parameter,
   for example `https://shop.example.com/products/bundle?utm_source=mail`. Each
   leads to the same product and the parameter is still in the address.
5. On the shop address open a product from the catalogue and press **Buy now**, then
   open a sales-link page and press **Buy**. Each time confirm that the checkout
   opens on the Checkout address with the right product, quantity and price. Then make
   the [test purchase](#test-purchase).
6. `redirect list --search /products` shows hits on the rows that visitors use.

**Rollback of this step:** the step only reads, apart from the test order. If a
check fails and the cause is not a single missing redirect that you can add at
once, go to step 7.

**Not yet:** do not make the redirects permanent, and do not stop the external
storefront.

## Step 7: Roll back if needed

**Who:** the operator.

**Before:** the external storefront is still running.

**Action:** restore the previous edge route for the shop address, over HTTPS and
public HTTP, and reload the edge. Nothing in Together has to change for the shop to
work again: the external storefront is served at once, and the checkout still
accepts the shop address as a return origin. A buyer who opened the checkout with
**Buy now** before the rollback is sent back to `/p/<slug>` on the shop address, which
the external storefront may not know; the purchase itself is not affected.

**Check:** the shop address shows the external storefront, and the comparison
finds nothing changed against the saved result:

```sh
pnpm --silent run storefront:compare -- --saved before.json --second https://shop.example.com
```

Expected: exit status `0`, `0 differ`, and `could not be compared` only for pages on
which the external storefront states no product or price itself.

**After the rollback:** the main address still redirects `/shop`, `/p/…` and
`/cart` to the shop address. For another attempt soon, leave the workspace as it is
and repeat step 5. To give the attempt up, undo [step 4](#step-4-assign), then
[step 2](#step-2-shadow), then [step 3](#step-3-compare) and
[step 1](#step-1-prepare). Together [refuses](#the-order-together-enforces) to undo
step 2 before step 4.

**Rollback of this step:** repeat step 5 and step 6.

**Not yet:** do not change the mode or the assignment before the route is restored
and checked.

## Step 8: Retire

**Who:** the operator, after the owner's go-ahead.

**Before:** 14 days have passed since step 5 without a rollback. During them check,
daily at first:

- orders keep arriving: `orders list --mode live`;
- `redirect list` shows hits on the rows, and no old address turns up as `404` in
  the edge's or a search engine's reports. Add a temporary row where one is missing;
- the comparison of step 6 still gives the same result, at least once a week;
- the external storefront still runs and its route is still at hand.

**Action:**

1. Shut down the external storefront and remove its deployment and its saved route.
   This happens outside this repository. The [owner decision of
   2026-12-22](decisions/2026-12-22-surface-domains-and-storefront.md#owner-decisions-of-2026-12-22-separately-deployed-storefronts)
   makes it part of the migration, not an option.
2. Optional: make a redirect permanent once its destination will not change.
   Repeat its destination in the command:

   ```sh
   pnpm --silent run cli --api-url https://main.example.com --tenant acme redirect update <id> --path /p/bundle --permanent --unlocked
   ```

3. Optional: take the shop address off the listed return origins with
   `tenant settings-set --checkout-return-origins`. It is accepted without being
   listed only as long as it is the Storefront address.

**Check:** the comparison of step 6 gives the same result with the external
storefront off, and `--json public payment-config` still contains
`https://shop.example.com`.

**Rollback of this step:** restoring the edge route alone no longer helps. Start the
external storefront again first. If you did point 3, list the shop address again as in
step 2, but with `--checkout-return-origins` alone. Then follow step 7. A permanent
redirect that a browser has cached stays there.

## Test purchase

The purchase runs in the payment sandbox and is assigned to your staff account
([Payments](payments.md#test-mode-for-staff)). Which way to use depends on the
workspace's addresses:

- **Checkout on another host than Studio:** open the product in Studio and press
  **Open a test purchase**. The link works once, for 10 minutes.
- **Checkout and Studio on one host:** open the product's checkout there as an
  owner or admin and turn on **Stripe test mode**.

Pay with a Stripe test card. Then check the order, which Studio marks **TEST**:

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme orders list --mode test
```

The purchase does not go through the external storefront or a built-in cart. It
proves the checkout, the payment and the order; the way from the shop page to the
checkout is checked separately in step 6.
