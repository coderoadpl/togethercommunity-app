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

Read this before you plan a date. The application has no way to do this today:

| Missing | Consequence |
|---|---|
| Moving a filled cart from one address to another | A buyer who has products in a cart starts again with an empty one when the address moves. See [The cart during the move](#the-cart-during-the-move) |
| A price that the comparison script can read on a [sales-link page](shop.md#sales-link-page) | The price is `could not compare`; compare it by eye. A built-in product page states its price in [structured data](shop.md#search-engines-and-link-previews) |
| CLI commands to add, check or remove a custom domain: `domain show` only reads | Step 1 and its rollback are done in Studio |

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

## The cart during the move

The [built-in cart](shop.md#cart) lives in the buyer's browser, in the storage of the
one address where it was filled. The server keeps no copy, and the cart does not move
with the shop address. What `/cart` answers:

| When | Main address | Shop address |
|---|---|---|
| Before step 2 | `404` | the external storefront |
| After step 2, until step 4 | `200`, the built-in cart | the external storefront |
| From step 4 until step 5, and after step 7 | `302` to `/cart` on the shop address, with the query | the external storefront |
| From step 5 on | `302` to `/cart` on the shop address, with the query | `200`, the built-in cart |

- An alias domain and the platform subdomain that serve the storefront next to the main
  address answer like it, and each keeps a cart of its own. A buyer who pays from such
  a cart returns to `/cart` on the main address with a `host` parameter. While the named
  address still serves the storefront, the answer is `302` to `/cart` there; from step 4
  on the parameter is ignored.
- A redirect row for `/cart` that an older release stored answers before all of this, on
  every address that reaches Together. Look for it with `redirect list --search /cart`
  and delete it before step 2.

What a buyer with a filled cart sees:

| Cart | When the address moves | A checkout opened before the move and paid after it |
|---|---|---|
| Of the external storefront | It works until step 5. After it `/cart` on the shop address is the built-in cart, which does not take over the products | The buyer returns to the address the external storefront gave, which Together now answers. It needs a built-in page or a redirect row. On `/cart` an empty built-in cart opens and says nothing about the purchase |
| Built-in, filled on the main address after step 2 | From step 4 on it is not shown, because `/cart` there leads to the shop address. It stays in that browser and shows again if step 4 is undone | **Back to shop** is offered only while the main address is accepted as a return address: it also serves the checkout, or it is listed. It leads to `/cart` on the shop address: the external storefront until step 5, the built-in cart of that address after it. The paid products stay in the cart on the main address |
| Built-in, filled on the shop address after step 5 | After step 7 the external storefront answers `/cart`. The built-in cart stays in that browser and shows again if step 5 is repeated | The buyer returns to `/cart?handoff=…` on the external storefront, which may not know the parameters. The built-in cart keeps the paid products |

The purchase itself is not affected in any of these cases. The full rules are in
[Shop](shop.md#cart), under "When the Storefront moves during the checkout". Carry out
steps 5 and 7 when few buyers are in the shop.

On the shop address both storefronts use the same browser storage. The built-in cart
uses the entries `storefront-cart` and `storefront-cart-handoff`. An external
storefront that uses one of these names can lose what it keeps there after step 5.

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
  the change by a reload instead of a restart, to put the previous route back the
  same way, and to send a request directly to the application behind the edge. They
  know [what a reload does to requests in flight](#requests-during-a-reload) there. The
  production edge in this repository [cannot reload](#production-edge-of-this-repository).
- **The edge logs the requested paths of the shop address** from step 5 until step 8.
  Without them nobody can see which old addresses [the recorded list
  missed](#old-addresses-missing-from-the-recorded-list). The edge configurations of
  this repository do not log them: the [`Caddyfile`](../Caddyfile) writes no access
  log, and both production edge modes [leave the request out of
  it](kubernetes.md#routing). The operator turns such a log on before step 5 and off
  after step 8. The path is enough: a query can carry personal data.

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
- **Products are ready for the cart**, if the shop sells from one. The page of a product
  offers **Add to cart** only when the product has a one-time price and a VAT rate, its
  own or the workspace's default, and is neither personalised nor a membership
  ([Shop](shop.md#cart)). Any other product has only **Buy now**.
- **A list of recorded addresses** of the external storefront: its sitemap, plus
  addresses from campaigns, printed codes, search results and access logs, and the
  pages it sends buyers back to after a purchase. A sitemap alone misses old links.

Save the state you will return to if you roll back:

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme tenant surfaces show
pnpm --silent run cli --api-url https://main.example.com --tenant acme tenant settings
pnpm --silent run cli --api-url https://main.example.com --tenant acme redirect list --limit 100
```

From `tenant settings` you need the lines `checkout return origins:` and
`storefront:`. `redirect list` shows 50 rows without `--limit` and never more than 100.
Its first line is the number of all rows: if you saved fewer, repeat the command with
`--offset 100`, `--offset 200` and so on.

### How long changes take

Each server process keeps the surface addresses for up to 60 seconds, and the
[surface map](custom-domains.md#surface-map-of-a-host) can stay in a shared cache
for 30 seconds more. Wait 90 seconds after steps 1, 2 and 4, and after undoing
them, before you run the check.

The approval of a domain, by hand too, also takes up to 60 seconds to reach every
server process. This covers the shop address in step 1 and a main address that you
have just connected: until then a sign-in there can fail with `Authentication failed`.

### Requests during a reload

What an edge does with requests in flight while it reloads depends on the edge. With
the [`Caddyfile`](../Caddyfile) of this repository, requests that already waited for
the old upstream finished there in the [rehearsal](#requests-during-the-edge-changes),
but some reloads broke a connection in the moment of the reload. That also happened when
the reload changed nothing, so it comes with the reload and not with the new route. The
next requests succeeded.

Measure it on a test address behind the same edge before step 5: send requests without
a long pause while you reload several times, and count the ones that fail. Make sure that
every reload happens. Caddy skips `caddy reload` when the configuration did not change: it
logs `config is unchanged`, the command still succeeds, and you count 0 failures without a
reload. Alternate between the two routes, or add `--force`:

```sh
caddy reload --force --config <file>
```

If the shop cannot accept the number you count, change the route in a quiet hour, or
first use an edge that keeps every connection through a change.

#### Production edge of this repository

The [production edge](../../deploy/k8s/overlays/prod/edge/Caddyfile) cannot reload: it
sets `admin off`, and `caddy reload` needs the admin endpoint. Its configuration is a
ConfigMap that Kustomize generates with a hash of the content in its name, so a route
change alters the pod template. The [Deployment](../../deploy/k8s/base/edge/caddy/deployment.yaml)
has one replica and the strategy `Recreate`: Kubernetes stops the old pod, whose open
requests get up to 10 seconds to finish (`grace_period`), and only then starts the new
one. Until the new pod runs, the edge answers for no address of the installation, not only
for the shop address. The same happens in a rollback. This is read from the manifests and
was [not measured](#not-rehearsed). On that edge, measure the replacement of the pod
instead of a reload.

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
   record and DNS stays as it is. Studio shows a pending `CNAME` to the platform's
   address there, also after **Check now**. Do not change DNS because of it while the
   name already points at the same edge.
4. In DNS mode, press **Check now**. If the installation's
   [scheduler](kubernetes.md#scheduled-endpoints) is enabled, it also checks pending
   domains every 15 minutes and can verify the domain without you. In manual mode
   **Check now** does not verify the domain: the operator approves it with the
   [statement for manual mode](custom-domains.md#manual-mode).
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
`https://main.example.com/p/<slug>`. **Add to cart** there puts the product in the cart
at `https://main.example.com/cart`. If one of these pages answers `404`, do not go on:
the built-in storefront is not on, or your release is older than this runbook. The shop
address still shows the external storefront, and a purchase started there through a checkout request or a
`/checkout/…` link still returns to it.

Until step 4 the workspace's own pages link to the shop on the main address. A cart that
a buyer fills there [is not shown after step 4](#the-cart-during-the-move).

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
   - addresses that the external storefront does not know, if it answers them with a
     page of its own and a `2xx` status. The script recognises such a page only on the
     second origin. Here it counts the address as answered and asks for a redirect,
     and in step 7 it reports the same address as `NO ANSWER`;
   - addresses with side effects. The script sends `GET` requests to both origins.

2. Compare. The first form takes the paths from the external storefront's sitemap,
   the second from your file. The first form skips sitemap entries on another origin,
   `http` entries of the shop address included, and only counts them at the end of the
   summary. If the count is not `0`, write the paths of the shop's own entries to your
   file.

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

5. Make a [test purchase from the built-in cart](#test-purchase) on the main address.

**What to know about redirects:**

- A row answers on every host of the workspace at once, and before most other pages.
  Do not add one for a path that the main address uses itself. At `/legal/<name>` and
  `/u/<name>` the server's own page answers first, so a row there is stored but
  [never used](#old-addresses-missing-from-the-recorded-list). Put such an old address
  on the owner's list instead.
- No row can be stored for `/` or under the [roots the platform
  serves](custom-domains.md#managing-redirects), `shop`, `p` and `cart` among them.
  The CLI answers `The platform serves "/cart" itself`. An old address there that
  is not a built-in page answers `404` after the switch, a path below `/cart`
  included. An old `/p/<slug>` answers only when a published product has that slug, and
  it may be another product. An old `/cart` counts as answered, but it opens the built-in
  cart: a link that filled the external cart through its query no longer does.
  **List every such address and have the owner accept the list before step 5.**
- On an edge that forwards only a fixed list of prefixes, a row answers ordinary
  browser requests [only under a forwarded
  prefix](custom-domains.md#redirects-for-links-minted-elsewhere). Behind an edge
  like the repository's `Caddyfile` it answers on every path except static files and
  the server's own pages named in the first point.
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
  product. A page without structured data is compared by its title, so a catalogue
  instead of a product page usually shows up here too.
- `same` for a price does not cover the billing interval of a recurring price. Check
  that by eye.
- For each `could not compare`, check by eye. A built-in product page states its product
  and price where the script reads them, so there the value that could not be read is on
  the external page. A built-in sales-link page states a title and no price: expect
  `could not compare` for the price of every sales link.
- The row `/` says nothing about the shop's first page: on the main address `/` is the
  workspace's home, and the catalogue is at `/shop`. Check `/` on the shop address
  after step 5.
- `NO ANSWER` with `429`, `5xx`, `timed out` or `connection failed` in the `SECOND`
  column can be a passing failure. The script does not try again, so run it once more
  before you treat the path as missing.
- `not on first` rows did not answer on the external storefront either. They do not
  fail the run.

"No answer" also covers a failed connection, a request over 20 seconds, more than 5
redirects and a redirect to another origin. A run reads at most 5000 paths and 50
sitemap files. The full rules are in [Compare two storefront
origins](shop.md#compare-two-storefront-origins) and in `--help`.

**Rollback of this step:** delete the rows you added, with the ids from
`redirect list --limit 100`, and [further pages](#the-workspace) if there are more:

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
where the external storefront still answers. It may not know `/p/<slug>`, and its
`/cart`, if it has one, does not show [a cart filled on the main
address](#the-cart-during-the-move). Keep this window short.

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

This is the check of the assignment: the storefront's origin is
`https://shop.example.com`; the origins of `studio`, `member` and `checkout` did not
change. The shop address still shows the external storefront, and a purchase started
there still returns to it.

Operator: ask the application directly, behind the edge, for the shop address. The
[`Caddyfile`](../Caddyfile) calls this upstream `app:48730`:

```sh
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Host: shop.example.com' http://app:48730/shop
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Host: shop.example.com' http://app:48730/
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Host: shop.example.com' http://app:48730/products/bundle
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Host: shop.example.com' http://app:48730/p/bundle
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Host: shop.example.com' http://app:48730/cart
```

The command prints the status and, for a redirect, its destination as a full address:

```text
302 https://shop.example.com/
200
302 http://app:48730/p/bundle
200
200
```

The first request shows that the application uses the assignment: `/shop` leads to `/`
only on an address that is assigned to the Storefront, and answers `200` before this step
and after its rollback. The other four show that the application answers on the shop
address: the first page, a redirect row, a product page and the cart. They do not show the
assignment, because a verified domain without one serves every surface and gives the same
four statuses.

Do not go on to step 5 without all five. The `Host` header is what selects the
workspace. A request that names it only with `x-tenant` proves nothing: `/` still answers
`200`, while `/shop`, `/p/bundle` and `/cart` answer `404`.

**Rollback of this step:**

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme tenant surfaces clear storefront
```

`https://main.example.com/shop` shows the catalogue again, and `/cart` there shows what a
buyer's browser kept from before step 4, also products paid for since. The mode is still
`builtin`, so the shop address is again accepted as a return address only because it
is listed, and `/offer/<slug>?return=` ignores it until step 2 is undone as well.

**Not yet:** do not take the shop address off the listed return origins: undoing this
step needs it there. Do not stop the external storefront.

## Step 5: Switch

**Who:** the operator.

**Before:** every check of step 4 passed, the current edge configuration is saved, the
edge [logs the requested paths](#the-installation) of the shop address, [the reload was
measured](#requests-during-a-reload), and the owner is available for step 6. From this
step on buyers of the external storefront [no longer see its
cart](#the-cart-during-the-move).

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
issues one on demand, because the domain is verified. A visitor whose request starts
in the moment of the reload [can get an error once](#requests-during-a-reload).

**Check:**

```sh
pnpm --silent run cli --api-url https://shop.example.com --tenant acme public surfaces
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' https://shop.example.com/brand.css
```

The first line is `surfaces: storefront`; while the external storefront still answers, the
command fails instead. `/brand.css` answers `200` with `text/css`: a `200` with `text/html`
can be a storefront's page for unknown addresses. The shop address shows the built-in
catalogue at `/` with a valid certificate.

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
   `first failed` here, so save a file without such rows. This run does not prove the
   switch: the external storefront would pass it as well. The proof is the check of
   step 5, and here the column `FINAL ADDRESS ON SECOND`, where an address with a
   redirect row ends at the row's destination.
2. Read the same two numbers as in step 3. `PASS` does not say that products and
   prices match. The rows that differ or could not be compared must be the ones you
   already checked by eye; open any other.
3. Run it again before you act on `NO ANSWER` with `429`, `5xx`, `timed out` or
   `connection failed`.
4. Open a sample of the recorded addresses in a browser, with a campaign parameter,
   for example `https://shop.example.com/products/bundle?utm_source=mail`. Each
   leads to the same product and the parameter is still in the address.
5. On the shop address open a product from the catalogue and press **Buy now**, then
   open a sales-link page and press **Buy**. Each time confirm that the checkout
   opens on the Checkout address with the right product, quantity and price.
6. Make the [test purchase from the built-in cart](#test-purchase) on the shop address,
   with two products. **Back to shop** opens `https://shop.example.com/cart`, which says
   that the payment is complete, and the cart is empty.
7. Note the hits that `redirect list --search /products --limit 100` shows. They already
   include the comparisons and the direct requests of steps 3, 4 and 6, on every address
   of the workspace. Only a number that keeps growing without such a run shows that
   visitors use the row.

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
the external storefront may not know. One who opened it from the built-in cart is sent
back to `/cart` there, and [the built-in cart keeps the paid
products](#the-cart-during-the-move). The purchase itself is not affected.

The rollback is a reload too: a visitor whose request starts in that moment [can get an
error once](#requests-during-a-reload), as in step 5.

A visitor who follows a redirect row in the moment of the rollback can arrive at
`/p/<slug>` on the external storefront and get its page for unknown addresses. A
browser that opened the built-in catalogue or a product page shortly before may show
[its own copy](shop.md#built-in-storefront) for up to 30 seconds; the commands below do
not use that copy.

**Check:** the shop address shows the external storefront. The first command no longer
prints `surfaces: storefront`; an external storefront that does not know the address
makes it fail. Only then run the second, which finds nothing changed against the saved
result. Alone it proves nothing, because the built-in storefront can pass it too:

```sh
pnpm --silent run cli --api-url https://shop.example.com --tenant acme public surfaces
pnpm --silent run storefront:compare -- --saved before.json --second https://shop.example.com
```

Expected: exit status `0`, `0 differ`, and `could not be compared` only for pages on
which the script finds no product or price of the external storefront. In this run the
external storefront is the second origin. An address that it answers with its own page
for unknown addresses is therefore `NO ANSWER` with `made-up address page`, and the
exit status is `1`. Such a row is not a failed rollback; any other `NO ANSWER` row or a
row that `differs` needs a look.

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

- orders for the shop's products keep arriving at the usual rate:
  `orders list --mode live`. The list does not say on which address a purchase started,
  and a sales link elsewhere brings orders too, so also repeat point 5 of step 6;
- the hits in `redirect list --limit 100` keep growing on the rows that visitors use;
- no [old address is missing](#old-addresses-missing-from-the-recorded-list) from the
  redirects;
- the comparison of step 6 still gives the same result, at least once a week;
- the external storefront still runs and its route is still at hand.

### Old addresses missing from the recorded list

A missing old address normally does not show up as `404`. On the shop address the application
answers an unknown path with `200` and the web app document, to a search engine too. Only
the paths that [the server keeps for itself](kubernetes.md#routing) answer `404`, among
them `/shop/…`, `/p/…` and `/cart/…`. A report without `404` therefore proves nothing.
Compare the paths that visitors asked for instead:

1. Operator: from the edge's access log take the paths of the `GET` requests for
   `shop.example.com` since step 5. Write each path once, without its query, to
   `seen.txt`; a redirect row does not look at the query. Leave out what
   [step 3](#step-3-compare) leaves out, and `/api/…`. Keep `/` in the file: without a
   path that answers on both addresses the exit status is `2`. If the log was not on,
   [turn it on](#the-installation) now and count the 14 days from there.

   A public log also holds lines that stop the whole run with exit status `2` before any
   path is compared. Clean the file first:

   - delete every line that does not start with exactly one `/`, such as `//xmlrpc.php`
     or a full address. If it is an old address, write its path with one `/` instead;
   - split a list of more than 5000 paths into several files, each with `/` in it, and
     run point 2 on each.

2. Owner: run the comparison of step 3 on that file. The external storefront no longer
   answers on the shop address, so the main address is the first origin:

   ```sh
   pnpm --silent run storefront:compare -- --first https://main.example.com --second https://shop.example.com --paths seen.txt
   ```

3. Read the rows, not the summary. `NO ANSWER` with `made-up address page` is an address
   that the shop does not know: an old address, a typing error or a robot's guess. The
   comparison script itself requests one random address per run, such as
   `/3d98ff1a-35af-4180-b961-ec0d75efd324`, so the log holds those too: ignore them. Add a
   temporary row for each old address, as in point 3 of step 3, and repeat point 2 until
   no old address is left. `404` in the `SECOND` column is an address under a path of the
   server. Under `/courses/…` a row helps, so add one for an old address there as well.
   Under `/shop`, `/p`, `/cart` and `/offer` no row can be stored. For `/legal/<name>` and
   `/u/<name>` a row is stored but never used, because the server's own page answers
   first; it works only for a deeper path, such as `/legal/<name>/<more>`. Where no row
   helps, the owner decides whether to accept the loss. A `not on first` row that ends
   with `200` in the `SECOND` column is in order: the main address sends that path on to
   the shop address. The product and price columns say nothing in this run.

   Two kinds of old address look different:

   - `/search`, if the external storefront had a page there, now belongs to the Member
     area. The shop address sends it to the main address, so the row says `NO ANSWER`
     with `left origin`. No row can be stored for it; the owner decides here too;
   - a lost `/link/…` address shows as `ok`, because Together sends an unknown one to
     `/`. Look for the `/link/…` paths in `seen.txt` yourself and compare them with
     `redirect list --search /link --limit 100`. A row can be stored for each.

If the external storefront also answers on an `https` address of its own and does not
redirect from there to the shop address, give that address as `--first`. `NO ANSWER` then
names only addresses that the external storefront answers. If it answers an unknown address
with `404`, a robot's guess becomes `not on first`. If it answers with a page of its own and
`200`, the script cannot tell the difference on the first origin: the guesses stay among
the `NO ANSWER` rows, and you sort them out by eye as in point 3.

### Shut down the external storefront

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
storefront off. After point 2, `redirect list --search /products/bundle` shows the row with
`301`. After point 3, `tenant settings` no longer lists the shop address under
`checkout return origins:`, and `--json public payment-config` still contains
`https://shop.example.com`. While the address is listed, that answer contains it with or
without the assignment and proves nothing.

**Rollback of this step:** restoring the edge route alone no longer helps. Start the
external storefront again first. If you did point 3, list the shop address again as in
step 2, but with `--checkout-return-origins` alone. Then follow step 7. A permanent
redirect that a browser has cached stays there.

## Test purchase

The purchase runs in the payment sandbox and is assigned to your staff account
([Payments](payments.md#test-mode-for-staff)). Start it from the built-in cart, so that
it also proves the way from the shop to the checkout and back:

1. Only if Checkout is on another host than Studio: open the product in Studio, press
   **Open a test purchase** and leave the page that opens without paying. The link works
   once, for 10 minutes. It turns on test mode for this workspace's checkout in this
   browser, for one hour or until the next test payment starts, so repeat this point
   before every test purchase.
2. In the same browser open the product on the shop, press **Add to cart**, open the cart
   and press **Go to checkout** with a normal click. A link opened from the browser's
   context menu leaves the cart filled after the payment.
3. Only if Checkout and Studio share a host: be signed in there as an owner or admin and
   turn on **Stripe test mode** on the checkout page.
4. Go to the payment. **Before you pay, make sure that Stripe's page is marked as a test
   page.** After point 1 the cart's checkout page itself can show no sign of test mode.
   Pay with a Stripe test card.
5. Wait for the paid page and press **Back to shop**. Do not open the cart in another
   tab before that: every visit to it makes the return keep the products.

A product that the cart does not take is tested from its own checkout page, in the same
two ways. Then check the order, which Studio marks **TEST**:

```sh
pnpm --silent run cli --api-url https://main.example.com --tenant acme orders list --mode test
```

The purchase does not go through the external storefront.

## Rehearsal record

| | |
|---|---|
| Date | 2026-12-25 |
| Commit rehearsed | `6ecc754533ac2d42680ab2ab23ad6d8d0ee4c4c5`, the whole runbook in one pass. An earlier pass on the same day used `1cd3a36e94c03308433722c51e589e9959717cc0` |
| Result | Steps 1–7, steps 5 and 6 again, and giving the attempt up gave the documented answers in both passes. No request on the shop address failed in step 5, step 7 or step 5 again. The second rollback of each pass had two failed requests. All five products recorded before the switch answered with the same name and price after it |
| Open | [Gap 11](#gaps): connections that the edge drops while it reloads |

The corrections named under [Gaps](#gaps) were written after the second pass. They add
explanations and change no step, command or order.
In the first pass the rehearsal's own name proxy replaced the Host header, so the direct
requests of step 4 could not be judged; the proxy was corrected before the second pass.

### Test installation

Everything ran on one machine, on loopback ports, and was removed afterwards:

- the application with `BUILTIN_STOREFRONT=enabled`, simulated payments, custom
  domains in manual mode and its own PostgreSQL 16 database;
- Caddy 2.11.9 with the repository's `Caddyfile`, in which only the ports and
  upstream addresses were replaced and certificates came from Caddy's local
  authority. The stage `external` puts a more specific route for the shop address in
  front of it, which sends everything to the stand-in. The stage `builtin` is the
  `Caddyfile` without that route. A third stage, `challenge`, belongs to DNS mode and
  was not used;
- a stand-in external storefront that builds its pages from the workspace's public
  offer: `/products/<slug>`, `/sets/<slug>`, `/cart`, `/pages/about` and a sitemap;
- the workspace `acme` with a bundle, two variants of a mug, a sold-out poster, a
  course, and one listed sales link with two products.

The runbook's example names were used as they are: `main.example.com`,
`shop.example.com`, `acme.platform.example` and `app:48730`. A local proxy mapped
them to the loopback ports and refused every other name, so no command was changed
and nothing left the machine.

### Result per step

The counts are those of the second pass.

| Step | Result | What was seen |
|---|---|---|
| Prerequisites | passed | except those listed under [Not rehearsed](#not-rehearsed) |
| 1 Prepare | passed, manual mode | domain added in Studio, which kept showing a pending `CNAME` after **Check now** (gap 2); approved with the statement for manual mode; after 90 seconds `active`, no surface names it, shop address unchanged |
| 2 Shadow | passed | `storefront: built-in`, the shop address is a listed return origin, `/shop`, `/p/bundle` and `/cart` answer `200` on the main address |
| 3 Compare | passed with exit status `1` | without redirects 8 of 11 paths had no answer. With six redirects: 11 paths, 8 answer on both, 2 `NO ANSWER` (`/pages/about`, and `/sets/starter-set` until step 5), 1 `not on first`, `0 differ, 2 could not be compared` |
| 4 Assign | passed | only the storefront's origin changed; the five direct requests answered as documented |
| 5 Switch | passed | `surfaces: storefront`, `/brand.css` answers `200 text/css` |
| 6 Verify | passed with exit status `1` | 11 paths, 9 answer on both, 1 `NO ANSWER` (`/pages/about`), 1 `not on first`, `0 differ, 3 could not be compared`. The campaign parameter stayed; **Buy now** and **Buy** opened the right checkout, and both simulated purchases were completed; the built-in cart with two products opened the checkout with the right total, where payment needs a provider |
| 7 Roll back | passed with exit status `0` | `public surfaces` fails; 11 paths, 10 answer on both, 1 `not on first`, `0 differ, 4 could not be compared` |
| 5 and 6 again | passed | same result as the first time |
| Giving up | passed | rolled back, then steps 4, 2, 3 and 1 undone in that order. Undoing step 2 before step 4, and assigning before step 2, were refused with exit status `2` and the documented messages |
| 8, only [the old addresses](#old-addresses-missing-from-the-recorded-list) | passed, first pass only | the raw list from the edge's log was refused with exit status `2` because of a path that starts with `//`. Cleaned, it had 25 paths: 7 `NO ANSWER`, of which 2 were the comparison script's own requests (gap 10). A redirect added for one of the others made it end with `200` |

`storefront:compare` behaved as the runbook says with `--sitemap`, `--paths`, `--json`
and `--saved`. It told apart a page that answers directly, a redirect row, and a missing
page.

### Requests during the edge changes

A probe requested the shop address in four ways at once, each with 25 milliseconds
between requests: a new connection each time, one kept connection, public HTTP followed to
HTTPS, and a request that the stand-in answers only after three seconds. A request
failed when the connection broke, it took over 20 seconds, or its final answer was
not a `2xx`. The built-in storefront does not have the path of the slow request and
answers it with `200`, as [every unknown path](#old-addresses-missing-from-the-recorded-list).
The probe would accept a `404` from it there too. The probe ran from step 1 to the end
of each pass: 64,731 requests with 2 failed in the first pass, and 37,771 with 14 failed
in the second.

| Edge change | Changes | Failed requests, first pass | Failed requests, second pass |
|---|---|---|---|
| Step 5 | 1 in each pass | 0 | 0 |
| Step 7 | 1 in each pass | 0 | 0 |
| Step 5 again | 1 in each pass | 0 | 0 |
| Rollback before giving up | 1 in each pass | 2 | 2 |
| Ten more switches and ten more rollbacks | 20, second pass only | – | 12 |

Of the 16 failed requests, 11 were connections that broke in the moment of the reload.
The other 5 were visitors whom a redirect row had just sent to `/p/bundle` when the edge
went back to the stand-in, which answered `404`. In every switch the slow requests that
were open during the reload finished on the stand-in.

A separate measurement reloaded the edge without a change to its configuration. It was
**re-measured** on the same day, on `9fc18d7e8bcd7e9e2f58638b6eae2b5821dea4e7`: the
commands that `up` prints have no `--force`, so Caddy skips an unchanged reload, and
nothing showed how the reloads of the first measurement had been forced. The numbers below
replace the earlier ones. Each row is one run of the probe; in the forced runs the
edge's log shows every reload, in the plain run it shows `config is unchanged` 12 times.

| Reloads | Reloads that happened | Requests | Broken connections |
|---|---|---|---|
| 12 of the unchanged stage `external`, plain | 0 | 1,043 | 0 |
| 12 of the unchanged stage `external`, with `--force` | 12 | 1,391 | 2 |
| 12 of the unchanged stage `builtin`, with `--force` | 12 | 1,978 | 2 |
| 25 switches and 25 rollbacks in turn, plain | 50 | 3,873 | 10 |

The breaks therefore come with a reload, not with the switch. In the last row they fell on
switches and on rollbacks.

A browser that had opened the built-in catalogue just before a rollback showed its own
copy 1, 10 and 25 seconds after it, and the stand-in after 32 seconds.

### Gaps

Gaps 1–9 were found by an earlier rehearsal of an older text, 10–12 by this one.

| Gap | State |
|---|---|
| 1. The sign-in command lacked `--password` | closed: introduction |
| 2. Step 1 did not say what manual mode shows and how to approve | closed: step 1, points 3 and 4. This rehearsal added that the pending `CNAME` stays |
| 3. The wait after an approval was missing | closed: [How long changes take](#how-long-changes-take) |
| 4. No check that the challenge path reaches Together | closed: step 1, point 1; the check itself was not run, because manual mode does not use the path |
| 5. A sales link is `NO ANSWER` until step 5 | closed: step 3, point 3 |
| 6. The exit status of step 6 can be `0` after `1` in step 3 | closed: step 6, point 1 |
| 7. `tenant settings` does not print the terms and privacy addresses | closed: [The workspace](#the-workspace) |
| 8. Step 4 did not show the full address of the redirect | closed: check of step 4 |
| 9. The row `/` of step 3 says nothing about the shop's first page | closed: step 3 |
| 10. The comparison script's own request for a random address appears in the edge's log and looks like an old address | closed: [Old addresses missing from the recorded list](#old-addresses-missing-from-the-recorded-list), point 3 |
| 11. The prerequisites asked for a reload that drops no connection, which the repository's `Caddyfile` does not guarantee | **open**. The text now [says so and asks for a measurement](#requests-during-a-reload). Whether single failed requests are acceptable, or the edge has to change first, is the operator's decision |
| 12. After a rollback a browser can show its own copy of a built-in page, and a visitor on a redirect row can get a `404` | closed: step 7 |

### Not rehearsed

- DNS mode: the `TXT` record, **Check now** with a result, the signed challenge and the
  check of its path.
- Certificates from a public authority, a change of DNS, HTTP/3, and an edge other
  than Caddy or with more than one instance.
- The [production edge of this repository](#production-edge-of-this-repository), where a
  route change replaces the pod: how long no address answers, and how many requests fail.
- The [test purchase](#test-purchase) with a payment provider, and
  `stripe test-mode status` with a configured test mode. A purchase from the built-in
  cart was not paid, so **Back to shop** after it was not seen.
- Step 1, point 5: the shop address as the first verified domain.
- The rest of step 8: the waiting period, permanent redirects and the shutdown of the
  external storefront.
- A storefront that starts checkouts through the API.
- The Studio variants of steps 2 and 4.
- More than one application process, and the traffic of a real shop.

### Repeat it

The rehearsal needs a local PostgreSQL that may create databases and a Caddy binary.
From `app/`:

```sh
APP_BASE_DOMAIN=platform.example pnpm run build:web
DATABASE_URL=postgres://<user>@127.0.0.1:<port>/postgres pnpm --silent run storefront:rehearsal -- up --dir <directory> --caddy <binary>
```

`up` prints the account, the file with the shell environment and the edge
commands; stopping it with Ctrl+C removes the database and every process. In another
shell, load that file and follow the runbook as written. In step 1 approve the domain
with the first command; run the second while the edge changes:

```sh
pnpm --silent run storefront:rehearsal -- approve shop.example.com --dir <directory>
pnpm --silent run storefront:rehearsal -- probe --dir <directory> --seconds 30
```

The exit status of `probe` is `1` when a request failed. To reload a stage that the edge
already runs, add `--force` to the printed command; without it [nothing
happens](#requests-during-a-reload). The edge of the rehearsal writes no access log. To
rehearse the old addresses of step 8, add a `log` block to the `https://` site in
`edge-builtin.caddyfile` in that directory before step 5.
