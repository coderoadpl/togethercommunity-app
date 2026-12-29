# Shop: shipped physical products and stock

A physical product is either collected in person or shipped by parcel. This
page covers shipping: delivery methods, delivery options (rates), the parcel
locker flow, what an order stores, fulfilment (packing and marking orders as
shipped), InPost ShipX shipments and labels, product safety information,
product variants, product photos, the content security policy for the parcel
locker map, and the CLI. The last section covers stock tracking with checkout
reservations. The [built-in storefront](#built-in-storefront) section covers the
server-rendered shop pages.

## Scope and deliberate non-goals

Together's built-in shop is intentionally for creators, craft makers, and
personal brands selling 1–10 physical products alongside digital products,
courses, and community. It shares one Organization layer for Stripe, KSeF 2.0
with per-workspace invoice series, InPost ShipX, Furgonetka, and a single
buyer account/cart, without per-store SaaS fees. The canonical boundary is in
[the dated shop scope decision](decisions/2026-12-21-shop-scope-boundary.md).

InPost ShipX and Furgonetka [tracking webhooks](#tracking-webhooks-and-history)
feed each order's chronological history. When the carrier confirms dispatch,
Together marks eligible orders `shipped` and queues one `order-shipped` e-mail
if it saw the parcel moving ([exact rules](#automatic-dispatch)).
Collecting the full buyer billing and residential address alongside parcel-locker
delivery remains in scope. The shop deliberately does not become a large catalog,
ERP, multi-warehouse or wholesale system, or a marketplace and multi-channel
order hub. Brands that outgrow 1–10 physical SKUs or need high-volume
multi-channel fulfilment should integrate a dedicated external store or
fulfilment hub.

## Built-in storefront

While the built-in storefront is on, the server renders the shop pages of a
workspace on its Storefront host, as the [surface
table](custom-domains.md#surfaces-a-host-serves) lists. It is on when the
deployment sets `BUILTIN_STOREFRONT=enabled` and the workspace's [storefront
setting](settings.md#storefront) is `builtin`. The deployment setting defaults
to `disabled`, so a release does not make storefront pages public for any
workspace; the custom-domain end-to-end run and the server tests turn it on.
Server environment validation refuses `enabled` on the static edge (when
`VERCEL_URL` is set): there `/` is answered by the static web-app document, so
a dedicated Storefront host could not reach its catalogue. Behind Caddy every
path, `/` included, reaches the server.

Every page shares one shell. The header shows the workspace logo and name and
a link to the catalogue; the footer shows the workspace's terms, privacy and
support links, its social links and its name. The pages are plain HTML that
works without scripts: the layout uses one stylesheet carried inline with the
request nonce and the workspace's `/brand.css`. Only the product page and the
cart carry a script: on the product page it changes the variant without a full
page load, keeps the shown [stock](#live-stock) current and adds products to the
cart, and the cart works only with it. The shell shows the same public
data as the public offer read: the workspace name, logo, favicon, accent
colours and links; it never shows the support e-mail address.

- The catalogue is at `/`, or at `/shop` on a host that also serves the Member
  area; where it is at `/`, `/shop` answers `302` to `/` with the query. See
  [Catalogue](#catalogue).
- `/shop/images/*` answers the stored images the pages show; see
  [Stored images](#stored-images).
- `/p/<slug>` is the page of one product; see [Product page](#product-page).
- `/cart` is the cart; see [Cart](#cart).
- A path below `/cart`, a deeper path under `/p` and any other path under `/shop`
  answer the storefront not-found page with status `404`.
- `/offer/<slug>` on a Storefront host without Checkout is the
  [sales-link page](#sales-link-page). On a host that serves Checkout the path
  keeps the checkout handoff described in [Sales links](sales-links.md).
- `/sitemap.xml` and `/robots.txt` name the storefront addresses; see
  [Search engines and link previews](#search-engines-and-link-previews).
- `/brand.css` holds the accent colours as the custom properties
  `--brand-accent`, `--brand-accent-light-scheme` and
  `--brand-accent-dark-scheme`, with the dark accent applied under
  `prefers-color-scheme: dark`. It is cached for 30 seconds and varies by
  `Host` and `x-tenant`.

The browser may keep its own copy of the catalogue and the product page for 30
seconds: `Cache-Control: private, max-age=30`, `Vary: Host, x-tenant` and an entity
tag. A shared cache must not store these pages, because every answer carries its own
[nonce](security.md#account-and-delivery-boundaries). A copy shared between visitors
waits for the owner's decision on D9.

The tag is built from the workspace, its content version, the request host, the
Checkout origin, the rendered page and the nonce of the copy; the rendered page is part
of it because a stock change alone does not move the content version. The nonce does not
take part in the comparison. A request whose `If-None-Match` names a copy of the
current page gets a `304` with the same caching headers, which the application sends
without a content security policy. The Caddy edge in this repository adds none to a
`304`, so the browser keeps the policy its copy came with; without this edge, no other
proxy may add a policy to a `304`
([reason](security.md#account-and-delivery-boundaries)). The cart, the sales-link
page, the not-found page, the redirects, the answer to a submitted "Buy now" form and
errors carry `Cache-Control: no-store`.

These addresses answer only for a workspace the request host names (a registered
domain or the platform subdomain) or the workspace of a single-tenant
installation. A workspace named only by the `x-tenant` header gets the answers of
a deployment without the built-in storefront.

The page language follows the workspace's default language: English, or
Polish for a workspace whose default language is Polish. The copy lives in
`apps/server/src/storefront-copy.en.ts` and `storefront-copy.pl.ts`, and
`storefrontCopy(language)` in `apps/server/src/storefront-pages.ts` picks it;
later storefront pages add their strings to the same two dictionaries, and the
Polish dictionary must carry every English key.

The pages carry their own content security policy without any third-party
source, set no cookie and load nothing from outside their own origin; see
[Security](security.md#account-and-delivery-boundaries). Workspace-controlled text and
addresses are escaped and filtered as described there.

### Links from the anonymous home

The offer section of the anonymous workspace home links to the shop according
to the [storefront setting](settings.md#storefront):

| Storefront | Product card | Sales-link card | "Shop" link |
|---|---|---|---|
| `builtin` | the product page, `/p/<slug>` on the Storefront origin | `/offer/<slug>` | the catalogue, `/shop` on the Storefront origin |
| `external` with an address | the external address | the external address | the external address |
| `external` without an address, or `BUILTIN_STOREFRONT=disabled` | the checkout | `/offer/<slug>` | not shown |

A sold-out product keeps its "Sold out" label; where its card links to the shop,
the link stays next to the label. The web app learns the mode and the address
from the [surface map](custom-domains.md#surface-map-of-a-host).

### Catalogue

The catalogue lists every product of the public offer (`GET /api/public/offer`)
in the same order, read through the same use-case. A test compares the fields
the page reads with the response shape of that route, so the page cannot start
reading a field the route does not answer. Sales links in the offer are not
listed. Each product shows:

- **Cover image.** A cover uploaded to the workspace's file storage is shown
  through [`/shop/images/products/<product id>`](#stored-images). Any other cover
  is shown only when its address is a path on the request host; otherwise the
  product gets a neutral tile. The storefront policy also applies to redirects,
  so a cover whose address redirects to another origin is not loaded.
- **Title.** A link to the [product page](#product-page).
- **Price.** The one-time price in the product's currency, or the first active
  price when there is none, with a day, week, month or year suffix for a
  recurring one. When the product's own prices or the prices of its variants of
  the same kind, interval and currency differ, the page shows the lowest one
  with "from". Only variants listed in the public offer count, because the offer
  carries no price for an unlisted one. A price of zero reads "Free", unless it
  is the lowest of differing prices: then the page shows "from" with the zero
  amount, for example "from €0".
- **Stock state.** Available, low or sold out. A product is sold out when it and
  all its variants are; it is low when the product itself is at or below its
  low-stock threshold.

A workspace with no public product gets an empty page, status `200`, with a link
to its Member area. There is no search, filter, category tree or comparison.

A change to a product, price or stock shows on a page load at most 30 seconds
later.

### Product page

`/p/<slug>` shows one product as the public offer read for that slug
(`GET /api/public/offer?productRef=<slug>`) answers it, through the same use-case. A
test compares the product and delivery fields the page reads with the response
shape of that route. That route matches `productRef` against a product id or a
slug; the page address is always the slug:

- A reference that matches no product the workspace offers, including a product
  of another workspace: the route answers `200` with no products, and
  `/p/<reference>` is the storefront's not-found page with `404`.
- A reference that matches a product only by its id: the route answers with that
  product, and `/p/<reference>` is still the not-found page with `404`.

A published product with the visibility `unlisted` stays out of the catalogue,
but its `/p/<slug>` address answers exactly as that route does for the slug.

The page shows:

- **Gallery.** The cover followed by the other product images, under the same
  address rules as the catalogue cover.
- **Price.** The product's own price, any further active prices, and the VAT rate
  with its exemption basis when the offer carries one.
- **Variants.** One link per variant, to that variant's own `/p/<slug>`. A
  sold-out variant says so in its link; its page can be opened, but not bought
  from.
- **Quantity and "Buy now".** The quantity goes up to the offer's `maxQuantity`,
  which already accounts for the available stock. The server leaves the control
  out of a page it renders while only one piece can be bought, which includes
  recurring and personalized products and products without a VAT rate (see
  [Cart](#cart)). How an open page follows a later change is described under
  [Live stock](#live-stock).
- **Sold out.** A sold-out product shows the "Sold out" label and no form, input
  or button.
- **Description, delivery and product safety.** The description and the safety
  warnings pass the server's HTML sanitizer, and images inside them are left
  out. Delivery lists online access, pickup or the shipping rates of the offer.

Choosing a variant follows a plain link. With scripts on, a small first-party
script loads the same address and replaces the product section, keeps the chosen
quantity and updates the browser history; when that fails it opens the address
normally. The server decides price, stock and quantity in both cases.

"Buy now" submits a form to the page itself. The server reads the offer again and
answers `302` to the hosted checkout on the Checkout origin, with this product
page as the `return` address:

| Quantity | Address |
|---|---|
| 1 | `/checkout/<product id>?return=<product page>` |
| 2 or more | `/checkout/cart/pay?lines=<product id>.<quantity>&return=<product page>` |

The single-product checkout always sells one piece, so a larger quantity uses the
hosted cart address. When the requested quantity is above the highest available
one, the page comes back with the highest available quantity and a notice instead
of opening the checkout. A quantity that is not a whole number of at least 1
brings the page back with quantity 1 and a notice that says so. A sold-out product
never leads to the checkout. The redirect and the page answering the form are not
cached.

#### Live stock

The copy a browser keeps can be up to 30 seconds old, so the product page script reads
`GET /api/public/offer?productRef=<product id>` again when the page opens, when the
browser brings it back from its history, after a variant link has loaded the product
section again, after a step in the browser history that keeps the page open, and before
"Buy now" leaves the page. A plain click on any variant link loads the section, also on
the link of the variant already shown. A step in the history loads it only when the path
or the query differs from the one shown; the read follows that load. Caches ask the
server on every such read, and the entity tag of the answer covers stock, so the answer
normally states the stock at the moment of the read. There is one exception: when the
stock changes while the server puts an answer together, the answer can carry the stock
of one moment and the entity tag of another. A cache that holds that answer then gets it
confirmed with `304` for as long as the tag matches, so the page can show an outdated
limit until the stock or the workspace's content changes again. The checks at "Buy now"
on the server and at the checkout do not use this answer.

- The script corrects the prices, the stock label, the highest quantity, the
  sold-out mark of each listed variant and whether "Add to cart" is offered. Apart from
  the copy of the product section described below it changes nothing else; a new variant
  or a new description shows after a reload.
- Whether a cart takes the product is decided from the offer that was read, by the same
  function the server uses for the page and the cart. When a read finds that it does not,
  for example because the VAT rate is gone, "Add to cart" is hidden and switched off and
  the highest quantity is one. When a later read finds that a cart takes it again, the
  button and the limit come back. A page the server rendered without the button gets it
  from a copy of the page, as described below.
- A product that sold out, or that the workspace no longer offers, loses its form
  and shows "Sold out". "Buy now" then does not leave the page.
- When a read changes the highest quantity and the quantity field shows more than
  that, the script lowers the field to it and shows the notice described above. A "Buy
  now" that was waiting for this read stays on the page. "Add to cart" follows the same
  corrected limit.
- "Buy now" continues only when the field shows the same quantity at the end of the read
  as at the click. The script compares these two moments only, so a quantity the buyer
  changed and set back in between does not stop it. When the two differ, the page stays
  open, and no new notice appears unless the script lowered the field.
- "Buy now" also does not continue when, after the click, a variant link starts to load the
  product section, whichever answer arrives first. This holds for every variant link,
  including the link of the variant already shown. A step in the browser history that
  keeps the page open, or a return to the page from the history, drops the waiting
  purchase as well. The buyer clicks "Buy now" again; the next click the script takes
  applies to the variant shown then.
- A click on "Buy now" while the read of an earlier click is still running is not
  taken, also when the buyer changed the quantity between the two clicks. The buyer goes
  on with the next click after that read has ended; it reads the offer again and
  follows the same rules for the quantity then in the field. The one exception is a newer
  read that started after the earlier click, because a variant link has loaded the section
  again, also that of the variant already shown, or because of a return from the browser
  history or a step in it: the next click then starts a read of its own, and the earlier
  one leads nowhere.
- A price change alone corrects the price and does not stop "Buy now"; the
  checkout shows the current price before payment.
- When a read finds that the product can be bought and the page lacks a control for it,
  the script loads another copy of the page, from the address the browser shows at that
  moment without its `buy` parameter, to show its product section. The controls are the form, the quantity field when
  more than one piece can be bought, and "Add to cart" when a cart takes the product. The
  script uses the copy only when it shows the product that was read and when, since the
  copy was requested, no newer read has started and neither a variant link, also that of
  the variant already shown, nor a step in the browser history has started to load the
  section. A page without a form takes any such copy that has one, also one without the
  other controls; a page with a form takes only a copy that has every control the read
  calls for.
- The copy comes from the server, not from the browser's cache. It can still differ from
  the offer that was read when the stock changes between the two. When the script does
  not use the copy, or cannot load it, the product section is not replaced, but the
  corrections from the offer that was read stay in place. A page without a form then
  shows the current price and stock label and still no "Buy now". The script tries again
  at the next read that finds a control missing. When it uses the copy, it corrects the
  copy with the same offer, as described above; everything else in the section, for
  example the description, is what the copy says. While a form has no quantity field,
  "Buy now" buys one piece and "Add to cart" adds one per click.
- When the read fails or takes longer than four seconds, the page stays as it is
  and does not stop "Buy now"; the rules about a changed quantity and about a variant link,
  a step in the browser history or a return from it still apply. The server reads the
  offer again in every case, and the checkout has the last word on stock.

Without scripts the server's own check at "Buy now" applies.

The rules are pure functions in `core/domain/storefront-live-offer.ts`. The page
carries them as the generated file
`apps/server/src/storefront-live-stock-script.ts`; after a change to the rules, to
`storefront-live-stock-client.ts`, to `storefront-offer-read.ts`, to
`core/domain/storefront-cart-lines.ts` or to the shared markup run `pnpm run storefront-live-stock-script:generate`. A test fails when the
file is out of date. The cart below has a script of its own that shares
`storefront-live-offer.ts`, `storefront-cart-lines.ts` and `storefront-offer-read.ts`.
After a change to one of these files run `pnpm run storefront-cart-script:generate` as well; each command regenerates
one script only.

### Cart

`/cart` collects several products for one checkout. The cart lives in the
browser's local storage, separately for every storefront origin. The server sets
no cookie and stores nothing for it.

"Add to cart" stands beside "Buy now" on the page of every product the hosted cart
takes: one that is not sold out, has a VAT rate and a one-time price the cart can choose,
is neither personalized nor a membership, and has an id the cart address can carry (a
UUID). The cart can choose the only one-time price, or the only one in the product's base
currency. The VAT rate is the product's own or, when it
has none, the default from the workspace's invoicing settings; an exemption counts as
a rate. The button appears once its script runs, and a link to the cart follows it. An
open page follows a later change of these terms as described under
[Live stock](#live-stock); the link to the cart stays.

- **What is stored.** A version number and, for each line, the product id and the
  quantity. Variants are products of their own, so adding the same variant again
  raises the quantity of its line. A stored value that is damaged or has another
  version reads as an empty cart; an unusable line is dropped.
- **Limits.** 20 lines, 200 items in total, 99 of a product and never more than the
  product's `maxQuantity`. The first three are the constants of the hosted cart
  (`core/domain/cart-lines.ts`). A change beyond a limit is refused with a message
  and leaves the cart as it was.
- **What the page shows.** The script asks the shop for
  `/cart?lines=<product id>.<quantity>~…`, the notation of the hosted cart, and
  shows the section the server renders from the public offer: titles, prices,
  the total and the availability of each product. The answer is not cached. A quantity
  the buyer is still typing when an answer arrives stays in its field: the page keeps the
  section it shows, without a checkout link, until the buyer confirms the quantity or
  leaves the field, and then asks the shop again.
- **What blocks the checkout.** A product that left the offer, sold out or can no
  longer be bought through a cart, for example because it has no VAT rate, is marked
  and has to be removed. A quantity above the current maximum has to be lowered, and
  products priced in different currencies cannot be paid for together. Until then the
  page has no checkout link.
- **Live stock.** The script checks the lines against
  `GET /api/public/offer?productRef=<product id>` when the cart opens, when the browser
  brings it back from its history and before "Go to checkout". One check reads four
  lines at a time and reads for at most four seconds for the whole cart. A newer check, or a
  change of the cart, stops an older check from starting further reads, but the up to
  four reads it has already sent run on until they are answered or its four seconds are
  over. A click on "Go to checkout" during the check at opening can therefore have eight
  reads open at once, and every further check started in that time can add four.
- **What a check compares.** Whether the product is still offered, its prices, highest
  quantity and base currency, and whether its type, its VAT rate and its personalization let a cart take
  it. A change of anything else, for example of the title, starts no correction and shows
  when the section is next loaded. At the first difference the check starts no more
  reads, waits for those already sent and loads the whole section from the server again.
  A price change that leaves the cart payable corrects the cart and lets the checkout
  open; a line that sold out, has too few pieces left or can no longer be bought through
  a cart blocks it as described above. The exception about an answer put together during
  a stock change, described under [Live stock](#live-stock), applies here too. A line
  whose read fails or takes too long does not stop the buyer. When an
  offer changed but the section cannot be loaded, the page says so and does not open
  the checkout. Loading the section fails the same way after ten seconds without a
  complete answer. "Go to checkout" is shown as busy while the check it started runs;
  when the check corrected the cart, the checkout opens through the new link of the
  corrected cart. Opening the checkout in a new tab with the middle button or a
  modifier key skips this check.
- **A quantity changed during the check before "Go to checkout".** When the buyer has
  typed a quantity and not confirmed it by the time the check ends, the checkout does not
  open, and the buyer clicks again after confirming it. A confirmed quantity that the cart accepts does not open it either: the cart
  loads its section again, and the buyer clicks again once the new link is there. A
  confirmed quantity that is refused, for example one above the limit, stops nothing: the
  field returns to the stored quantity, the page shows the message, and the checkout
  still opens with the stored quantity when the check allows it. A further click while
  the check runs starts no second one unless the cart was changed or checked anew since.
- **Where the cart is kept.** Each host that serves the storefront keeps a cart of
  its own, at one address: the origin the server builds from the stored name of that
  host or from the platform address. The product page and the cart carry this origin.
  When the browser is at another one, for example because the host name was written
  with a trailing dot or with another port, the script opens the same page at the
  stored origin before it reads or stores a cart. Before it moves, it notes the page's
  path and query in the session storage of the tab, at the origin it leaves, and it adds
  `#cart-origin` to the address it opens. While that note is there, the tab does not move
  from the same path and query at that origin again, whatever fragment a proxy that sends
  it back uses; an address that already ends in `#cart-origin` does not move either. In
  these cases, and when the browser cannot keep the note, the page stays and offers no
  cart: it says that the cart does not work at this address and names "Buy now". Another
  path or query opened in the same tab has a note of its own. A page the server rendered for a
  product that cannot go in the cart, for example a sold-out one, has no place for cart messages and says nothing
  about it; the message appears once the buyer chooses a variant that can.
- **"Go to checkout"** opens
  `<Checkout origin>/checkout/cart/pay?lines=…&return=<return address>`. The server
  builds both addresses from the origins of the workspace. The checkout link carries an
  id that the server makes each time it renders a cart that can be paid for: when the
  page is opened or reloaded, and again after a change of its lines or a correction by
  the live stock check. The id belongs to that one rendered link, not to a single
  opening of it.
- **The return address** is `<Storefront origin>/cart?handoff=<id>`. A checkout accepts a
  return address on the workspace's listed `checkoutReturnOrigins`, on its Storefront and
  Checkout origins and, in `external` mode, on its saved external address, `https` only
  (see [Storefront](settings.md#storefront)). An alias domain or the platform subdomain
  can serve the storefront without being one of these origins. For a buyer on such a host
  the return address is
  `<Storefront origin>/cart?host=<stored name of that host>&handoff=<id>`, and `/cart`
  there answers `302` to `/cart` on that host with the rest of the query unchanged. A
  host that does not serve this workspace's storefront is ignored. The server decides
  this from the workspace's domains and surface assignments, which it can hold for up
  to 60 seconds after a change.
- **Coming back.** Following "Go to checkout" stores the id of that link beside the
  cart, as a marker, in place of an earlier one. When the browser cannot store it, for
  example because its storage is full, the checkout opens all the same, an earlier marker
  or none stays, and the paid return of this checkout keeps the cart unless the earlier
  marker holds the same id. `status=paid` empties the cart only when
  `handoff` in the address equals the marker; `status=paid` alone never does. Without a
  marker, or with an id other than the marker, the cart stays, and if it holds products
  the page asks a buyer who has already paid to remove them. `status=pending` keeps the
  cart and asks the buyer not to pay again. Any other return, a cancelled payment
  included, keeps it. Every visit to `/cart` on the host that keeps the cart removes the
  marker, so a buyer who opens that cart again during the checkout returns to a cart that
  is kept, unless they follow the link of that checkout once more after that visit.
  Opening the checkout from the browser's context menu, or with a long press on a phone,
  stores no marker, so its paid return keeps the cart too, unless the same link was also
  followed with a click and the marker still holds its id.
- **One link opened twice.** Two openings of the same link, for example two middle
  clicks on one page, share its id. If the browser stored that id, and unless the cart
  was opened or another checkout link was followed in between, the first paid return of
  either empties the cart, also while the other checkout is still open. A changed
  quantity renders a new link on the same open page, so following that one counts as
  another link. When the first return is answered by the host that keeps the cart, it
  removes the marker, also when it keeps the cart. The later return then finds no
  marker, or that of another link followed since, and keeps whatever the cart holds by
  then, unless the same link was followed again after the first return. A return
  answered by another host leaves this marker and this cart as they are.
- **Sold out at the checkout.** The checkout has the last word on stock. When it
  refuses an order because a product from the cart has too few pieces left, it
  returns the buyer to `<Storefront origin>/cart?status=sold_out&product=<product id>`.
  The address of a buyer from another host of the workspace keeps its `host`
  parameter, so `/cart` sends the buyer on to the host that stores their cart. The
  address carries no `handoff`, and like every other visit this one removes the marker.
  The cart is kept, shows the current stock and says the same as the checkout:
  that not enough of that product is left. An address that names a product outside
  the cart shows no message. This applies only when the `return` parameter of the
  checkout's address, once decoded, has exactly the form in which the cart of the
  workspace's own built-in storefront writes it (see "The return address"), and the
  refused product was among the lines the checkout was opened with. The checkout does not
  compare the value of `handoff` or `host` with a stored one; it only requires that they
  are not empty. A further parameter or a fragment is enough to rule the return out. In
  every other case the checkout shows its message on its own page.
- **When the Storefront moves during the checkout.** The return address is stored with
  the checkout, and its origin is checked again when the paid page reads the session
  status, against the origins accepted at that moment. The cases below are about a paid
  order with an amount to pay. The confirmation page of an order with a zero amount never
  offers the return link to the cart (see
  [Free checkout](shop-integration.md#free-checkout)), so that checkout empties no cart.
  When the page finds an order cancelled because a product sold out, also one with a zero
  amount, its "Back to shop" opens the workspace home without `status=paid`, which empties
  no cart either.
  - The old origin is still accepted, for example because it is listed or is the Checkout
    origin: the paid page shows "Back to shop". What `/cart` on the old host answers
    depends on whether that host still serves the storefront. If it does, for example
    because the main domain changed, no host is assigned to the Storefront and the old
    main domain stayed a domain of the workspace, it answers a plain `/cart`, and a return
    to which the redirect through `host` described under "The return address" does not
    apply, with its own cart page; a paid return of that kind empties the cart there when
    its `handoff` equals the marker there. A paid return whose `host` names another host
    that serves this workspace's storefront is answered with `302` to that host: the
    return can empty the cart of that host, and the cart of the old host stays. If the old
    host is still a domain of the workspace but no longer serves the storefront, it
    redirects to the Storefront. When the host that answers is not the one the paid cart is kept on, its
    cart stays, because it does not hold the marker of this link; the paid cart stays in
    the browser on its own host and is not shown while that host does not serve the
    storefront.
  - The old origin is no longer accepted: the paid page has no "Back to shop" link, so
    this checkout empties no cart.
  - The Storefront origin stays, but the host the buyer shopped on no longer serves the
    storefront: the paid page shows "Back to shop", the `host` parameter is ignored,
    the cart on the Storefront origin stays, because it does not hold the marker of this
    link, and the paid cart stays in the browser on its own host.

Without scripts the page says that the cart needs them and names "Buy now" as the
way to buy.

The browser script is `apps/server/src/storefront-cart-client.ts`. After changing it,
`storefront-offer-read.ts` or the rules in `core/domain/storefront-cart-lines.ts` and
`core/domain/storefront-live-offer.ts`, run
`pnpm run storefront-cart-script:generate`; a test fails while the generated
`storefront-cart-script.ts` differs.

### Sales-link page

A Storefront host without Checkout shows an active sales link as a page: its
heading, description, total price, availability and a "Buy" link. It reads the
same use-case as `GET /api/public/sales-links/<slug>`, and a test compares the
fields the page reads with that route's response shape.

- **Buy** opens `/offer/<slug>` on the Checkout origin, where the handoff
  continues. The link carries the query of the page, so `currency` and
  `checkout=together` are kept, with `variant` holding only the choices that
  apply. It sets `return` to the sales-link page on the Storefront origin, with
  the `currency` but without the variant choices. A `return` already in the
  page's query is replaced.
- **Description** is the sanitised Markdown the checkout page shows. An image in
  it is replaced by its alternative text.
- **Price** is the total of the products chosen by the page's `variant`
  parameters, or of the link's own products when none of them applies, in the
  requested `currency` or in the default currency without one. The parameters
  and the choices that are ignored are described in
  [Variant choices](sales-links.md#variant-choices).
- **Availability** is available or sold out. A sold-out link has no "Buy" link.
  When at least one variant choice in the address applies, the page judges
  exactly the set of products it shows. When none applies, also because the
  choices were discarded together, the link is available when a different product
  in stock can be chosen for every line; the checkout asks for the choice.

An unknown, inactive or expired link, a link of another workspace and an
unknown or repeated `currency` answer the storefront not-found page with `404`.
`/offer/<slug>?status=success` and `?status=cancelled` are the checkout's own
return pages, so they answer `302` to the same path and query on the Checkout
origin. The page is not cached.

### Search engines and link previews

Every storefront page has a title and a description. Every page except the
not-found page also has a canonical address and Open Graph tags on the
Storefront origin, whichever host or query the request used. The not-found page
is marked `noindex` and names no address.

| Page | Description | Preview image |
|---|---|---|
| Catalogue | a sentence with the workspace name | the workspace logo |
| Product | the start of its description, up to 200 characters, or its title and price when it has none | the first gallery image the request host serves; otherwise the workspace logo |
| Cart | a sentence with the workspace name | the workspace logo |
| Sales link | the start of its description, up to 200 characters, or its heading and price when it has none | the link's cover, or the cover of its only product, when the request host serves it; otherwise the workspace logo |

A product page also carries `Product` structured data (schema.org JSON-LD): the
title, description, address and preview image from the tags above, and an offer
with the price the page leads with, its currency and `InStock` or `OutOfStock`.
A recurring price adds its billing interval. The block holds only values the
public offer answers. An `unlisted` product has the same tags and structured data
on its own address and is left out of the sitemap. An unpublished or unknown
product answers the not-found page, without structured data.

The link-preview text and image from the workspace's branding settings are used
in the Member area only: the public offer does not answer them, and storefront
pages show no field it does not.

`/sitemap.xml` on a Storefront host lists the catalogue and `/p/<slug>` of every
product in the catalogue, on the Storefront origin. When the Member area has the
same origin, its home page, public courses and public spaces follow in the same
file; with an origin of its own the Member area has its own sitemap there. Sales
links are not listed. A sitemap holds at most 50,000 addresses, the limit of the
sitemap protocol; addresses above it are left out from the end, so on a shared
origin the storefront addresses are kept first. The answers of other hosts are in [Custom domains](custom-domains.md#robots-and-sitemap-per-host).

How long a change takes to show:

- on the catalogue and the product page, in their tags and in the structured data: a
  page load at most 30 seconds later;
- on the cart and the sales-link page: the next page load;
- in `/sitemap.xml`: up to 5 minutes, because it carries
  `Cache-Control: public, max-age=300`;
- after a change of the workspace's surface addresses: up to 60 seconds more,
  because each server process keeps the assignments that long.

Search engines and preview services keep their own copies and decide themselves
when to read the page again.

### Stored images

Uploaded images live in the workspace's file storage, on another origin, which
the storefront policy does not allow. The Storefront host therefore answers their
bytes itself, for `GET` and `HEAD`, under the same conditions as the other
storefront pages:

| Path | Image |
|---|---|
| `/shop/images/products/<product id>` | the cover of a product listed in the public offer of this workspace |
| `/shop/images/products/<product id>/<position>` | an image of the product page gallery, where position `0` is the cover |
| `/shop/images/logo`, `/shop/images/logo-dark` | the workspace logo for a light and a dark background |
| `/shop/images/favicon` | the workspace favicon |

The path names what the image is, never a file: the server finds the file from
the product or the branding settings. A product that the public offer does not
answer, a position outside the gallery, a product of another workspace, an
identifier the database cannot store as text (one with an encoded NUL or an
unpaired surrogate), an unknown path, an address that is not an
uploaded image of the matching kind and a file missing from storage all answer
the storefront not-found page with `404`. The route sets no identifier length
limit. Requests exceeding the Node.js HTTP parser's configured header-size limit
(16 KiB by default, including the request target) receive `431` before reaching
the application. When the storage does not answer, the response is an error with
status `503` that names no storage address. For a product image the server reads
that one product of the workspace, not the whole offer, and applies the rules of
the public offer to it.

Only PNG, JPEG and WebP images are served, and ICO for the favicon. The type is
read from the first bytes of the file, not from its name; a file of another type
answers `404`. An uploaded SVG is not served, because SVG can carry scripts: the
product gets the neutral tile and the shell leaves the logo or favicon out.

A successful image response carries `Cache-Control: public, max-age=30`,
`Vary: Host, x-tenant` and an `ETag` computed from the bytes of the image. A
request whose `If-None-Match` lists that tag, as a strong or a weak one, or is
exactly `*` gets `304` without a body and with the same three headers. The not-found page and an error carry
`Cache-Control: no-store` without an `ETag` or that `Vary`. The path is the same
for every workspace, so a shared cache must keep the answers of different hosts
apart, and a replaced cover keeps its path, so a cache may show the previous one
for at most 30 seconds.

Each client address can send 600 image requests in five minutes. Above that the
answer is `429` with `Retry-After`, before a product or a file is read. A request
counts when its path names an image from the table above and the built-in
storefront answers it on that host, also when the image turns out to be missing;
a redirect and the not-found page of any other path do not count and stay available. The
number is the production default of the checkout status limit, and
`PUBLIC_RATE_LIMIT_CHECKOUT_STATUS_PER_IP_PER_5_MINUTES` changes both; the two
are counted separately.

### Compare two storefront origins

Before a shop address moves to another storefront, `storefront:compare` checks
that every address that works today also works on the other origin. It only sends
`GET` requests to the two origins it is given and changes nothing. Run it from
`app/`:

```sh
pnpm --silent run storefront:compare -- --first https://shop.example.com --second https://main.example.com --sitemap /sitemap.xml
pnpm --silent run storefront:compare -- --first https://shop.example.com --second https://main.example.com --paths paths.txt --json > before.json
pnpm --silent run storefront:compare -- --saved before.json --second https://shop.example.com
```

The paths come from a file (one path, or one address on the first origin, per
line) or from a sitemap on the first origin. A sitemap index is followed one level
deep. Sitemap entries on another origin are skipped and counted, and that includes
`http` entries of an `https` origin. The third form repeats the check against a
saved `--json` report, for the time after the switch when the first storefront no
longer answers at its address.

For each path the report gives the status codes on both origins, the final address
on the second, and a separate verdict for the product and for the price: `same`,
`differs` or `could not compare`, with the source it used:

1. structured data: the name and price of the page's one schema.org `Product` in
   JSON-LD. Of several offers the lowest price counts, and the billing interval of
   a recurring price is not compared;
2. head tags, for what structured data does not state: `og:title` without the
   `og:site_name` at its end, and `product:price:amount` or `og:price:amount` with
   its currency.

A page without structured data is therefore compared by its title. The built-in
storefront states no price in its head tags, so the price of a sales-link page is
`could not compare`; check it by eye.

`--help` prints the same rules:

```text
A path ANSWERS on an origin when the request, after at most 5 redirects that all
stay on that origin, ends with a status from 200 to 299 within 20 seconds per request.

A path has NO ANSWER on an origin when:
- the last status is anything else (4xx, 5xx, or 3xx without a usable address);
- a redirect leaves the origin (its target is reported and never requested);
- there are more than 5 redirects;
- the connection fails, or a request takes longer than 20 seconds;
- on the second origin only: the page is the one that origin also returns for a
  made-up address, so its 2xx status says nothing about the path. Only the
  requested path / is exempt; a path that is redirected to / is not.

Exit status:
0  every path that answers on the first origin answers on the second
1  at least one path answers on the first origin and has no answer on the second
2  the comparison is incomplete: wrong arguments, an unusable path list, a failed
   request for the made-up address on the second origin (connection, time-out,
   429, 5xx or a page over the size limit), no path that answers on the first
   origin, or a path whose first request failed there (connection, time-out, 429
   or 5xx)
When one path calls for 1 and another for 2, the status is 1. Wrong arguments, an
unusable path list and a failed made-up address request end the run with 2 before
any path is compared.
A different product or price does not change the exit status.

Limits: 2 MiB read per response (a larger page keeps its status and is not
compared), 5000 paths per run, 50 sitemap files, 4 paths at a time.
```

The made-up address rule exists because a server can answer an unknown path with
its web-app document and status `200`, as this app does. A page that only its
scripts fill in looks the same, so the Member area pages of the web app count as no
answer too; leave them out of the path list.

The [switch runbook](storefront-switch-runbook.md) says when to run each form
while a shop address moves to the built-in storefront, and how to read the result.

## Delivery methods

Every product has `deliveryMethod`: `pickup` (the default) or `shipping`.
Only `physical` products may use `shipping`; creating or updating any other
product type with `shipping` returns a validation error. Products created before
delivery methods existed are `pickup` and keep the in-person collection flow
described in [Sales links](sales-links.md#product-vat-and-physical-items).

Studio shows a **Delivery** select on the product create page and in the
product editor for physical products only. The public offer and the public
payment configuration expose `deliveryMethod` on each product.

## Delivery options

Delivery options are workspace settings, not code. **Studio → Settings →
Shipping** edits up to five options (the Stripe limit for shipping options on
one Checkout Session) and the InPost parcel locker map token.

| Field | Values |
|---|---|
| `id` | 1–40 lowercase letters, digits or hyphens; unique in the workspace |
| `label` | 1–100 characters; shown to buyers, in Stripe Checkout, on the order and on the invoice |
| `amountCents` | gross fee in the checkout currency, an integer of at least 0 |
| `freeFromCents` | optional positive integer in the checkout currency; the fee is waived when the list-price product subtotal before discount codes reaches it and products still have an amount payable |
| `vatRatePercent` | 5, 8 or 23; defaults to 23 |
| `carrier` | `inpost`, `other` or `furgonetka` |
| `pickupPoint` | `none` (delivery to an address), `inpost_locker` or `furgonetka_point` |
| `active` | inactive options stay configured but are not offered |
| `unlockedByCouponIds` | optional list of 1–20 distinct nonempty coupon ids belonging to this workspace; absent means public |
| `deliveryEstimateDays` | optional `{ min, max }` business days, both positive |
| `shipsTo` | optional `"all"` or a distinct list of supported ISO alpha-2 codes; only manual `other` options with `pickupPoint: "none"` may set it |

Options carry no currency: the fee is charged in the checkout currency. A rate
without `shipsTo` ships to Poland only. `"all"` means every code in
`SUPPORTED_SHIPPING_COUNTRIES`; an explicit list names the countries. Integrated
carriers, including legacy DPD, remain Poland only. The list is checked against
Stripe's supported shipping-country type before checkout creation.

The InPost Geowidget token is a public token issued for the browser map. It is
stored as a plain workspace setting, not as a secret, and is returned by the
public offer and payment configuration responses together with active ungated
options (`id`, `label`, `amountCents`, `carrier`, `pickupPoint`, and
`freeFromCents` and `deliveryEstimateDays` when configured). The VAT rate,
unlocking coupon lists and inactive options are not public.

Staff settings reads (`GET /api/tenant/settings`) and shop-key settings reads
(`GET /api/m2m/shop/settings`) can still return stored rates with
`carrier: "dpd"` or `pickupPoint: "dpd_pickup"`. Public offer and payment
configuration reads omit such rates, even if active. Checkout neither offers
nor accepts them, and direct DPD is not supported for new orders. DPD through
[Furgonetka](#furgonetka) is separate: the rate uses `carrier: "furgonetka"`
with `furgonetka.carrierCode: "dpd"`, subject to the existing Furgonetka gates.

When replacing `shippingRates`, keep the supported rates you want and remove
or convert every unsupported rate; marking one inactive does not make it valid
input. Omit `shippingRates` on unrelated settings writes to leave the stored
list intact. Studio does this when saving only the Geowidget token.

## Coupon-unlocked delivery

Create a normal discount code in **Studio → Coupons → Create coupon**. Choose a
fixed-amount discount of one minor currency unit (enter `1` in **Value in cents**,
for example 0.01 PLN), or an integer percentage of at least 1%. A 1% code needs a product subtotal of at least
50 minor units to round to a nonzero discount. There is no unlock-only coupon
kind: every working code always discounts products by more than zero.

Open **Studio → Settings → Shipping**, find the delivery option and pick codes
in **Available only with a discount code**, then **Save**. Empty means public;
selecting one or more codes hides the option from buyers without a valid matching
code. Archived selections stay visible, marked archived, and can be removed.
If all selected codes are archived, nobody can currently choose that option.
Other coupon restrictions can also make an active code unusable.

Anonymous offer and payment-configuration lists omit gated rates completely.
`POST /api/public/checkout/coupon` additionally returns `unlockedShippingRates`
only after validating a code for the requested buyer, products and currency.
The rates have the public shape, never the unlocking ids or codes, and retain
active/carrier/Furgonetka-connection filters. A valid-code holder can now discover
the names, prices and public carrier details of matching hidden options. This is
not a list of other codes. Delivery-provider map eligibility is computed from
public options only, so a Furgonetka point option offered only through a code
uses a typed point code and has no map. The route keeps the existing public-write rate limits
(production defaults: 30 requests per minute per IP, 300 per workspace, shared
with other public writes; deployments may override them). A per-member limit
requires an email; an email-required answer unlocks nothing. Email is supplied
by the caller, not proof of mailbox ownership.

On hosted single-product, sales-link and cart pages, an accepted typed or `code`
URL parameter adds options labelled **Available with the code** and a notice near
the code. Removing, changing or invalidating the code removes the options and
clears a selected hidden option with a notice. An open page learns about server-side
expiry, archival or exhaustion on its next validation or submit; it does not poll
coupons. Checkout revalidates the same code and applies its discount; immediately before
calling the payment provider, while the stock hold is active, it re-reads the
current delivery option terms and coupon validity and releases the hold on a
mismatch. The terms comparison applies to every shipped selection, including
public options; a preselected shipped checkout without captured rate terms is
refused. This is the authorization cutoff: changes made after the check do not
affect a session already created from that accepted selection. A missing, invalid or
nonmatching code gets the same delivery error as an unknown rate id. Stripe test mode refuses coupons and gated
rates. The development simulated-payment route supports validated, applied
coupons, including delivery gates, using sandbox carrier bindings; the standalone
simulation use-case without coupon input cannot select a gated rate. Orders made
free by a coupon retain the existing delivery restrictions.

Staff settings, CLI `tenant settings-set`, shop-key settings (including proposals)
and strict shop manifests preserve the list on reads and writes and validate
coupon ownership on the server. A full `shippingRates` replacement that omits
`unlockedByCouponIds` deliberately makes that rate public; omit the entire
`shippingRates` field to leave the stored list unchanged.

**Known limits:** The preceding release strips `unlockedByCouponIds` when reading
a stored rate, so rollback offers that rate to everyone; a subsequent full
shipping-settings write by that release erases the gate permanently. This
application-only JSON change needs a coordinated **window**, not an additive-safe
mixed-version rollout; there is no SQL migration or release-class registry entry.
Disable gated rates before rollback and retain their configuration separately.
The anonymous parcel-locker lookup is unavailable when all active locker rates are
coupon-gated, so it returns the same not-found answer and does not call the
carrier directory; after entering a valid unlock code, the buyer can still type
a locker code and checkout validates the chosen point at the final selection
check, but the public lookup does not receive the applied code and therefore
does not provide carrier lookup details for that gated-only case.

Payment-time attribution is unchanged: `couponStillAttributable` checks validity
again using the checkout start time for dates and current status/redemption
limits. If attribution fails after a paid checkout, the ordinary paid-order path
still records the provider-paid amount, discount and snapshotted delivery and
fulfils the order without a successful coupon redemption. It does not hide or
cancel the chosen delivery. Normally the fallback has no coupon id; if the code
covered all product cost but paid delivery remains, it retains the coupon id and
logs the over-redemption warning. When coupon context is present, a zero-total
checkout whose full-cover coupon cannot be attributed is refused with
`Coupon redemption limit reached`. Missing coupon context uses the ordinary
fallback instead.

## Coupon discounts

Coupon amounts are integer minor units. A fixed coupon without `scope.mode`, or
with `scope.mode: "whole_order"`, discounts the eligible order subtotal once;
a percentage coupon keeps its existing whole-order calculation. A fixed
`scope.mode: "per_unit"` coupon is one-time only and discounts each eligible
unit separately, capped at that unit's gross price including tax. Quantity is
included in the calculation. An unrestricted coupon covers every product line;
a restricted per-unit coupon permits other products to remain at full price,
while restricted whole-order and percentage coupons remain all-or-nothing. No
coupon discounts delivery. The cart preview shows the computed discount for
the actual cart in the buyer's language.

Creating a product-restricted coupon requires every distinct product id to exist
in the workspace. An unknown product returns `404 Product not found` before any
coupon or event is stored. Coupons for all products and existing stored coupons
keep their behavior.

Staff can choose **Whole order** or **Every unit** when creating a fixed coupon.
The Studio form explains the cap, mixed-cart behavior and one-time restriction.
The same mode is preserved in internal reads, shop-key proposals, owner review
sentences and CLI JSON. The shop CLI uses `--mode whole_order|per_unit`; its
`--applies-to` remains required and must be `one_time` for per-unit mode. Coupon
limits, per-member limits, checkout sessions and redemption claims remain the
same counters and records for both modes. A full or partial refund does not
remove the recorded coupon use or change the stored original discount.

## Checkout

A selection that contains a shipped product cannot use the automatic
`/offer/<slug>` handoff to Stripe, because the buyer chooses the delivery option
on the Together checkout page first. The handoff applies the same rule as
products with purchase consent checkboxes: it keeps the Together page at
`?checkout=together`, and `POST /api/public/sales-links/<slug>/checkout` refuses
the link.

The buyer column shows **Delivery** with the active options and their prices
before personalisation and payment. The order summary shows the delivery charge
once the selection is ready. When the checkout offers exactly one delivery option, that option
is selected when the section renders; with two or more options none is selected
until the buyer chooses one. If a valid code adds another option, the previously
effective public option remains selected while it is still offered. When the
selected option was unlocked by the code and that unlock is lost, automatic
selection of another delivery option is switched off and the buyer must choose
again; losing an unlocked option that was not selected leaves the selection as
it is. Preselecting a parcel locker option opens
nothing and loads no vendor code: the map still loads only when the buyer opens
the picker. For a parcel locker option it shows, under the chosen option, a filled
**Choose a parcel locker** button with a map pin that opens the
[parcel locker picker](#parcel-locker-picker) with the InPost map (under the
rule in
[Content security policy for the parcel locker map](#content-security-policy-for-the-parcel-locker-map)),
and a small **I know the code** toggle with a chevron that reveals the
**Parcel locker code** input (upper-cased, 4–12 letters or digits). Once a
locker is chosen on the map the option shows a check with **Selected parcel
locker**, the code, name and address and a **Change** button that reopens the
picker, and the typed-code field closes. Without a map (no Geowidget token, a staff session or test mode, or
a map that failed to load) the option shows the code input directly, with one
short reason when there is one. Both checkout layouts show a mobile phone
field for any selected InPost rate. The pay button stays disabled until a
delivery option is selected and the buyer has supplied a valid locker code and Polish
mobile number when required. The single-product form names the missing
requirement below the pay button; the cart form names a missing phone or a
rejected locker.

A typed code is checked at the carrier through the
[parcel locker lookup](#parcel-locker-lookup-at-the-carrier) when the buyer
leaves the code field and again when the form is submitted, through the bound
`actions.publicParcelLocker` query (no vendor script, so the check works the
same for staff sessions and test mode). A polite live region under the field
(`role="status"`) says **Checking the parcel locker code…** while the carrier
is asked, then shows **Parcel locker found** with the code, the locker name and
its address, or one error, behind an exclamation-circle glyph, for a code the
carrier does not know, a point where parcels cannot be collected, or a locker
that is not operating. While that line is shown it is the first line under the
field and the example hint is hidden; the hint is shown for an empty field,
before the code is checked, or when the carrier cannot be asked, and becomes
the format error for a
malformed code. The field's `aria-describedby` names only the line that is
shown. On an error the field and its label turn red and the field is marked
`aria-invalid`, the pay button stays disabled and the line under it reads
**Choose another parcel locker or type another code to go to payment.** (the
hosted cart page shows the same line under its button); editing the code
clears the verdict, and so does an answer for a code the field no longer shows. When the carrier cannot be
asked (it is down, the lookup is rate-limited or the workspace answer is
refused) the page shows nothing and lets the buyer pay, because the server
accepts the code as unverified. The page asks its own server once per lookup,
without retries. A code chosen on the map is never looked up by the page. When
the server still refuses the locker on checkout start or on a simulated
purchase, the page shows its reason once: under the field, or under the
selected point for a map choice (a `role="alert"` line, and the box takes the
error border), never again in an alert by the pay button. A preview answer that
arrives after that refusal does not replace it. The pay button stays disabled
until the buyer changes the locker. The submit-time check runs only when the chosen
delivery option needs a locker. While it runs the form is locked and the pay
button shows its pending label; the payment then starts from the form as it is
at that moment, and does not start when the locker, the form, the payable
amount, the currency or the payment mode changed. The page waits at most five
seconds for that check; after that it leaves the decision to the server and
starts the payment, and a later answer never starts it again. The lookup runs
also when the browser reports being offline, so the check never pauses. Focus
and keyboard rules of the page do not change: Enter in the code field still
does not submit the form.

### Parcel locker picker

The map never sits inside the checkout page. `LockerPicker` in
`apps/web/src/features/checkout/` is shared by the product checkout, the sales
link checkout and the hosted cart page through `DeliveryStep`:

- On a phone or a short screen (narrower than the `md` breakpoint or lower than
  600 px) it is a full-screen view of `100dvh` that respects the safe-area
  insets; on a desktop it is a large dialog. The page behind it does not scroll
  and is hidden from assistive technology.
- A fixed header holds the title, one line of guidance (**Tap a point, then
  the yellow “Select” button.**), an **I know the code** action and the way
  out. In the full-screen view the way out is a **Back** control with an arrow
  on the left, away from the map's own close buttons at the top right; the
  desktop dialog keeps a close button. On a phone narrower than the `sm`
  breakpoint the header has two rows, **Back** and **I know the code** above
  the guidance line, and the title stays in the page only as the dialog's
  heading for assistive technology; wider screens show **Back**, the title
  with the guidance line and **I know the code** in one row. The map fills all
  the remaining space down to the bottom edge, without a scrolling container
  around it and without a footer, and the full-screen view has no rounded
  corners or border.
- **I know the code** in the header closes the picker the same way as
  **Back**, opens the **Parcel locker code** field on the page and moves focus
  into it. When the field already holds a code, that code is selected, so the
  first key replaces it (the same after **Type the code**).
- One tap chooses the locker. InPost's map reports a point only when the buyer
  taps the map's own yellow select button in the point's card or details
  panel; tapping a marker, a list item or the map's details link only shows
  the point. The picker therefore commits the reported point at once,
  closes, returns focus to **Change** and announces the chosen locker in a
  polite live region on the page ("Parcel locker WAW01M chosen: Example
  Street 5, 00-001 Warsaw."). There is no second confirm button: it would mean
  the same as the map's own select button, and the map shows no feedback
  after it, so our page closing is the feedback.
- Reopening the picker with a locker already chosen asks the map to show that
  locker (`showPoint` on the handle from `inpost.geowidget.init`). The call is
  guarded: a missing handle, a missing method, a thrown error or a rejected
  promise is ignored, and the map then starts at its own default spot. InPost
  ignores such calls silently until the token is registered for the exact
  domain.
- **Back**, the close button, Escape (also from inside the map, which reports it with the
  `inpost.geowidget.escape` event, on the map element or on the document) and
  the phone's back gesture close the picker and keep the previous choice.
- Opening the picker adds one browser history entry for the same address, so
  the back gesture closes the picker instead of leaving the checkout; closing
  it in any other way, or choosing a locker, removes that entry again without
  leaving the page.
- Focus moves to the picker title when it opens, stays inside it, and returns to
  **Choose a parcel locker** or **Change** when it closes (to the code input
  after **I know the code**, **Type the code** or a map failure). The guidance
  line describes the dialog and is a polite live region, so a map failure is
  read out. Enter inside the picker never submits the checkout.
- The map element is created only while the picker is open and removed when it
  closes. When the map script fails to load (for example a content security
  policy kept from an in-app navigation), the picker says so in the guidance
  line and again above **Try again** and **Type the code** in the map area
  (that copy is hidden from assistive technology, so the failure is read out
  once). The header then shows no **I know the code**, so **Type the code** is
  the only code exit. **Try again** clears the failure, brings **I know the
  code** back, moves focus to the picker title and mounts the map again with a
  fresh script.
  After **Type the code** the option shows the code input with the reason for
  the rest of the page's life. A script that fails
  while the picker is closed is removed, so the next opening loads it again.
  A token InPost rejects (for example one issued for another domain) loads the
  map with InPost's own red access-denied banner, a watermark and no points;
  the page cannot detect that inside the cross-origin frame, so the buyer uses
  **I know the code** in the picker header.

### Layout of the Together checkout page

`/checkout/<productRef>`, `/offer/<slug>?checkout=together` and
`/checkout/cart/pay` share `CheckoutLayout`. On desktop the buyer form sits
on the left and a sticky, independently scrollable order summary on the right.
On narrow screens the total and a disclosure come before Contact. The full
summary starts collapsed unless the order needs attention, such as a sold-out
line or an unavailable currency. The bag button opens and focuses the summary.
Expanding the summary or resizing the page keeps the same form and cart.
There is no step indicator. The pay button stays in the flow of the form,
not pinned to the viewport.

The summary groups the items, available variant and price choices, discount
code and totals. **Details and VAT** opens product information and photos
when available, including per-line amounts for a sales link. The delivery row
says **Not chosen yet** when no rate is selected and **Details needed** when
pickup details are missing or rejected. It shows the fee only once ready.
**VAT included in products** excludes delivery. A standalone product uses
the discounted gross amount. Sales links and carts omit the aggregate VAT
when a coupon applies or a rate is missing; the cart also requires all lines
to be ready. Exempt products contribute zero VAT.

The code panel shows the discount and, when available, the lowest price in the
last 30 days. History follows the price row and currency; unlinked legacy rows
count only for the base currency. History does not snapshot currency changes
or a deleted price's currency. A preview must match the displayed currency and
original amount, including for non-base currencies.

The buyer form groups contact and applicable marketing choices, delivery,
personalisation where offered, and payment. Together collects invoice details
in the payment section, not in Stripe. The delivery cards include the locker
picker and the Polish mobile number for InPost. Stripe still asks for a phone
during the rollback window. The invoice option precedes any on-page terms
checkbox. Paid hosted checkouts show **Go to payment** with the amount and
explain what Stripe asks for next. The cart collects email and any required
consent on this page. The product and sales-link forms show product safety
information and explain why payment is blocked. Staff test controls appear
only when available.

A ready, single-currency cart can suggest up to two other catalogue products.
Each must be in stock, have a known VAT rate and an unambiguous positive
one-time price in the cart currency, and fit the cart limits. Memberships,
personalised products, products with multiple variants and items already in the
cart are excluded. Adding an item keeps the buyer fields and updates the lines
sent to checkout. The server builds the cancellation URL from those submitted
lines, so **Retry** includes additions and edited quantities.

For fixed one-time prices, the page reads the active prices exposed by the
public offer. It replaces the normal price list with a **Choose currency**
switch only when the product has at most one active one-time price in each of
multiple currencies. A selected value is kept in the `currency` query parameter
and sent to checkout; without that parameter, legacy one-price requests keep
their original request shape. The cart shows the switch only when every line
has an unambiguous price in each of at least two common currencies. An
unavailable requested currency names the affected product. A duplicate active
price suppresses the standalone switch; the cart excludes that ambiguous
currency from its choices and can still offer other common currencies.
Supported new prices are PLN, EUR and USD; stored legacy three-letter currency
codes remain readable. Invoices currently support PLN order amounts only, and
delivery fees are one shared configuration charged in the selected checkout
currency.

A normal variant chip click or currency switch updates the URL in place.
For products and sales links this keeps email and invoice details but resets
the selected price, page terms and marketing choices. Switching standalone
products drops a manually entered code. A code carried in the link, or a
remembered code after a sales-link variant, price or currency change, needs a
fresh matching validation before it can discount the order or unlock delivery.
The cart keeps its lines, email, invoice, page terms and still applicable
marketing choices on currency changes. It clears the old coupon result and
checks a remembered code again with a complete email and a ready cart.

For a paid hosted product or sales link with both legal URLs, an anonymous
buyer can optionally enter an email to prefill Stripe. This does not move
terms acceptance onto the page. A per-person coupon can require the email in
the code panel. An email-bound discount and its delivery unlock disappear if
the address changes; the remembered code can be checked again for a complete
address. Signed-in buyers use their account email on these forms. Free orders,
simulation, missing legal URLs and the Stripe terms fallback follow the
[page collection rules](payments.md#terms-acceptance-on-the-together-checkout-page).
Cart checkout collects email and applicable terms on the page.

For the local coupon, delivery and cart browser checks, set
`PLAYWRIGHT_BUNDLED_CHROMIUM=true` with `pnpm run e2e:coupon` to launch
Playwright's bundled headless Chromium instead of installed Chrome.

The locker stored on the order carries the carrier's canonical code, name and
address whenever the carrier answered, see
[Parcel locker lookup at the carrier](#parcel-locker-lookup-at-the-carrier). When the buyer reaches
the checkout page through an in-app navigation from another page, the document
keeps that page's content security policy, the map does not load, the picker
says so, and the code input remains the way to choose a locker.

The checkout request carries
`shipping: { rateId, phone?, pickupPoint?: { provider: 'inpost', code, name?, address? } }`
for both single-product and cart checkout. `shipping.phone` is required for
every rate with `carrier: 'inpost'` (parcel locker and courier). Enter a Polish
mobile number: nine digits, optionally prefixed with `+48`, `0048` or `48`;
spaces and dashes are accepted. The phone string is limited to 40 characters
after trimming. Together stores it as `+48XXXXXXXXX` and uses it on the order
instead of the number entered in Stripe. Stripe still collects a phone for one
release so a rollback can fulfil existing checkouts. Other carriers do not
require `shipping.phone` and still use the number from Stripe.
The server validates it again:

| Situation | Result |
|---|---|
| a selected product ships and `shipping` is missing | `shipping_required` (HTTP 400, CLI exit 25) |
| no selected product ships and `shipping` is present | `validation` |
| unknown or inactive option | `validation` |
| locker option without a locker, or address option with one | `validation` |
| missing or invalid Polish mobile number for an InPost rate after schema validation | `locker_phone_invalid` (HTTP 400, CLI exit 33) |
| locker code not matching `^[A-Z0-9]{4,12}$` after trimming and upper-casing | `validation` |
| locker code the carrier does not know | `validation` with the message `No InPost parcel locker has this code` and `details.pickupPointReason: 'not_found'` |
| carrier point that is not a parcel locker or cannot hold parcels for collection | `validation`, `This InPost point cannot hold parcels for collection`, `not_usable` |
| carrier point that is not operating | `validation`, `This InPost parcel locker is not operating`, `not_operating` |
| order total, shipping fee included, is zero (a free or fully discounted product with a zero-fee option) | `validation` with the message `Delivery is not available for free orders`, returned before any checkout snapshot or coupon session is written; the checkout page shows it as a localized message |

The zero-total rule exists because a free order never reaches Stripe, so
nothing would collect the delivery address. The threshold is evaluated against
the list-price product subtotal, so a partial discount does not change whether
delivery is free. When a coupon makes the products free, the rate's base fee
applies even if the subtotal qualifies. If that fee is zero, checkout is refused.
Otherwise Stripe charges only the delivery fee and collects the address, and
the webhook claims the coupon redemption. When a concurrent buyer takes the
coupon's last redemption before that claim, the buyer has already paid the
delivery fee on Stripe, so the webhook still records the order normally, with
the coupon and the discount Stripe applied, its delivery
data and `to_pack` status, sends the purchase confirmation and logs a warning
with `reason=coupon_over_redeemed`. No redemption row is written, so such a race
can over-redeem a coupon by one shipped order; staff see the order on the
Studio Orders page and decide whether to refund it in Stripe. A checkout that
charged nothing is still refused with `Coupon redemption limit reached`.

Stripe Checkout receives the product lines as line items and the fee as exactly
one shipping option (`shipping_rate_data` with a fixed amount, the option label
as `display_name`, `tax_behavior: 'inclusive'` and the optional business-day
estimate), plus `shipping_address_collection` limited to the allowed countries
and `phone_number_collection`. See [Payments](payments.md#shipping-in-stripe-checkout).

### Parcel locker lookup at the carrier

Every checkout path that accepts a parcel locker (single product, sales link and
cart, which meet in `withCheckoutShipping` in
`core/server/usecases/checkout-selection.ts`, and the simulated purchase) asks
the carrier about the code through the `PickupPointDirectory` port before any
checkout snapshot, consent capture, coupon session, stock reservation or payment
session is written. Coupon validation previews and the direct sales-link
handoff ignore delivery and never ask the carrier; the direct handoff refuses
shipped products anyway.

The production adapter (`adapters/shipx/points.ts`) calls the public ShipX
Points resource `GET https://api-shipx-pl.easypack24.net/v1/points/<code>`,
which needs no authentication, with a fixed host for live and test mode alike
(the codes are real lockers), the normalized code URL-encoded as the only
variable part, a 3-second timeout, no retries and no redirects. Carrier
documentation:
[Points 1.23.0](https://dokumentacja-inpost.atlassian.net/wiki/spaces/PL/pages/28639230/1.23.0+Points)
and [the points field reference](https://dokumentacja-inpost.atlassian.net/wiki/spaces/PL/pages/18153470);
the newer token-gated `api.inpost.pl` points gateways are not used. The adapter
parses the answer strictly: only a body `{"status":404,"key":"point_not_found"}`
means not found, whether it comes with HTTP 200 (what the carrier sends for an
unknown code) or HTTP 404. Any other HTTP 404, such as the
`{"status":404,"error":"routing_not_found"}` answer the host gives for a path it
does not route, any other status, a timeout, a network error, a body that is
not valid UTF-8 or does not parse, a body with a key or text value PostgreSQL
cannot store in `jsonb` (U+0000 or an unpaired surrogate half, in any field,
checked before the body is read as not found) or an answer for another point
mean the carrier is unavailable.
Recorded answers live in `adapters/shipx/fixtures/`: `point-operating.json`,
`point-not-found.json` and `routing-not-found.json` keep the recorded shape of real answers with every
human-language value (address, location description, display name, error
message) replaced by an English placeholder, and the `point-*.derived.json`
files change only `status`, `type` or `functions`.

A point is usable only when `status` is `Operating`, its `type` includes
`parcel_locker` and its `functions` include `parcel_collect`
(`inpostPointRejection` in `core/domain/shipping.ts`). These three rules match
what the map offers with `config="parcelCollect"`. Only the statuses known to
be negative refuse the sale with `not_operating`: `NonOperating` and
`Disabled`, which the field reference lists, and `Removed`, which the field
reference does not list and which is refused as before. Any other status is read
as if the carrier could not be asked (`withKnownPointStatus`): the page answers
`unavailable`, the sale goes on with `verified: false`, and the status string
itself is never stored. InPost partner pickup points that hold parcels for
collection (`partner_id` 33, typed `parcel_locker` as well as `pop`)
would pass these three rules. They cannot be chosen today, though: every partner
pickup point is named like `POP-ABC1`, which the code pattern `^[A-Z0-9]{4,12}$`
refuses, so a map choice of one is ignored (`parseGeowidgetPoint`) and a typed
one is refused as malformed before the carrier is asked. If they are allowed
later, the shipment still requests `inpost_locker_standard`, and InPost switches
a partner pickup point target to `inpost_locker_customer_service_point` on its
side. A usable point replaces what
the client sent with the carrier's canonical code, the location description as
the name and `address.line1, address.line2` as the address, built by
`pickupPointDetails`, the same function that reads a map choice.

When the carrier cannot be asked, the sale is not blocked: the code is kept as
the buyer typed it, with the map's name and address when the page sent them (a
name or address with U+0000 or an unpaired surrogate half is dropped by
`checkoutShippingInputSchema`, so it can never fail the snapshot write), and
the stored pickup point gains `verified: false`, which
Studio shows as **Locker not verified**. There is no staff e-mail for new
orders, so the note appears only in Studio. Alternative considered: block
payment when the locker cannot be verified.

The page uses `GET /api/public/parcel-lockers/<code>`: it resolves the workspace
like the other public checkout routes, refuses a code that does not match the
pattern with `validation` before any carrier call, answers `not_found` without
a carrier call when the workspace has no active parcel locker option that is
offered without a discount code (a locker option available only with a code
does not open the anonymous lookup), and otherwise returns `{ status: 'found', code, name, address, usable, reason }`,
`{ status: 'not_found' }` or `{ status: 'unavailable' }` with
`Cache-Control: no-store`. It never forwards a query string or another path. It
is same-origin only (no open CORS) and limited per client address (30 per
minute in production), per workspace (600 per minute) and across the platform
(1,200 per minute for every carrier call, of which the page's lookups may use
600), see
[Security](security.md#parcel-locker-lookup).

The directory follows the payment provider: a deployment with
`PAYMENT_PROVIDER=stripe` (production and any staging that runs Stripe test
mode) asks InPost, and one with `PAYMENT_PROVIDER=fake` (development,
end-to-end runs and the smoke gate) uses the fake directory in
`adapters/shipx/fake.ts`: `WAW01M`, `WAW02M` and `WAW03M` are operating lockers,
`CLOSED01` is not operating, `SENDONLY1` is a send-only point, `OUTAGE01`
simulates the carrier being down, and every other code, such as `MISSING1`, is
not found. The lookup limits above follow the directory too: every deployment
that asks InPost, staging included, uses the production figures, and only one
with the fake directory uses the higher development values.

## Order data

The checkout snapshot appends a shipping line after the product lines:
`productType: 'shipping'`, `productId: 'shipping:<rateId>'`, the option label as
its name, gross, net and VAT split at the option's VAT rate and
`issuedCount: null`. `checkout_snapshots.shipping` freezes the option
(`rateId`, `label`, `amountCents`, `vatRatePercent`, `carrier`, `pickupPoint`),
the canonical `phone` for an InPost rate and the allowed countries at checkout
start, so later edits to the option do not change an order in flight.
`amountCents` is the effective fee charged: zero when the free-delivery
threshold waives the fee, or the configured rate price if a coupon makes the
products free.

When Stripe reports the completed session, the webhook requires a shipping fee
reported by the event (`shipping_cost.amount_total`, or
`total_details.amount_shipping` in older API versions) to equal the shipping line,
and a delivery address in an allowed country (integrated carriers also require
`PL` regardless of the snapshot list); otherwise the event is rejected as
a validation failure. When the event reports no fee, the session is accepted only
when its total matches every snapshot line, and a session without `amount_total`
is rejected (see [Webhook API version](payments.md#webhook-api-version)). The
total check compares `amount_total + amount_discount` with the sum of all
snapshot lines, shipping included. The paid order stores:

- `orders.lines` with the shipping line last;
- `orders.shipping`: the frozen option, the pickup point or `null` (with
  `verified: false` only when the carrier could not be asked), the
  delivery address (`name`, `line1`, `line2`, `postalCode`, `city`, `country`)
  and the canonical phone from the checkout snapshot, falling back to the
  Stripe phone for older snapshots without a stored phone and for other carriers;
  for a foreign address (country other than `PL`) that carries a non-empty
  state or province from Stripe, the state is appended to `city` as
  `city, state` (truncated to the `city` field limit) without adding a schema
  column;
- `orders.fulfilment_status = 'to_pack'`. Orders without shipping keep `null`.

Existing `checkout_snapshots.shipping` and `orders.shipping` may have
`carrier: "dpd"` or a pickup point with `provider: "dpd"`. A stored
`orders.shipment` may also have `carrier: "dpd"`. Staff and shop-key order
reads can still show these values in `shipping.carrier`,
`shipping.pickupPoint.provider` and `shipment.carrier`. The string
`dpd_pickup` is the kind on a stored rate, not the provider on an order point.
When a completed checkout has a shipping line, the webhook rejects it with a
validation error before creating an order if its stored shipping has
`carrier: "dpd"` or its pickup point has `provider: "dpd"`.

Rollback: the unverified mark is one optional key, written only when the carrier
could not be asked, in the same JSONB pickup point object of
`checkout_snapshots.shipping` and `orders.shipping`. This release also adds
optional `checkout_snapshots.shipping.phone` and `orders.shipping.corrections`
without a migration. The previous release can read the snapshots and orders,
ignores these extra fields and continues to use the phone collected by Stripe
when fulfilling a snapshot. E-mail payloads carry neither the pickup point's
verification mark nor the correction history.
`core/domain/shipping-rollback.test.ts` holds a literal copy of the previous
release's shipping schemas and proves they parse what this release writes. The
previous release drops the unknown `shipsTo` key when it reads a rate, and a
full settings write through that release erases it, so the option becomes
Poland-only. A checkout snapshot made by this release keeps its foreign
`allowedCountries` array; if payment arrives after rollback, the previous
release reads the array and fulfils the address check against it. Rollback does
not add support for creating new foreign snapshots or for the setting itself.
This is a backward-compatible stored-data extension with a rollback limit: the
new setting is lost on an older settings write.

Every consumer that grants or revokes access, issues physical lines, lists My
products or enrols products skips the shipping line. Coupons discount product
lines only, as in Stripe, so the paid total minus the shipping fee is spread
over the product lines, weighted by each line's gross minus any per-unit
discount recorded on the line (`discountCents`), with the cumulative rounding
used before, while the shipping line keeps its face value
(`allocatePaidOrderLineGross` in `core/domain/commerce.ts`). Invoices, purchase confirmation amounts and the
uninvoiced consumer sales summary use that allocation. The shipping line becomes
an invoice position named after the option with its own VAT rate. Invoice
handling is unchanged for foreign delivery: `billingDataSchema` accepts a
foreign billing country and the optional tax number rules are unchanged;
`checkoutNip` copies only a Stripe tax id with the existing validation. The
FA(3) generator and iFirma adapter require PLN, while the shipping invoice line
uses the option's `vatRatePercent`. These paths do not apply a delivery-country
VAT calculation.

The purchase confirmation e-mail lists the shipping line in its table and adds
a **Delivery** paragraph with the option label and either the locker code, name
and address or the postal address. The checkout success page shows no delivery
details because the session status endpoint returns no order data to buyers.

Staff test purchases store the same snapshot and the pending test order
receives the shipping data when the test session completes. Simulated
purchases accept the same `shipping` input and use Poland with the fixed Polish
example address and phone whenever Poland is allowed; a manual option that
excludes Poland uses its first configured destination country with neutral
non-Polish example address values and an international example phone.
They use the required checkout phone for InPost rates and a fixed phone for
other carriers.

Member erasure replaces the delivery name and street lines with the deleted
member label and removes the order phone and delivery correction history. It
also removes the checkout phone from snapshots linked to the erased member;
the option, amounts, locker, postal code, city and country stay with the order.
The delivery address in queued and sent purchase confirmation e-mails is
pseudonymised the same way. See [Member erasure](member-erasure.md).

My products shows a shipped physical purchase as "Will be shipped to" the
locker code or, for address delivery, the city, until the order is shipped;
purchases collected in person keep "Collected in person". The fulfilment state
is shown below that line, see [Fulfilment](#fulfilment).

## Studio

The Studio order detail **Buyer timeline** shows internal notes and automatic
order mail for the recorded buyer, regardless of the address that received
the mail. Staff with order write access can add an internal note; it is not
sent to the buyer. See the [Buyer timeline reference](buyer-timeline.md).

The order detail page shows a **Delivery** card (option, price, locker,
address, phone, and a **Locker not verified** warning for a pickup point stored
with `verified: false`) and a fulfilment chip (**To pack**, **Label ready** or **Shipped**). The orders
list has a **Fulfilment** filter under **Add filter** (all orders, `to_pack` or
`shipped`, sent as `fulfilmentStatus`), also offered in the **Fulfilment**
column's menu while that grid column is visible, and shows the same chips in
that column and on the phone order cards. CSV and
JSON exports add the columns `shipping_rate`, `shipping_point`, `shipping_name`,
`shipping_phone`, `shipping_address`, `shipping_postal_code`, `shipping_city`,
`shipping_country` and `fulfilment_status`, followed by `client_reference`
(the storefront's `clientReference`, empty when the checkout had none),
`personalization` (see [Personalisation](#personalisation)) and `cancel_reason`:
`out_of_stock` for an order cancelled because its goods sold out before the
payment arrived, empty otherwise. In CSV, `refunded_amount` and then
`invoice_requested` follow `cancel_reason`. The `status` column still reports
the payment status. The JSON export carries the cancellation reason as
`cancelReason`. The staff JSON export also carries `shipping.corrections` (see
[Correct delivery details](#correct-delivery-details)); shop-key exports omit it.

### Correct delivery details

An owner or admin with `order:write` can correct the phone, recipient name,
address or existing parcel locker in the **Delivery** card before dispatch.
The delivery option, price, country and member e-mail cannot be changed here.
The replacement locker must be verified by InPost, and a replacement InPost
phone follows the [checkout format](#checkout); manual address delivery
requires `+` or `00` followed by 6–15 digits (normalising spaces, dashes and a
leading `00` to `+`), and for an order delivered in Poland also accepts a
9-digit Polish number stored with `+48`. A non-Polish postal code is free text
within the length limit. Delivery correction refuses
an order whose shipping carrier or pickup-point provider is `dpd`, with
`400 validation`; the stored point is not looked up as an InPost locker.

`POST /api/orders/:orderId/delivery-details` is a staff-session route. The path
supplies the order ID. Send at least one changed field and the corresponding
previous value in `expected`, for example:

```json
{ "phone": "500 000 000", "expected": { "phone": null } }
```

Other editable fields are `recipientName`, `address` (any of `line1`,
`line2`, `postalCode`, `city`) and `pickupPoint: { code }`. For a locker
change, `expected.pickupPoint` is the stored locker code, not an object. For an
address change, put the previous values for the same fields in
`expected.address`. A `null` or empty `address.line2` clears that line.
Success returns `data.order` with the updated delivery details and the staff
history in `shipping.corrections`. The history is capped at 50 entries and is
not returned to shop management keys. The correction does not send an e-mail
or create a new label; subsequent dispatch uses the updated details.

If an active shipment already has a provider ID, handle the change in InPost
Manager. An active or unresolved creation attempt without an ID must be
refreshed or discarded first. A recorded canceled label does not block a
correction; saving does not replace it.

| Situation | Error code | HTTP | CLI exit |
|---|---|---|---|
| Invalid InPost phone | `locker_phone_invalid` | 400 | 33 |
| Order already dispatched | `delivery_correction_shipped` | 409 | 34 |
| Non-canceled shipment already bought | `delivery_correction_shipment_bought` | 409 | 35 |
| Non-canceled shipment exists or creation is active or unresolved | `delivery_correction_shipment_exists` | 409 | 36 |
| Member erased | `delivery_correction_member_erased` | 409 | 37 |
| Stored details differ from `expected`; reload the order before retrying | `delivery_correction_conflict` | 409 | 38 |
| No field actually changes (`unchanged`), the history would exceed 50 entries (`history_full`), an integrated-carrier order has a non-Polish country (`country`), a Polish postal code is not in `00-000` form (`postal_code`), locker change on an address order (`locker_not_allowed`), InPost lookup unavailable (`locker_unavailable`) or locker unknown or unusable (`locker_invalid`) | `validation` with `details.deliveryCorrection` set to the reason | 400 | 2 |

An order that is not paid, has nothing to pack or has no delivery details is a
`validation` error (400, exit 2).

## Fulfilment

`orders.fulfilment_status` is `null` for orders with nothing to ship, `to_pack`
for paid orders with shipping (set when the payment completes) and `shipped`
once a manual action or a carrier observation confirms dispatch. The only
transition is `to_pack` → `shipped`:

| Situation | Result |
|---|---|
| paid or partially refunded order that is `to_pack`, with supported delivery | shipped |
| refunded order that is `to_pack`, with supported delivery | shipped only by a manual action, because the goods may already be on the way; a carrier observation changes nothing |
| otherwise eligible order with stored shipping carrier or pickup-point provider `dpd` | `validation` (HTTP 400, CLI exit 2); cannot be marked as shipped |
| pending or failed order | `validation` |
| order with nothing to ship (`null`) | `validation` |
| order that is already `shipped` | `fulfilment_conflict` (HTTP 409, CLI exit 27) |

An owner or admin uses `POST /api/orders/:orderId/ship` with `order:write`,
the same capability as recording an in-person collection. The [shop-key ship
route](shop-management-keys.md#order-and-fulfilment-routes) uses the same rules.
The body accepts `carrier` of `inpost`, `other` or `furgonetka`, not `dpd`,
and a `trackingNumber` trimmed to 4–64 characters. In one transaction the
order row is locked, the status is checked again, `orders.shipment` receives
`{ carrier, trackingNumber, shippedAt, shippedBy }`, an immutable
`order_fulfilment_events` row (`type = 'shipped'`, the carrier and tracking
number as payload, the staff user and the time) is appended and, except for a
test-mode order or a simulated Furgonetka shipment, the buyer e-mail is
queued. A unique index on the order and event type keeps one shipped event per
order. Two concurrent requests serialize on the order row: one ships the
order, the other returns `fulfilment_conflict` and queues nothing.

A bought InPost label leaves the stored status `to_pack`; its derived
**Label ready** display changes no fulfilment event. ShipX polling and
capability-authenticated webhook notifications refresh the authoritative carrier
state. A dispatch-confirming state (`dispatched`, `in_transit`,
`out_for_delivery` or `delivered`) with a tracking number automatically reuses
the fulfilment transaction under the rules below. Repeated observations are
idempotent, while a different tracking number remains a `fulfilment_conflict`.
Manual dispatch with the label's stored tracking number remains available.

#### Automatic dispatch

A carrier observation moves a `to_pack` order to `shipped` and queues its
e-mail by the payment status and by what the carrier reported so far:

| Order | Parcel seen moving | First seen `delivered` |
|---|---|---|
| `paid`, `partially_refunded` | shipped, one e-mail | shipped, no e-mail |
| `refunded` | unchanged, no e-mail | unchanged, no e-mail |

- The first `poll` or `manual_refresh` observation of the same carrier shipment
  that was stored with the status `dispatched`, `in_transit`,
  `out_for_delivery` or `delivered` decides. The parcel is *first seen
  `delivered`* when that observation is `delivered`, because telling the buyer
  that it was shipped would come too late, and *seen moving* otherwise. The
  order of storage counts, not the carrier's time, so a moving observation
  stored later changes nothing. A webhook notification does not count, and a
  replacement label starts its own history. Without any such observation no
  e-mail is sent.
- A partial refund is an amount without order lines. It changes no packing, so
  the goods still ship and the e-mail is due.
- A fully refunded order waits for staff, who can still use **Mark as
  shipped**. The refund is checked again under the order lock.
- Test-mode orders and simulated Furgonetka shipments send no e-mail in any
  case.

The tracking link is derived from the carrier and the number by
`shipmentTrackingUrl` in `core/domain/fulfilment.ts`: InPost parcels link to
`https://inpost.pl/sledzenie-przesylek?number=<trackingNumber>`. A stored
shipment with `carrier: "dpd"` links to
`https://tracktrace.dpd.com.pl/parcelDetails?p1=<trackingNumber>`. The number
is URL-encoded. `other` and `furgonetka` have no generated link in this map.

### Shipment e-mail

Buying a label alone sends no buyer e-mail. The message below is
queued by the same exact-once fulfilment transaction for **Mark as shipped** and
for a carrier-driven transition of a parcel that was
[seen moving](#automatic-dispatch). A retry after a successful transition does not
queue a second fulfilment event or e-mail.

The buyer receives the `order-shipped` e-mail at the member e-mail address:
"Order shipped — <workspace> (#<reference>)", where the reference is the first
eight characters of the order id, upper-cased. Directly under the first sentence
comes the tracking link when available, then the shipped items (product lines,
not the delivery line; a line above one unit is named "<units> × <name>"), the
delivery option with the locker code and details or the postal address (a locker name
that repeats its code is printed once, the country by name), and one block with
the full order number, the carrier (left out for `other`) and the tracking
number. Existing shipment e-mail data with pickup-point `provider: "dpd"`
uses the localized **DPD Pickup point** label (shown here in English). The
language follows the member's language, then the workspace default. Test-mode
orders send no e-mail, like other purchase e-mails. The message is queued in
the same transaction as the shipment and dispatched right after commit; it uses the workspace transport
rules of other transactional e-mail and is not auth-bearing. Member erasure
pseudonymises its delivery name and street lines like the purchase
confirmation.

### Packing list

With the **To pack** filter selected, the **Export** menu of the orders page
offers **Download packing list (CSV)** (the item is disabled under any other
filter): `GET /api/orders/packing-list?format=csv` (optionally
`fulfilmentStatus=to_pack|shipped`, default `to_pack`, and `mode=live|test`,
default `live`) needs `order:export` and returns the orders of that payment
mode, oldest payment first. Studio sends the payment mode selected on the
orders page; with the **All** payment-mode filter it sends `live` and shows
"Live orders only" in that menu item. The CLI takes `--mode live|test`
(default `live`). The columns are `order_number`,
`paid_at` (Europe/Warsaw, `YYYY-MM-DD HH:mm`), `buyer_name`, `email`, `phone`,
`delivery`, `pickup_point_code`, `pickup_point_address`, `shipping_name`,
`address_line1`, `address_line2`, `postal_code`, `city`, `country`, `items`
(`name × <units>; name × <units>`, product lines only), an empty `notes` column
`quantity`, the total units of the product lines, and `personalization`
(see [Personalisation](#personalisation)). New columns are added at the end so
the earlier column positions stay unchanged. Every
cell is quoted and cells starting with `=`, `+`, `-`, `@`, a tab or a carriage
return are prefixed with an apostrophe so spreadsheets do not run them as
formulas; a phone number such as `+48…` therefore appears as `'+48…`.

### Studio and My products

The order detail **Delivery** card offers **Mark as shipped** for orders to
pack when the staff role has `order:write`: a carrier select (preset to the
delivery option's carrier), the tracking number and a confirmation that names
the buyer e-mail; for a test-mode order it says instead that no e-mail is sent.
A shipped order shows the shipment date and time
(Europe/Warsaw), the staff member who shipped it, the carrier and the tracking
number with its link.

My products shows "Being prepared for shipping" for a physical line of an order
to pack and "Shipped on <date> · <carrier> <tracking number>" with the tracking
link once shipped, with the date in Europe/Warsaw. When the buyer ordered the
same product more than once, the purchase date, the status and the destination
all come from the newest order. A line of that order above one unit is named
"<units> × <title>"; one unit keeps the plain title.

### Paid-order push notifications

An iOS staff app can opt in to a push notification for every new paid order.
The device registers on the workspace host with `POST /api/push/devices`
(`token`, `platform: "ios"`, `environment: "sandbox"` or `"production"`,
`bundleId` and an optional `tenantId` that must equal the resolved workspace).
Only an owner or admin of that workspace, in their own session or with a bearer
session token, can register; machine keys and impersonation are refused. The
token is the key: when the same person registers it in another workspace,
the device moves there, and when the token belongs to another person the
registration answers `conflict` and changes nothing until that person removes
it. Each person keeps at most 20 devices per workspace, and
registering another one drops the least recently seen. `POST
/api/push/devices/remove` with `{ token }` removes the device only when it
belongs to the signed-in person, and answers the same when nothing matched.

When a checkout order is paid, the server sends the notification to every
registered device of a person who is still an owner or admin of the workspace,
after the payment is recorded. Delivery never delays or rolls back the order:
a timeout or an Apple error is logged and dropped, with no retry. Apple's
answer that a token is no longer valid (410, or 400 `BadDeviceToken`) deletes
that device. The title follows the staff member's language and the body is
the buyer name (or e-mail) and the order total; the `together` object carries
`kind: "order_paid"`, `tenantId` and `orderId`. A checkout paid in test mode
notifies like a live one. Only the event that records the order notifies, so a
later event about the same checkout sends nothing again. Subscription renewals
and orders cancelled for lack of stock send nothing. Why a token never moves
between people and what reaches Apple is in
[Staff push devices](security.md#staff-push-devices).

The sender uses Apple's token authentication and is off until
`APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_KEY_P8` (the `.p8` key as PEM or
base64-encoded PEM) are all set; setting only some of them, or a key that is
not a P-256 key, stops the server from starting. `APNS_BUNDLE_ID` is optional:
when set, registration accepts only that bundle and every notification uses
it as the topic. Erasing a member deletes their devices in that workspace.

## InPost ShipX

Staff create the InPost shipment, pay for it and store the tracking number from
the order page in one action, then print the A6 label. Dispatch can be
confirmed later by ShipX polling or a ShipX webhook refresh. Tracking
history distinguishes the notification from the authoritative REST observation.
Only the latter can trigger automatic dispatch. Manual dispatch in Manager Paczek stays available: **Mark as shipped**
with a typed tracking number works as before.

### Setup

1. Generate the organization id and the API token in Manager Paczek under
   **My account → API** (the account data, including the invoice data, must be
   complete). The sandbox uses a separate account in the sandbox Manager Paczek
   at `https://sandbox-manager.paczkomaty.pl`; sandbox credentials do not work in
   production and the other way round. Locker shipments need funds on the
   account; the sandbox account is topped up virtually under **Payments**.
2. In **Studio → Integrations → Carriers → InPost ShipX** the owner fills in two
   connections, each with its own organization id and token: **Production**
   serves paid orders, **Sandbox** serves test-mode orders, the way Stripe keeps
   a live and a test key. Each connection shows **Connected** once its
   organization id and token are saved, and has its own **Remove credentials**
   action. A workspace may connect one of them, both or none.
3. The sender block below the connections is shared by both and optional:
   name, optional company, e-mail, phone (a Polish 9-digit number, `+48`
   accepted), street, building number, city and post code (`00-000`). The
   sender country is always `PL`.
4. The two **Sending method** settings are shared by both connections. They
   control how the sender hands the parcel over, not how the buyer receives it.
   - **Locker shipments** (`inpost_locker_standard`): parcel locker drop-off
     (`parcel_locker`, the default), InPost point drop-off (`pop`) or courier
     pickup (`dispatch_order`).
   - **Courier shipments** (`inpost_courier_standard`): InPost point drop-off
     (`pop`, the default) or courier pickup (`dispatch_order`). InPost does not
     accept parcel locker drop-off for this service.

Each connection selects its API base URL: `https://api-shipx-pl.easypack24.net/v1`
for production and `https://sandbox-api-shipx-pl.easypack24.net/v1` for the
sandbox (both from the authorization page of the ShipX API documentation).
Only the ShipX HTTP adapter (`adapters/shipx/http.ts`) knows these
URLs.

The organization ids and the tokens are stored like the Stripe keys: encrypted
tenant secrets (`shipx.production.organizationId`, `shipx.production.token`,
`shipx.sandbox.organizationId`, `shipx.sandbox.token`) that are write-only in
Studio and the CLI, which only show a masked preview. They never appear in the
public payment configuration or in tenant settings. The server decrypts them
for carrier calls, connection checks and webhook binding checks. The sender
block is stored on the workspace
(`tenants.shipx_sender`), as are the sending methods
(`tenants.shipx_locker_sending_method` and `tenants.shipx_courier_sending_method`).
These settings are read through `GET /api/integrations/shipx`,
never through the tenant settings that members can read: the answer carries the
sender, `lockerSendingMethod`, `courierSendingMethod` and, per connection, the
masked organization id, the masked token and
`configured` (both stored). Reading needs `tenant:secret:read` (owners and
admins); saving with `POST /api/integrations/shipx/configure` needs
`tenant:secret:write` (owners). The body is strict:

```json
{
  "sender": { "name": "Anna Sender", "email": "shop@example.com", "phone": "500600700", "street": "Example Street", "buildingNumber": "7", "city": "Warsaw", "postCode": "00-001" },
  "lockerSendingMethod": "parcel_locker",
  "courierSendingMethod": "pop",
  "production": { "organizationId": "1234", "token": "<ShipX token>" },
  "sandbox": { "clearCredentials": true }
}
```

Every part is optional and a part left out changes nothing: `sender: null`
removes the sender, `lockerSendingMethod` and `courierSendingMethod` each set
one non-null workspace default, and `production` and `sandbox` each take `organizationId`,
`token` or `clearCredentials: true` (not together with new credentials).
Saving or clearing one connection never reads, writes or deletes the other
connection's secrets. The single-connection fields of the earlier body
(`environment`, top-level `organizationId`, `token` and `clearCredentials`) are
refused with `validation`. A direct-mode shop management key with
`shop:integrations:write` can also update both sending methods through its
ShipX configuration route; that route refuses a propose-mode key.

On rollback to a release that predates migration `0175_shipx_sending_method`,
new shipments are again created without `sending_method` until a release with
it is restored; a rollback to `6befddc8` or a later release keeps it. The
InPost account default applies in the meantime and may be courier pickup. The
workspace settings stay in the database and apply again after rolling forward.
The CLI and typed shop-management client from that migration on need a server
that has it for the ShipX settings and order shipment views: both responses
gained required fields.

The sender is optional because InPost does not require it: the ShipX
documentation of the `sender` attribute on shipment creation says that when no
sender data are given, the data of the organization the shipment is created in
are used
([ShipX documentation: creating a shipment](https://dokumentacja-inpost.atlassian.net/wiki/spaces/PL/pages/11731061)).
Without a saved sender the request leaves `sender` out entirely. A saved sender
is sent as it is, and since InPost validates a sender object with its e-mail
and a 9-digit phone
([ShipX documentation: sender form](https://dokumentacja-inpost.atlassian.net/wiki/spaces/PL/pages/11731043)),
Studio, the CLI and the API refuse a sender without them.

A [shop management key](shop-management-keys.md) can also reach the sender
alone, without any credential, on `POST /api/m2m/shop/integrations/shipx/sender`:
a direct-mode key with `shop:integrations:write` saves it live, and a
propose-mode key with that scope proposes it as `shipx.set-sender`, which only
the owner's approval stores. That route's input is stricter (single-line
values, the phone stored as its nine digits). Label creation reads the
ShipX configuration in force, the sender with both sending methods and the
credentials, once, in one database read after it has loaded the order, so an
approved or saved sender is used by every label creation that reads the
configuration afterwards, and a request that has already read it keeps its
sender. An
unconfirmed attempt that is adopted later and a shipment already created at the
carrier are not rewritten. If the carrier refuses the sender, that label
creation fails; the sender has to be corrected for label creation to succeed
([Integration data](change-proposals.md#integration-data)).

### Tracking webhooks and history

Each connected environment can have a rotated capability URL for
`POST /api/webhooks/shipx/:capability`. The URL is bearer-like and must be kept
private. `GET` and `POST /api/integrations/shipx/webhook` expose or rotate it
only to a verified owner browser on the workspace's Studio origin. The URL
itself stays on the canonical workspace origin, whatever the surface
assignments are, so a registered address keeps working. Official
InPost ShipX notifications use the documented nested payload and capability
authentication. Leave the signing secret unset for direct, unsigned ShipX
notifications. The URL verification GET does not test POST signatures.

For a custom signing relay, set `shipx.sandbox.webhookSecret` or
`shipx.production.webhookSecret` on the active credential source (for a
workspace connection, use `POST /api/tenant-secrets` as the owner). Every
POST must then include `X-InPost-Timestamp` (an ISO timestamp within 15
minutes of server time) and `X-InPost-Signature` (the Base64-encoded
HMAC-SHA256 of `${timestamp}.${body}` using the exact timestamp header and
unmodified request body). An unsigned POST is rejected in this mode.

In Studio, open the ShipX integration, select the connected environment and
show or generate its webhook URL. In Manager Paczek, paste it into **My account
→ API → Organization settings → Webhook address** and save. Use the matching
sandbox or production account. As described in the
[official InPost webhook documentation](https://dokumentacja-inpost.atlassian.net/wiki/spaces/PL/pages/18153494/Webhooks),
ShipX checks the URL with a `GET` that must return HTTP 200. Allow both `GET`
and `POST` through the proxy. Before enabling notifications, verify that proxy
and hosting access logs omit the capability path for both methods. If the URL
is exposed, rotate it and update Manager Paczek. Rotation invalidates the old
URL immediately.
Even with inherited credentials, each URL covers only its own workspace.
If the organization already has a destination, do not overwrite it. Use a
relay or rely on polling for the other workspaces.

Each matched notification schedules an authoritative `GET /v1/shipments/{id}`
refresh. Active bought shipments, including those bought before setup, are
polled every 15 minutes until delivered, returned or canceled. Transient
failures are retried after five minutes. The first refresh after rollout can
mark an older `to_pack` order as shipped if ShipX already reports dispatch or
delivery. It queues the one shipment e-mail only for a parcel
[seen moving](#automatic-dispatch) before it was seen `delivered`, and leaves a
refunded order unchanged. Test-mode orders use the sandbox
and never queue a shipment e-mail. Orders already marked shipped do not
generate another e-mail.

Carrier observations are appended once per tenant, environment, provider and provider
event id, and the typed API exposes them at
`GET /api/orders/:orderId/shipment-tracking`. Studio renders the chronological
history in the order details page; the CLI command is `orders tracking <orderId>`.

### Organization connection

Workspaces of one [organization](cli.md#organizations) that ship through one
InPost contract can take the ShipX connection from the organization instead of
saving it in each workspace. The organization keeps the connection:

- the credentials per environment, as organization secrets
  `shipx.sandbox.organizationId`, `shipx.sandbox.token`,
  `shipx.production.organizationId` and `shipx.production.token`
  (`org secret set`);
- the sender (`org update --shipx-sender`), which an inheriting workspace
  needs, because the organization's ShipX account would otherwise put its own
  address on every label;
- `shipxEnvironment` (`org update --shipx-environment`), the environment whose
  connection must be complete before a workspace may take it.

The organization accepts no single-connection `shipx.organizationId` or
`shipx.token`: the generic setter refuses both with `validation`, and a row
stored earlier is ignored by every reader and can only be deleted.

The `shipping_carrier` configuration source decides, per workspace, where all
of it comes from: with `workspace` (the default) the workspace's own
connections, sender and single-connection rows apply as described above; with
`organization` the organization's credentials and sender apply and no
workspace credential, workspace sender or workspace single-connection row is
read, field by field or otherwise. The order's payment mode still picks the
sandbox or production connection, now the organization's. The two sending
methods stay workspace settings in both cases. Furgonetka uses its own separate
`shipping_furgonetka` configuration group (see
[Organization Furgonetka connection](#organization-furgonetka-connection)) so
InPost ShipX and Furgonetka can be toggled independently.

The source and everything it selects are read together in one database read,
so a switch never makes one shipment mix an organization value with a
workspace value. While a workspace inherits, a missing piece fails closed and
never falls back to the workspace's retained values: the order view reports
`organization_suspended`, `organization_sender_missing` or
`organization_credentials_missing` instead of `credentials_missing`, and label
creation answers `integration_not_configured` with the same reason in
`details.reason`. A shipment created through one source and continued through
the other still answers the existing `organization_mismatch` conflict unless
both use the same ShipX organization id.

An organization owner with a verified e-mail address switches a linked
workspace, and a direct owner of the workspace with a verified e-mail address
can switch it back (see
[Shipping source of a linked workspace](cli.md#shipping-source-of-a-linked-workspace)).
Switching to the organization is refused while the organization is suspended,
has no sender, or lacks the organization id or token of its `shipxEnvironment`;
the check runs in the switch transaction, under the organization row lock that
also serializes deleting those secrets and clearing the sender. While any
workspace inherits, deleting an organization ShipX secret and clearing the
organization sender are refused with `conflict`.

While a workspace inherits, the ShipX settings view (`GET
/api/integrations/shipx`, and the shop management route) shows the connection
in force with `source: "organization"`: the organization's masked credentials
and sender with the workspace's sending methods. Saving a sender or
credentials through the ShipX configuration, or saving the sender alone on its
direct route, is refused with `conflict` and
`details.reason: "config_inherited"`; changing only the sending methods still
works. The generic workspace secret routes and an approved `shipx.set-sender`
proposal still store the workspace's own values. The workspace's own values are
kept, are not in force while it inherits, and apply again after switching back.

### Parcel size

Every product has `parcelTemplate`: `small`, `medium` (the default) or `large`,
the InPost locker sizes A (8 × 38 × 64 cm), B (19 × 38 × 64 cm) and C
(41 × 38 × 64 cm). Studio shows **InPost parcel size** in the editor and on the
create page of physical products shipped by parcel; the API and the CLI accept
it on every product. A shipment uses the largest size among the order's product
lines, unless staff choose another size for that shipment (see
[Creating the shipment](#creating-the-shipment)). One order is one parcel with
one label; an order that does not fit one large locker parcel goes by courier
or is shipped by hand. Locker shipments send the size as the ShipX
`template`; courier shipments send the size's dimensions and a fixed weight of 5 kg
(`SHIPX_COURIER_PARCEL_WEIGHT_KG` in `core/domain/shipx.ts`). Product
snapshots carry the parcel size from version 9
(`core/domain/snapshots/product/v9.ts`); version 8 snapshots read unchanged
because the field is optional, and restoring a product version keeps the
current size.

### Which ShipX client answers

The order's payment mode picks the connection, so the whole flow can be tried
against the sandbox with test orders while paid orders ship through
production:

| Deployment | Order mode | Connection | Client | Connection not saved |
|---|---|---|---|---|
| `PAYMENT_PROVIDER=stripe` | test | `sandbox` | the real client against the ShipX sandbox | `credentials_missing` for `sandbox` |
| `PAYMENT_PROVIDER=stripe` | live | `production` | the real client against ShipX production | `credentials_missing` for `production` |
| `PAYMENT_PROVIDER=fake` | test | `sandbox` | the deterministic fake client | `credentials_missing` for `sandbox` |
| `PAYMENT_PROVIDER=fake` | live | `production` | the deterministic fake client | `credentials_missing` for `production` |

The rule is `shipxEnvironmentForMode` in `core/domain/shipx.ts` (live →
`production`, test → `sandbox`), and every ShipX use case (view, create,
refresh, discard, label) resolves the organization id and the token of that
connection only. A test-mode order never reaches production credentials or the
production URL, and a paid order never reaches the sandbox ones. A missing
connection affects only the orders of its mode: the order view answers
`available: false` with `reason: 'credentials_missing'` and
`environment` naming the connection, and create answers
`integration_not_configured` with `details.state: 'setup_missing'` and the same
`environment`. The order page then says which connection to save, for a
test-mode order: connect the sandbox in **Integrations → Carriers → InPost ShipX**;
for a live order, connect the production account in the same section.

`composition.ts` passes no real client in deployments with
`PAYMENT_PROVIDER=fake` (local development, the smoke gate and the end-to-end
scripts), so they never contact InPost; they still need the connection of the
order's mode to be saved, with any placeholder values. The fake client
(`adapters/shipx/fake.ts`) answers with an id and a 24-digit tracking number
derived from the order id and a one-page PDF, charges nothing and, like every
test-mode shipment, sends no e-mail. A deployment with a real client never uses
the fake client.

Every `order_shipments` row stores the environment and the organization id it
was created with. Reads, purchases and label downloads for a stored shipment use
the connection of the order's mode. When the row's environment is not that
connection (for example a test-mode shipment that the fake client created
before the two connections existed, while the workspace was set to
production), the request answers `conflict` with
`details.state: 'environment_mismatch'` and calls nothing; when the row's
organization id differs from the connection's current one, it answers
`conflict` with `details.state: 'organization_mismatch'`. Restore the
organization id of that connection, or finish the shipment in Manager Paczek.
Opening the order still shows the stored status.

### Upgrade from the single connection

Before the two connections, a workspace had one organization id and token
(`shipx.organizationId`, `shipx.token`) and a switch
(`tenants.shipx_environment`) that named their environment. There is no data
migration: the stored single connection keeps serving the connection that the
stored switch names until that connection is saved or cleared. Each of the two
values is read from the connection's own row and, only when that row does not
exist and the stored switch names the same connection, from the legacy row.
This applies to resolving the credentials of an order, to the readiness of the
order view and to the masked previews and the `configured` flag of the settings, so
Studio shows the stored values under that connection and the other connection as
not connected. A connection row that exists but cannot be decrypted never falls
back to the legacy row. A test-mode order of a workspace whose switch names
production never reads a legacy row, and the reverse.

Saving a value writes only the connection's own row, which then wins over the
legacy row for that value; the other value keeps coming from the legacy row
until it is saved too. Removing the credentials of the connection that the
stored switch names also deletes the legacy rows, so nothing resolves
afterwards. The previous release keeps reading its own rows, the switch and the
sender (which it still requires). Removing the legacy rows, their key names and
the column is a later change.

Rollback: the previous release cannot list a workspace's secrets while rows
named `shipx.sandbox.*` or `shipx.production.*` exist, because it parses every
secret key against a fixed list; such rows exist only after an owner saved a
connection under this release. Before rolling back, check what is stored, by key
name and count only, never values:

```sql
SELECT key, count(*) FROM tenant_secrets WHERE key LIKE 'shipx.%' GROUP BY key;
```

and remove the connection rows:

```sql
DELETE FROM tenant_secrets WHERE key LIKE 'shipx.sandbox.%' OR key LIKE 'shipx.production.%';
```

The legacy rows then serve the previous release with the values stored before
this release. Values saved since then and a connection removed since then (the
one the switch named, whose legacy rows were deleted with it) are not restored,
and a sender removed since then stops the previous release with
`sender_missing`.

### Creating the shipment

The order page shows **Create InPost shipment** on an order to pack whose
delivery option has the carrier `inpost`, when the staff role has `order:write`
and the workspace is ready. The service follows the option: a parcel locker
option sends `inpost_locker_standard` with the locker code as `target_point`,
an address option sends `inpost_courier_standard` with the delivery address.
The order page displays the workspace default for the service. The create
confirmation preselects it and offers only the methods listed for that service
above. Every new shipment explicitly sends `custom_attributes.sending_method`;
Together never relies on the carrier account default. The recipient's locker
code, when applicable, is still sent as `custom_attributes.target_point`.
([InPost sending methods](https://dokumentacja-inpost.atlassian.net/wiki/spaces/PL/pages/18153491)
and [shipment creation](https://dokumentacja-inpost.atlassian.net/wiki/spaces/PL/pages/11731061).)
The confirmation names the service and parcel size. It offers an unchecked
**Mark as shipped right away and e-mail the buyer** checkbox (test orders say
that no e-mail is sent), and **Parcel size for this shipment**: **Automatic** (the largest product
size, the default) or one of the three sizes. The chosen size is sent as the
optional `parcelTemplate` (`small`, `medium` or `large`) in the body of
`POST /api/orders/<orderId>/shipx`, or with
`order shipx create <orderId> --parcel-template <size>` in the CLI; another
value is refused with `validation` before anything is claimed or sent to ShipX.
Without it the parcel takes the largest product size. The same request accepts
an optional `sendingMethod` (CLI `--sending-method`), including on the shop
management key route. Both overrides apply only to new shipments. An
incompatible method returns `400 validation` on a request to create a new
shipment. If a shipment already exists or an attempt is unconfirmed, a request
with `sendingMethod` returns `409 conflict` with
`details.state: 'sending_method_locked'` first. Neither response claims the
shipment. Omit that field to continue the existing shipment.
**Discard the attempt and create again** offers
both choices for the new shipment. The receiver is the delivery name (split into
first and last name at the last space), the member e-mail and the delivery phone. For courier shipments the
street line is split into street and building number; an address without a
building number is refused with a validation message. Staff can
[correct the delivery address](#correct-delivery-details) when no shipment
blocks the change, or dispatch manually. ShipX e-mail and SMS notifications (`additional_services`) stay off;
Together sends its own shipment e-mail for a live order, and none for a
test-mode order. The ShipX `reference` is the
order id (cut to 100 characters).

`POST /api/orders/<orderId>/shipx` then:

1. claims the order's `order_shipments` row (one row per order, unique on the
   workspace and the order): it inserts the row or sets a fresh random
   `operation_token` and `operation_started_at` with one conditional
   statement, so only one request at a time works on an order (see
   [Concurrency](#concurrency));
2. when the row has no ShipX id yet, records the attempt (`status: 'unknown'`,
   `create_attempted_at`) and creates the shipment with the simplified ShipX
   creation mode (`service` given, `only_choice_of_offer` not set), in which
   ShipX selects and buys the offer itself; the answer stores the ShipX id and
   status. When the row holds an earlier unconfirmed attempt, it reconciles
   instead of creating (see [Indeterminate outcomes](#indeterminate-outcomes));
3. reads the shipment until it is bought (a tracking number and a status past
   `offer_selected`): at most 10 reads two seconds apart, each one stored on
   the row. Every read state is first checked for a failed payment: a ShipX
   transaction that ends in `failure` after the first read of this request
   (for example missing funds), or an offer that became `unavailable` or
   `expired`, stops the request at once with `shipx_rejected`,
   `details.state: 'failed'` and the ShipX reason; the row stays, and staff
   retry with another click, which pays again. Otherwise a shipment that
   already existed before this request and still waits for payment
   (`offers_prepared` or `offer_selected` without a running or successful
   transaction) is paid with the selected or the matching available offer
   (`POST /v1/shipments/<id>/buy`), at most once per request;
4. stores the tracking number and the purchase time, then returns `{ order,
   shipment }`. By default, the order stays `to_pack`, no fulfilment event is
   written and no buyer e-mail is queued. `markShipped: true` in the API body
   or `--mark-shipped` on `order shipx create` (also `shop orders shipx create`)
   opts in to the one-step flow: the existing **Mark as shipped** use-case runs
   with `inpost` and the stored tracking number. Its conditional transaction
   writes the fulfilment event and, except for a test-mode order, queues the
   buyer e-mail. In either create
   mode, if another request dispatched the same InPost label meanwhile, the
   request returns the shipped order without queuing another e-mail. If the
   other request used a different carrier or tracking number, create returns
   `fulfilment_conflict` with `details.state: 'manual_shipped'`, `trackingNumber`
   and `shipxShipmentId` for reconciliation in Manager Paczek. If the order
   instead left the packing list while the shipment was bought, create returns
   `conflict` with `details: { trackingNumber, shipxShipmentId }` and tells staff
   to cancel the label in Manager Paczek. Both conflicts preserve the bought
   shipment and record the operation outcome as `bought`. If the stored or
   newly read status of the label is `canceled`, with or without a tracking
   number, both create modes return `conflict` with
   `details.state: 'label_canceled'`, `trackingNumber` (or `null`) and
   `shipxShipmentId`, without waiting for a payment. The operation ends as `failed`, with no dispatch or
   e-mail. Staff must create a new label in Manager Paczek and mark the order
   as shipped by hand.

**Label ready** is a display state, never a stored fulfilment status. It means
`to_pack` with a stored ShipX id, valid tracking number and status past
`offer_selected`, excluding a known `canceled` status. Order list and detail
responses add an optional `label` object (`{ carrier: 'inpost', trackingNumber }`), or `null`;
older clients can keep parsing the response. These orders stay in the `to_pack` filter and
packing list. Studio shows an info-coloured chip, carrier status, tracking
number, **Print label** and one primary **Mark as shipped** action. The
shipping form prefills the carrier and tracking number. Staff can replace both
if they canceled a label in Manager Paczek. The confirmation says that the
buyer e-mail will be sent now (never for test orders). Studio shows no shipped
date or staff name until dispatch, and no second **Create InPost shipment**
button. A stale ShipX view cannot hide a label already stored on the order
unless it reports `canceled`, in which case Studio warns staff and clears the
tracking prefill; on an order that is no longer to pack the warning only says
that the original label was canceled. Cancellation is only known here if a ShipX read recorded it
before purchase completed in Together; status changes after purchase are not
tracked yet.
When the ShipX view discovers a label that the order detail did not have,
Studio invalidates the sales order lists without calling the ShipX refresh
again.

A create request for an already bought label still takes and finishes its
claim but makes no ShipX call or purchase. Unless the label is known to be
canceled, the request returns the current order and shipment without writing
fulfilment or sending e-mail by default; with `markShipped: true` it runs the
same one-time dispatch transition.

The request has one deadline, 20 seconds from its start, checked before the
create, before each read and before the purchase, and once before the
reconciliation lookup as a whole, whose page reads (up to 5) run without a
further check; the label download is a separate request. When the deadline
has passed, the request makes no further call and answers `shipx_unavailable` with
`details.state: 'pending'`; the row keeps the ShipX id, or the unconfirmed
attempt, and the last status, and the order stays to pack. A row that holds
neither yet (the deadline passed before the create was recorded) is deleted,
so the next click starts over with the current settings. `GET /api/orders/<orderId>/shipx`
(`order:read`) returns the readiness and the stored shipment without calling
ShipX or writing. `sendingMethod` is the default for a new shipment, or `null`
for a non-InPost order, a stored ShipX shipment or a recorded create attempt.
For an unconfirmed attempt, `sendingMethodAfterDiscard` gives the default for
creating a new shipment after the discard. The stored shipment carries
`operationClaimed: true` while a
request holds its creation claim; such a shipment blocks a
[delivery correction](#correct-delivery-details). `POST /api/orders/<orderId>/shipx/refresh` (`order:write`, CLI
`order shipx refresh <orderId>`) returns the same view after reading the live
ShipX status once for a stored shipment and storing it. After purchase this
also records tracking history and can confirm dispatch.
When staff who may ship open the order, Studio loads the view through the
refresh. While a stored shipment awaits payment or an attempt is unconfirmed,
the button reads **Continue**: it continues from that status and never creates
a second shipment. While payment is pending, **Refresh status** reads the
live ShipX status again.

### Indeterminate outcomes

ShipX shipment creation is not idempotent, so the client never repeats it. A
definite rejection (`shipx_rejected`, a 4xx answer) deletes the row, and the
next click starts over. Any other failure of the create call (a timeout, a lost
connection, a 5xx answer, an unreadable body) may still have created the
shipment, so the row stays with `status: 'unknown'` and the attempt time, and
the request answers `shipx_unavailable` with `details.state: 'unconfirmed'`.

The next click reconciles before creating anything. The ShipX documentation
lists the organization's shipments (`GET /v1/organizations/<id>/shipments`)
with `page` and `per_page` but documents no filter by `reference`, so the
client pages through the newest shipments (`per_page=50`,
`sort_by=created_at`, `sort_order=desc`, `page` from 1), without a retry, and
matches `reference` with the order id. It stops at the first match, at the end
of the list, at a page whose last shipment was created more than 10 minutes
(a clock margin) before the recorded attempt, or after 5 pages. A match is
adopted: its id and status are stored and the flow continues with step 3. Without a match the request answers `conflict`
("ShipX did not confirm the previous attempt; check Manager Paczek") and the
order page shows that warning with **Discard the attempt and create again**.
That action (`POST /api/orders/<orderId>/shipx/discard`, `order:write`, CLI
`order shipx discard <orderId>`) deletes only a row that has no ShipX id and is
not in use by another request; the page then creates the shipment again. It
also clears a claim that a crashed request left before recording any create
attempt, which could otherwise block the order with an environment or
organization mismatch after the ShipX settings changed. The page offers the
action for every stored row without a ShipX id to staff who can create the
shipment. For an unconfirmed attempt the confirmation tells staff to check
Manager Paczek first, because a shipment that ShipX created but did not list
yet would be paid twice. For a claim without a recorded attempt no create
request was sent, so the confirmation says that InPost has no shipment for the
order.

### Concurrency

A request owns the row through its claim: a random `operation_token` and the
`operation_started_at` lease. Taking the claim is the `INSERT` of a new row or
one conditional `UPDATE` that succeeds only when `operation_started_at` is
`NULL` or older than the lease of 90 seconds; a request that finds the claim
held answers `fulfilment_conflict` ("Another request is creating the InPost
shipment for this order; refresh the order in a moment") without calling
ShipX. Taking the claim first locks the order row (`SELECT … FOR UPDATE`, the
lock a staff refund takes) and re-reads it; an order that is no longer paid and
`to_pack`, for example because a staff refund took it off the packing list
after the request read it, is refused with `conflict` and no claim is taken.
The lease is longer than the slowest request: the 20-second deadline
plus the last ShipX step: one call of at most 5 seconds, since no call in this
flow is retried, or the reconciliation lookup of at most 5 pages of 5 seconds
each.

Every later write of the request (the attempt, each ShipX state, the release
of a rejected attempt, and the final clearing of the claim) is a conditional
statement on the workspace, the order and the request's `operation_token`. When
another request holds the row by then, the write changes nothing, and the
request stops without calling ShipX again and answers `fulfilment_conflict`
with `details.state: 'lost_lock'`. A request that ends therefore never clears
or deletes the claim of the next one. A crashed or stuck request keeps the
lease until it expires after 90 seconds; its row then shows a ShipX id (the
next click continues), an unconfirmed attempt (the next click reconciles) or,
when it crashed before recording the attempt, neither (the next click creates;
the page also offers **discard** for it, which clears it when the settings
changed meanwhile). The refresh stores the live ShipX status only while no
request holds the claim and only when the row is unchanged since it was read
before the ShipX call. Once bought, the row can still receive tracking
updates without clearing its tracking number or changing the purchase time.
An older carrier timestamp cannot overwrite a newer observation.

### Shipment history

The `bought` operation outcome means the carrier label is paid, not that the
order was dispatched. It stays `bought` for both label-only creation and the
explicit one-step flow; no history enum or stored status changed.

Each ShipX purchase lifecycle change and its `order_shipment_events` entry
commit together, so releasing or discarding an attempt can delete the
`order_shipments` row without losing its history. Each event stores the
workspace, the order, the ShipX shipment id known at that moment, the actor
(the staff user or `shipment-tracking` for a scheduled refresh), the request's
`operation_token` (when the step belongs to a claimed request) and a small
`details` object:

| Event | Written when | `details` |
| --- | --- | --- |
| `attempt_claimed` | a request takes a free claim (new or existing row) | `environment` |
| `lease_taken_over` | a request takes a claim whose 90-second lease expired | `previousOperationToken`, `previousOperationStartedAt` |
| `attempt_marked` | the attempt is recorded before the create call | `createAttemptedAt` |
| `shipment_created` | the create call answers and its ShipX id is stored | `status` |
| `shipment_adopted` | the reconciliation lookup finds the shipment and stores its id | `status` |
| `offer_bought` | the purchase time is stored for the first time (by the request or by the refresh) | `status`, `trackingNumber` |
| `payment_failed` | ShipX reports a failed payment or a dead offer, or refuses the purchase | `status`, `reason` |
| `attempt_released` | a rejected attempt, or a claim whose deadline passed before the create was recorded, is deleted without a ShipX id | `status`, `createAttemptedAt` |
| `attempt_discarded` | staff discard an unconfirmed attempt or a claim left before any create attempt | `status`, `createAttemptedAt` |
| `label_fetched` | a label is downloaded | none |
| `status_refreshed` | a ShipX read (a request's poll or the refresh) changes the stored status or tracking number | `from`, `to` (statuses), `trackingNumber` |
| `operation_finished` | a request clears its own claim at the end | `outcome`: `bought`, `pending`, `unconfirmed`, `released`, `lost_lock` or `failed` |

A refresh with unchanged status and tracking number does not create another
`status_refreshed` event. Carrier observations have their own [tracking
history](#tracking-webhooks-and-history). A request whose claim was taken over,
or whose attempt was already released, finds no row to clear and writes no
`operation_finished`. Events are never updated or deleted; they go only with
their workspace.

The shipment row stores the ShipX shipment and organization ids, environment,
status, tracking number, attempt and claim metadata, purchase and label times,
last observation time and next refresh time. It does not store the recipient's
contact details. Member erasure does not touch it. The receiver data sent to
InPost stays in the workspace's Manager Paczek account, outside Together's
erasure.

### Label

**Print label** appears for a bought label with a tracking number unless its
stored status is `canceled`. For an already shipped order, Studio shows it
only if the actual dispatch is InPost with the same tracking number (ignoring
surrounding whitespace). The download refuses a known canceled label with a
`validation` error without calling ShipX. Otherwise Studio calls
`POST /api/orders/<orderId>/shipx/label` (`order:write`) with the API client,
checks that the answer is `application/pdf` and saves it as a file; an error
answer is shown under the button instead of being saved. The route asks ShipX
for the A6 PDF (`POST /v1/organizations/<id>/shipments/labels` with
`{ "shipment_ids": [id], "format": "Pdf", "type": "A6" }`), checks the `%PDF`
signature and streams it as `attachment; filename=inpost-<tracking number>.pdf`
with `no-store`. The browser never sees a ShipX URL, so the content security
policy is unchanged. ShipX answers `invalid_action` for a shipment that is not
paid yet.

### Failures

| Situation | Result |
|---|---|
| the connection of the order's mode is not saved | `integration_not_configured` (HTTP 412, CLI exit 8) naming the connection |
| order not to pack, or already shipped | `validation` or `fulfilment_conflict` |
| delivery option not InPost, phone not a Polish number, building number missing | `validation` |
| sending method incompatible with the service for a new shipment | `validation` (HTTP 400); nothing claimed |
| `sendingMethod` supplied for an existing shipment or unconfirmed attempt | `conflict` (HTTP 409, CLI exit 6) with `details.state: 'sending_method_locked'` and `attempt: 'shipment'` or `'unconfirmed'`; nothing claimed |
| another request holds the order's claim, or took it over during the request | `fulfilment_conflict` (HTTP 409, CLI exit 27) |
| another request marked the order as shipped with a different carrier or tracking number while the shipment was bought | `fulfilment_conflict` with `details.state: 'manual_shipped'`, `trackingNumber` and `shipxShipmentId` |
| the order left the packing list while the shipment was bought | `conflict` with `trackingNumber` and `shipxShipmentId`; cancel the label in Manager Paczek |
| the stored shipment belongs to another connection than the order's mode uses, or to another organization | `conflict` (HTTP 409, CLI exit 6) |
| an earlier attempt is unconfirmed and ShipX lists no shipment for the order | `conflict` |
| ShipX refuses the request (4xx), the payment fails or the offer is unavailable or expired | `shipx_rejected` (HTTP 422, CLI exit 29) with the ShipX `error` key, a description of at most 300 characters and the field keys of `details`; the raw body is never stored or logged |
| ShipX does not answer within 5 seconds (body included), answers 5xx, or the shipment is not bought before the 20-second deadline | `shipx_unavailable` (HTTP 503, CLI exit 28) |

Every ShipX call has a 5-second timeout that covers reading the whole body
(JSON or PDF bytes). Shipment creation, offer purchases, shipment reads and the
shipment list are never retried by the HTTP client: a lost purchase answer is
followed by a fresh read, and the request continues from the status ShipX
reports. Only label downloads are retried once after a network error or a 5xx
answer; 4xx answers are never retried. Studio shows the error with the ShipX
reason under the button; the order stays to pack.

### First sandbox run

These details are taken from the ShipX documentation and are not yet confirmed
against the sandbox. The owner checks them on the first run with the sandbox
connection and a test-mode order:

- the label request with `format: "Pdf"` and numeric `shipment_ids` returns a
  PDF (`application/pdf`);
- the simplified creation buys the offer within the 20-second deadline; when
  it does not, the order page shows the pending status and a second click
  finishes;
- the receiver phone as 9 digits without `+48` is accepted;
- courier shipments are priced with the template dimensions and the fixed
  weight of 5 kg;
- check `parcel_locker`, `pop` and `dispatch_order` for locker shipments, and
  `pop` and `dispatch_order` for courier shipments. For each service, check
  whether `dispatch_order` books courier pickup itself or requires placing a
  separate dispatch order in Manager Paczek;
- the organization shipments list accepts `sort_by=created_at&sort_order=desc`
  with `per_page=50`, returns the newest shipments first and carries
  `reference` and `created_at` on each item, which the reconciliation of an
  unconfirmed attempt relies on;
- a transaction `failure` (for example an empty sandbox balance) is reported
  with the ShipX reason.

## Furgonetka

**Enablement:** `FURGONETKA_HTTP=enabled` wires the real adapter for workspace
settings and connection, the service catalogue, verification of typed pickup
codes, shipment pricing and purchase, labels, and tracking. With
`PAYMENT_PROVIDER=stripe`, leaving the switch unset or setting it to `disabled`
leaves the Furgonetka integration absent. `PAYMENT_PROVIDER=fake` uses local
Furgonetka fakes regardless of the switch. Neither mode enables the buyer map
or changes the [checkout document policy](#content-security-policy-for-the-parcel-locker-map).
For the first real shipment, follow the checklist in "First sandbox run and
release acceptance" below. Until it passes, keep an InPost ShipX or manual
delivery option available for live orders.

### Connect the workspace

1. Open **Studio → Integrations → Carriers → Furgonetka** on the verified
   workspace address, as a workspace owner with a verified email. Copy the
   **OAuth redirect URI for both apps** exactly; it ends in
   `/api/integrations/furgonetka/oauth/callback` on the workspace's Studio
   origin. Use the URI Studio displays, not an alias or an address built from a
   preview URL. Together stores the redirect URI with each grant; when a
   surface assignment moves Studio to another address, the slot shows that the
   connection needs the new URI registered and connected again.
2. Register separate OAuth apps in the Furgonetka sandbox and production
   accounts. Enter the copied redirect URI in each registration. Save each
   app's client ID and secret in its own slot in Studio, and use **Connect to
   Furgonetka** in the same signed-in browser session. The grant binds to the
   provider's active company. Changing one app does not reconnect the other.
   Replacing the company requires explicit selection; old shipments must not
   be operated under a different company. Disconnect clears the grant in
   Together immediately. Together cannot confirm revocation in Furgonetka;
   revoke the matching OAuth session there separately.
3. Under **Checkout map key** in the production slot, use **Create map key**
   for the verified HTTPS checkout origin, or paste an existing key registered
   for that exact origin. If key creation returns a recovery state, find the
   client in Furgonetka and paste its key rather than creating more clients.
   If the Checkout origin changes, the slot reports the map as needing a key
   for the new address and the map stays off until one is saved; typed
   pickup-point codes stay available. A saved map key does not enable the
   currently gated buyer map.

### Delivery options and parcel defaults

In **Delivery options**, add a Furgonetka rate and select the carrier and an
account service from the connected catalogue. Select its sandbox and production
services independently. Choose door delivery or pickup at a parcel locker, a
staffed point or either. A rate with no service in a mode is not eligible there.
An InPost locker sold through Furgonetka is a Furgonetka rate; direct InPost
rates still use ShipX. The existing five-rate cap applies across all carriers.

Set the buyer's gross shipping fee, VAT rate and optional delivery estimate on
each rate. The [Furgonetka public retail tariff](https://shop.furgonetka.pl/cennik/furgonetka)
is the pricing reference, not the charge for a given shipment. The checkout
fee you set is independent of the carrier's current quote for your company,
service, parcel and label choice. Editing a rate does not change past orders.

Save **Sender and parcel defaults** per connection: the sender's contact and
Polish street address, actual parcel measurements in cm/kg and contents when
required. Set drop-off separately for each carrier. For a DPD Pickup Station,
enter the exact station code on the `dpd` line, or use `any_apm` if the chosen
service supports it. `any_parcel_shop` means any supported staffed point; a
blank code omits the drop-off point and does not arrange a courier pickup.
Choose **Digital label** for sending without a printer, only with a service
and drop-off point that support it. In **Printed label** mode the choices are
PDF A6 (default) or ZPL. Saving these defaults does not buy a shipment.

### Set up tracking notifications

1. After connecting the account, setting parcel defaults and adding delivery
   rates, open **Studio → Integrations → Carriers → Furgonetka → Tracking
   notifications** on the workspace's Studio address. Select the matching
   slot, choose **Generate webhook URL**, then **Copy webhook URL**. Copy the
   full URL shown in Studio; its path is `/api/webhooks/furgonetka/<capability>`
   on the canonical workspace origin, which surface assignments do not move.
   Treat it as a secret. Do not put it in tickets, chats, or screenshots.
2. In the matching Furgonetka account, open **Settings → Notifications**.
   Under **Webhook**, paste the URL, select **JSON**, choose the status groups
   that should trigger notifications, and save. The MD5 salt is optional and
   Together does not use it to authenticate the payload. This setting is
   account-wide. Do not overwrite an existing destination; keep manual
   refresh or arrange a relay instead.
3. Use **Test** in Furgonetka. Together returns HTTP 200 with
   `{"status":"OK"}` for an accepted request, including a sample package that
   does not belong to the workspace. This confirms receipt, not shipment
   status. If the URL is exposed, replace it in Studio and update the
   provider configuration; the old URL stops working immediately. If
   someone else's new URL is saved after your request read the current one and
   before it saves its own, yours is not saved: you get a conflict message
   (`409 conflict`) and Studio reloads the saved URL. A request that reads the
   current URL after that replaces the other person's new URL.

The webhook records sanitized status metadata for a matched package and
schedules a refresh. Notifications alone never authorize dispatch. Without a usable package
ID, it schedules a bounded batch of recent active packages for that workspace,
slot and company. The scheduled job reads current status from authenticated
Furgonetka REST and ignores stale observations: one older than the current
status is kept in the tracking history, but it changes no status, dispatches no
order and cannot add an e-mail for a parcel first seen `delivered`. A moving
observation stored before any `delivered` one still counts as
[seen moving](#automatic-dispatch). **Refresh tracking** in
Studio reads the same endpoint on demand. When REST confirms physical
dispatch, Together marks an eligible `to_pack` order as shipped and queues
the shipment email at most once, under the
[automatic dispatch](#automatic-dispatch) rules. While the order is still
`to_pack`, staff can use **Mark shipped** manually. It records the current
carrier status, and the staff action then ships the order and sends the email,
whether that status is waiting, moving or `delivered` and also for a parcel
first seen `delivered`. Once a poll or **Refresh tracking** has shipped the
order without an email, even just before the staff request, staff can no longer
send it. When the same dispatch is already complete, **Mark shipped** reports
success and leaves the order unchanged. While a carrier operation on that order
is still running, it answers `conflict`, and staff can repeat it, still without
an email. `order ship` answers `fulfilment_conflict`.
Tracking never cancels or refunds an order. The endpoint rejects requests over 16 KiB and rate-limits ingress.
Before live rollout, verify that hosting and proxy access logs redact the
capability segment as Together's application telemetry does.

### Organization Furgonetka connection

Workspaces of one [organization](cli.md#organizations) that ship through a
shared Furgonetka account can inherit it through the dedicated
`shipping_furgonetka` configuration group without affecting `shipping_carrier`
(InPost ShipX). The organization stores OAuth app credentials
(`furgonetka.sandbox.clientId`, `furgonetka.sandbox.clientSecret`,
`furgonetka.production.clientId`, `furgonetka.production.clientSecret`),
encrypted OAuth grants, sender/parcel defaults, and tracking webhook capability
bindings per slot (`sandbox` and `production`).

- Organization OAuth connects on the canonical application origin via
  `/api/organizations/:organizationId/furgonetka/oauth/callback`.
- Switching a linked workspace to `shipping_furgonetka` (`organization`)
  requires an active organization with at least one connected slot whose app
  credentials, OAuth grant, company ID, and sender/parcel defaults are all
  valid.
- While inherited, workspace `GET /api/integrations/furgonetka` returns
  `source: "organization"` and `organizationStatus`, shows read-only status,
  company ID, and defaults, and disables workspace credential, OAuth, webhook,
  and default edits. Pasting a checkout map key remains workspace-local and is
  bound to the organization's `companyId`.
- While any workspace inherits `shipping_furgonetka`, disconnecting the
  organization slot, clearing defaults, replacing app credentials on a
  connected slot, deleting Furgonetka organization secrets, or replacing the
  linked company are refused with `409 conflict` (`config_inherited`).
  Reconnecting the same company remains permitted to recover from
  `reconnect_required`.
- Generating or replacing the organization's tracking webhook URL is refused
  with `409 conflict` when another new URL is saved after the request read the
  current one and before it saves its own. The rotation sets `READ COMMITTED`
  itself, so this also holds when the session default is `REPEATABLE READ`.
  Nothing is saved for the losing request; read the URL again to get the saved
  one. A request that reads the current URL after another one was saved replaces
  that URL.
- Suspended organizations fail closed everywhere: checkout, fulfilment,
  webhooks, and workspace settings return unconfigured/unavailable without
  falling back to dormant workspace credentials or slots.

### First sandbox run and release acceptance

- Verify the real map with enforcing CSP on both server-forwarded and
  statically served checkout forms. The supplied widget needs `blob:` for its
  bootstrap script and workers; do not enable point delivery with typed input
  in place of the map. Verify that the widget only loads after a buyer on an
  eligible live point option opens it, never for workspace staff,
  impersonation, test mode, success or ordinary offer pages, and that leaving
  a document after injection performs a full navigation.
- In sandbox, verify both point and door deliveries, address and phone
  validation, carrier-specific drop-off, and digital versus printed labels.
  Check the current gross PLN quote before confirming any purchase. If the
  provider requires terms, the verified owner must accept the current versions;
  a shop key cannot accept them. A confirmation must be bound to the same
  parcel, service, label choice and price. Reconcile a lost response rather
  than starting another purchase. Studio and CLI purchase, recovery and
  label downloads are available only with the fake provider for now.
- After the real sandbox adapter is enabled, paste the sandbox webhook URL and
  send a test notification. On a bought sandbox package, use the tracking
  simulator (`PUT /packages/tracking/simulate`) to move it to collected and
  then delivered. Check that the scheduled refresh shows the same state as
  **Refresh tracking**, and that a repeated or unknown-package notification
  does not repeat dispatch. The first confirmed collection should change
  **To pack** to **Shipped**; no sandbox step should send buyer mail. Verify
  at-most-once buyer email separately with simulated infrastructure. Do not
  use a production account for sandbox checks.

In a fake-provider run, open a Furgonetka order in **Studio → Sales**. Choose
**Get quote** to see the gross carrier price, then **Buy shipment** to confirm
it. If terms are required, a verified workspace owner reviews and accepts them
on the order page. Get a new quote after acceptance. **Refresh tracking**
reconciles an existing attempt without charging again. If a draft is missing
locally but appears in Furgonetka, enter its ID under **Match existing package**.
This checks the account, reference, service and time without buying or
shipping. If Furgonetka verifies that a failed command did not buy the
shipment, get and confirm a fresh quote to retry. After purchase, download
the label or show the sending code for a digital shipment. **Mark shipped**
is separate from purchase; only live, non-simulated orders send a buyer email.

The CLI equivalents are `orders furgonetka quote`, `buy`, `refresh` and
`label`. Pass the quote handle with `--confirmation` on `buy`. Use
`refresh --reconcile-package-id <id>` to match a saved draft without dispatch;
this flag cannot be combined with `--mark-shipped`. Use `--out` to save a
printed label to a new file. Consent and sending codes stay in Studio.

The CI smoke scenario covers both OAuth slots, point and door checkout,
immutable order data, purchase, consent, labels and dispatch. The browser E2E
serves a fake widget with CSP disabled in its isolated browser context; it
checks gating and document navigation, not the vendor's CSP or wire contract.
InPost label purchase and dispatch keep their own fake regression in the PoC
E2E suite.

## Product safety information (GPSR)

Products have an optional `compliance` object with the manufacturer and safety
information the EU General Product Safety Regulation requires on the offer of
physical goods:

| Field | Values |
|---|---|
| `manufacturerName` | 1–200 characters |
| `manufacturerAddress` | 1–300 characters, postal address |
| `manufacturerEmail` | contact e-mail |
| `manufacturerOutsideEu` | `true` when the manufacturer is not established in the EU, `false` by default |
| `responsiblePersonName` | 1–200 characters, the responsible person in the EU |
| `responsiblePersonAddress` | 1–300 characters, its postal address |
| `responsiblePersonEmail` | its contact e-mail |
| `modelIdentifier` | 1–100 characters, model or type |
| `batchIdentifier` | optional, 1–100 characters |
| `safetyWarnings` | 0–5000 characters of Markdown, empty by default |
| `instructionsUrl` | optional HTTPS URL |

When `manufacturerOutsideEu` is `true`, the three responsible-person fields are
required, and each missing one fails validation with
`<field> is required when the manufacturer is outside the EU`. When it is
`false` they are optional, but given together or not at all, and the offer
does not show them. Safety information stored before these fields existed
reads as a manufacturer in the EU without a responsible person.

The field is accepted on every product type through the API, the CLI and the
import API; Studio shows the expandable **Product safety (GPSR)** section in the
product editor for physical products only. The workspace is responsible for the
content; the platform only validates the shape.

In that section the **The manufacturer is established outside the EU** switch,
its hint and, while it is on, the three responsible-person fields sit in one
group under a left rule. The name field says the responsible person is usually
the importer or the manufacturer's authorised representative in the EU, and the
address field asks for the country. Saving checks the draft against the same
schema: when a responsible-person field fails, the editor asks to fill in or
correct the responsible person and marks the failing fields; when another field
fails, it shows the manufacturer message; both show when both fail. While the
switch is off, the hidden responsible-person texts do not count, so clearing
every visible field removes the safety information.

The public offer returns `compliance` for each product with
`safetyWarningsHtml`, the warnings rendered by the server-side Markdown renderer
used for sales-link descriptions (links, emphasis and lists only; HTML and
images are escaped or dropped). Public sales-link offers carry `compliance` and
the product `coverUrl` on each line the same way. Both leave out
`responsiblePersonName`, `responsiblePersonAddress` and `responsiblePersonEmail`
while `manufacturerOutsideEu` is off; the stored values stay visible to staff in
Studio and the management API.

Regulation (EU) 2023/988 art. 19 says an online offer "shall clearly and
visibly indicate at least":

- (a) the manufacturer's name, registered trade name or trade mark, with its
  postal and electronic address;
- (b) where the manufacturer is not established in the Union, the name, postal
  and electronic address of the responsible person;
- (c) "information allowing the identification of the product, including a
  picture of it, its type and any other product identifier";
- (d) "any warning or safety information" to be affixed to the product or its
  packaging or included in an accompanying document, in a language consumers
  can easily understand.

The Together checkout page shows a compact **Product safety information**
section above the pay button, for every product type with `compliance`. Without
a click it shows, per manufacturer, the name, the postal address, the contact
e-mail and, when the offer sells more than one product, `applies to N products`
(a); for a manufacturer outside the EU, a **Responsible person in the EU** line
right under it with that person's name, postal address and e-mail (b), and when
the section shows a responsible person every manufacturer name in it carries a
**Manufacturer** label in the same form, the label in the line colour and the
name in the primary colour; then,
for each product of that manufacturer, a 40 px picture from the product cover
with the product title as its alternative text when the product has a cover,
the product title when the offer sells more than one product, the model
identifier (c), and the safety warnings as plain text when the workspace
entered any (d), so the section covers (a) to (d) without a click. A warning
longer than 280 characters shows its first three
lines with **Show more**, which extends the same text; while it is collapsed
the paragraphs of the warning sit without a gap, so the third line is never cut.
Screen readers read the whole warning either way. Products without warnings show
no warning line. When at least one product of a manufacturer has a picture, the
rows without one keep an empty 40 px slot hidden from assistive technology, so
the texts of one manufacturer start at the same edge.
Products whose manufacturer name, address and e-mail and whose responsible
person are identical share one manufacturer line.

**Details**, after a manufacturer's product rows and directly above its panel,
holds only what goes beyond that minimum: per product the batch and the
instructions link, with the product's title only when more than one product of
that manufacturer has them. A manufacturer whose products have neither shows no
**Details**. The cart checkout keeps one section per product, expanded for
physical products, with the responsible person under the manufacturer when it
applies, in the manufacturer's shape: a label, name and address row, then its
contact row right under it.
A sales link with any product that carries safety information never
takes the automatic `/offer/<slug>` handoff to Stripe: like shipped and
consent-bound products it stays on the Together page at `?checkout=together`,
so the section is shown before payment, and
`POST /api/public/sales-links/<slug>/checkout` refuses the link. The purchase
confirmation e-mail does not include it.

Product snapshots carry the descriptive fields, so the field was added in
product snapshot version 8 (`core/domain/snapshots/product/v8.ts`); version 7
snapshots read unchanged because the field is optional. The responsible-person
fields were added in version 11 (`core/domain/snapshots/product/v11.ts`); older
snapshots read with `manufacturerOutsideEu: false` and no responsible person.
The `compliance` column is JSON, so no migration was needed.

Rollback: the release before the responsible-person fields reads `compliance`
with a strict schema that knows none of `manufacturerOutsideEu`,
`responsiblePersonName`, `responsiblePersonAddress` and
`responsiblePersonEmail`, and every product read parses the row with it. Every
write of a product (Studio, the API, the CLI, the import API, change proposals
and restores) therefore stores none of the four keys while the switch is off
and no responsible-person field is given, so that release reads those products
unchanged; the domain and every API output still carry
`manufacturerOutsideEu: false`. A product with the switch on, or with a
responsible-person field, stores the four keys, and that release cannot read
it: reading that product, and every product list that includes it, fails.
Before rolling back to that release, find every product whose `compliance`
holds any of the four keys, whatever their values, and remove them; for a
product with the switch on, keep the responsible person's details elsewhere
first. Change proposals record safety information in the same stored form, so
a pending proposal on a product with the switch off applies under either
release; one on a product with the switch on is reported as stale after the
rollback and has to be submitted again. Product content versions written by
this release are snapshot version 11; that release refuses to open or restore
them as newer than its version 10 and leaves the rows intact.

## Product variants

Variants are separate products, each with its own price, stock, slug and
checkout. `variantGroup` (1–60 lowercase letters, digits and hyphens) links
products of one workspace; `variantLabel` (1–60 characters, for example
`Black · ASA`) names the variant. Optional `variantPosition` is an integer from
`0` to `9999`, or `null` for no configured position. Studio shows these fields
under **Variants** in the editor of physical products; the API, the CLI and the
import API accept them on every product. Both `product create/update` and
`shop products create/update` accept `--variant-position <number>`.
`--clear-variant` clears the group, label and position.

The public offer returns `variants: [{ productId, slug, label, soldOut, available }]` for a
product whose group has at least two published products, including the product
itself; otherwise the list is empty. Positioned variants come first in ascending
`variantPosition` order. Equal positions and unset positions retain their original
creation order, with unset positions last. Sold-out variants keep their configured
place. This affects only each product's `variants` array, never the top-level
public-offer product order; when no positions are set, the response is unchanged.
A variant without a label uses its title. The checkout page renders the variants as
chips under the order summary row: the current product is selected, and the others
link to the sibling checkout while keeping attribution, requested currency, an
allowed return URL and a link code. A normal click switches in place as described
in [Checkout layout](#layout-of-the-together-checkout-page). A sold-out variant is
disabled with "Sold out". The sold-out flag and the `available` count are the public stock
of the sibling: a tracked variant without an available piece is sold out, an
untracked one never is and has `available: null`. The offer reads the stock of the offered products and of every published
sibling in their groups in one query.

A sibling sold only through sales links (sales channel `sales_links_only`) is
never offered as a variant of a standalone product; inside a sales link it is an
eligible variant like any other. See
[Products sold only through sales links](sales-links.md#products-sold-only-through-sales-links).

Sales-link offers, including one-line offers, group chips by eligible line in
the summary and show them below each eligible line name. Each line's variants
use the same `variantPosition` ordering rules, including stable ties, unset
positions last and sold-out placement; the saved sales-link line order stays
unchanged. A chip stays on `/offer/<slug>` and carries repeatable
`variant=<baseProductId>.<chosenProductId>` query parameters. Eligible siblings
are published products of the same workspace and variant group, with the same
type and delivery method, exactly one active non-imported one-time price in the
link currency, and resolvable VAT. Memberships are never eligible. Each chosen
product keeps its own price: the bundle total is the sum of the chosen prices.
Two lines cannot choose the same product; a sibling already chosen elsewhere
is disabled with "Already in the bundle". A simultaneous exchange is valid
when the final products are distinct. Sold-out siblings are disabled, but a
sold-out current variant does not prevent switching to an available sibling.
Any link with a line offering two or more eligible variants uses the Together
checkout, even when its saved base product is sold out. Choices survive Stripe
cancellation and Retry. See [Sales links](sales-links.md) for request
validation and checkout behaviour.

## Product photos

The cover remains the main image. If a product has no cover, its first gallery
photo takes that place. Products without gallery photos keep their existing
layout and have no photo viewer.

- In the public workspace catalogue (`/#offer`), select the photo on a
  product card to open its viewer. The checkout link stays separate.
- On single-product checkout (`/checkout/<productRef>`), **Details and VAT**
  shows the main image and, when there is more than one photo, a strip of
  thumbnails for the others. Select the main image or a thumbnail to open the
  viewer at that photo.
- On the hosted sales-link offer page (`/offer/<slug>?checkout=together`),
  **Details and VAT** shows a thumbnail that opens the viewer on each line
  whose product has gallery photos.
- On hosted cart checkout (`/checkout/cart/pay`), the line's cover thumbnail
  opens the viewer when the product has gallery photos. On both line layouts,
  the thumbnail shows how many more photos are available when there is more
  than one photo.

In the viewer, Left Arrow and Right Arrow cycle through the photos. Escape
closes it and returns focus to the button that opened it, or to the main image
when that button is gone, or to the product's placeholder when every photo
failed to load. A horizontal one-finger swipe also
moves between photos. The alt text is shown as the caption; an image with no
alt text has no caption and is named by the product title and photo position,
for example “Printed handbook, photo 2”.

See [Products: Gallery](products.md#gallery) for editing in Studio, limits and
rollback notes, and [Shop integration: Product gallery](shop-integration.md#product-gallery)
for the public offer fields and upload steps.

## Personalisation

A product may offer one optional request the buyer can add at checkout, with
text the buyer types, such as a dedication in a printed book or an engraving.
The seller decides whether asking for it carries a condition the buyer must
accept before paying. There is no surcharge, no stock effect and one request
per order line, not one per unit.

### Setting

`products.personalization` (migration 0160, nullable `jsonb`) holds
`{ label, description, inputLabel, maxLength, condition }` or `null`
(`productPersonalizationSchema` in `core/domain/personalization.ts`):

| Field | Rule |
|---|---|
| `label` | 1–80 characters, trimmed; the text next to the buyer's checkbox, for example "Add an engraving" |
| `description` | 0–1000 characters of plain text, default empty |
| `inputLabel` | 1–80 characters, trimmed; the label of the text field, for example "Engraving text" |
| `maxLength` | whole number 1–500, default 200; the longest text the buyer may type |
| `condition` | 1–1000 characters, trimmed, or `null` (default); when set, the buyer must tick it, for example "I understand a personalised item is made to my order." |

Unknown fields are refused. The seller's texts are stored as entered, in one
language, as plain text: never Markdown or HTML. A membership cannot offer a
personalisation (`validation` on every editing surface). `POST /api/products`
and `POST /api/products/update`, the keyed `/api/m2m/shop/products` routes,
the [import API](import-api.md#product) and the
[shop manifest](shop-manifest.md) accept `personalization`; an update without
the field keeps the stored value and `null` removes it. Studio shows the
section **Personalisation** in the product editor (not for memberships) and
sends the field only after the seller has edited the section.

The setting is checkout configuration, not product content: like stock it is
not part of the product snapshot (`core/domain/snapshots/product`), so
restoring a product version never changes or removes it.

The public offer and the sales-link offer expose it per product (per line) as
`personalization: { label, description, inputLabel, maxLength, condition } | null`.

### The Together checkout page is required

`requiresWorkspaceCheckout` (`core/domain/shipping.ts`) is true for a product
with a personalisation, as it is for shipped products, products with safety
information and products with purchase consents. A sales link with such a
product keeps `/offer/<slug>?checkout=together` instead of the automatic Stripe
handoff, and `POST /api/public/sales-links/<slug>/checkout` refuses it with
`validation` ("This sales link requires the workspace checkout page"). On the
Together page each line that offers a personalisation shows one checkbox with
the seller's label and description; ticking it reveals the text field with the
seller's input label, a character counter and, when a condition is set, a
second checkbox with the condition text.

### Checkout request

`POST /api/public/checkout/session` takes optional
`personalizations: [{ productId, text, conditionAccepted }]`, at most 20
entries, each strict. One entry means the buyer ticked the option for that
product; for a sales link with variant choices `productId` is the chosen
product. The single-product, sales-link and simulated checkouts validate it
with the current product setting before any checkout snapshot, consent capture,
coupon session, stock reservation or Stripe session is written:

| Request | Result |
|---|---|
| no `personalizations`, or an empty array | the checkout of today, unchanged |
| entry for a product outside the selection | `validation` |
| two entries for the same product | `validation` |
| entry for a product without a current setting | `validation` |
| trimmed text empty or longer than the current `maxLength` | `validation` |
| condition set and `conditionAccepted` not `true` | `validation` |
| `personalizations` on a cart request (`lines`) | `validation` |
| `personalizations` with a recurring (subscription) price | `validation`; the checkout page does not offer the option while a recurring price is selected |

The cart is out of scope: a cart with a personalisable product checks out as
before, without the option. The text never goes to Stripe (neither line items
nor metadata), application logs, telemetry attributes or analytics events.

### Proof on the snapshot and the order

The checkout snapshot line (`checkout_snapshots.lines`, `OrderLine`) receives
`personalization`:

| Field | Value |
|---|---|
| `text` | the trimmed buyer text |
| `label`, `description`, `inputLabel`, `condition`, `maxLength` | the wording of the product setting at that moment |
| `requestedAt` | server time of the request |
| `conditionAcceptedAt` | server time when a condition existed and was accepted, otherwise `null` |
| `originalText`, `editedAt`, `editedBy` | set only after a staff correction |

A later edit of the product setting does not change a captured line. The
consent capture row of the same request already holds the buyer's IP address
and user agent; the personalisation adds no consent definition. Every path that
creates an order from a checkout copies the snapshot line onto the order line:
the Stripe webhook, free and coupon-claimed orders, staff test-mode purchases
and the simulated purchase.

### Orders

Order list and detail answers, the keyed shop order routes and the
[order change feed](shop-integration.md#follow-order-changes) return
`lines[].personalization`. The orders list in Studio marks such orders with a
**Personalised** chip (derived from the lines; the list adds no separate
field), and the order detail shows a **Personalisation** block under the line
with the seller label, the text, the accepted condition and its time
(Europe/Warsaw) and, after a correction, the original text, the correction time
and the staff user id.

The packing list ends with a `personalization` column, the CSV export carries it just before `cancel_reason`, and
the JSON export adds a `personalization` field: one `<line name>: <text>` per
personalised line, joined with `; `, empty otherwise. CSV cells go through the
same formula guard as every other cell.

### Staff correction

`POST /api/orders/<orderId>/personalization` with `{ productId, text }` needs
`order:write`, the capability of marking an order as shipped. The text is
trimmed and must have 1 to the stored `maxLength` characters. In one
transaction the order row is locked, `originalText` is set on the first
correction only and never overwritten, and `text`, `editedAt` and `editedBy`
(the staff user id) are set. A line without a personalisation is `validation`,
an unknown order `not_found`. The update of the order row produces an order
change feed entry through the existing trigger. The condition and its
acceptance cannot be edited. To edit shipping rather than personalisation, use
[Correct delivery details](#correct-delivery-details).

### Purchase confirmation

The purchase block of the `welcome-sign-in` e-mail shows, after the items, one
paragraph per personalised line with the heading "Personalisation: <line
name>", the text and, when a condition existed, "Condition you accepted:
<condition>"; the Polish labels are the `purchase.personalization` and
`purchase.personalizationCondition` keys of the Polish e-mail dictionary. All values are
escaped like the other e-mail values.

### Erasure

[Member erasure](member-erasure.md) replaces `text` and `originalText` with the
deleted-member label on the member's order lines, on the checkout snapshots
bound to those orders' checkout sessions, and in the purchase confirmation
payloads of queued and sent e-mails to the member, like the delivery name. An
abandoned checkout snapshot is bound to no member and keeps its text.

### Wording

Platform wording around the option gives instructions and data labels only. It
never states a legal rule, such as a return or withdrawal right: such wording
belongs in the seller's `condition`.

## Content security policy for the parcel locker map

Following the owner decision of 2026-11-05, the page injects
`https://geowidget.inpost.pl/inpost-geowidget.js` (with `defer`) and
`https://geowidget.inpost.pl/inpost-geowidget.css` on demand, only when all of
these hold: the workspace has a Geowidget token, the buyer has chosen a parcel
locker option and opened the parcel locker picker, the checkout runs in live
mode (the Stripe test-mode switch is off), and the viewer holds no staff session
(owner or admin) for the workspace.
The page learns the last two from `GET /api/public/payment-config`: `canTest`
is true for a signed-in owner or admin of the workspace, and `testEnabled` for
the session-bound test-mode switch. Owners and admins, who use `/checkout/*`
and `/offer/*?checkout=together` for test-mode purchases, never load the map:
their delivery step uses the typed locker code input instead of the map, with
the hint "The parcel-locker map is available to buyers; enter the locker
code." The InPost mobile number is still required. As defence in
depth the endpoint itself returns `inpostGeowidgetToken: null` with
`inpostGeowidgetWithheld: true` to a staff session, and to an owner or admin
viewing the workspace as a member (impersonation), so the page shows the same
hint without the map.

Following the same decision, the checkout form documents add
`https://geowidget.inpost.pl` to `script-src` and `style-src`:

- `/checkout/<productRef>` and the hosted cart page `/checkout/cart/pay`
  without `status=success`;
- `/offer/<slug>?checkout=together` and `/offer/<slug>?status=cancelled`.

The server middleware (`apps/server/src/app.ts`) and the static hosting headers
(`vercel.json`, compiled into Caddy rules for the Kubernetes edge — see
[Routing](kubernetes.md#routing)) apply the same rule. No `connect-src` change is part of it: each
document keeps its base value, `'self' https:` on `/checkout/*` documents and in
the static hosting headers, and `'self' https://*.sentry.io` on `/offer/*`
server responses. On a server-rendered `/offer/*` form document the map may
therefore fail to reach InPost's API; the buyer then enters the locker code in
the typed input, which the delivery step always offers. On Kubernetes the same
possibility covers the form documents that the Checkout host serves for
`checkout=together` and `status=cancelled`: Node answers them, so they carry the
server's `connect-src` and not the static hosting value. Whether that value
stops the map has not been verified. `img-src` already allows
`https:`. Success documents keep the
analytics policy described in [Security](security.md) and never allow the map
origin. No other document allows it; `vercel.json` (and the generated Kubernetes
Caddy rules) keeps its policy entries
mutually exclusive, so header precedence cannot hand the map origin to a success
document.

The injected script cannot be unloaded, so once the map has been shown, leaving
the form document by an in-app link, programmatic navigation or browser history
step becomes a full document navigation (the same guard as the analytics success
document). The guard stays in place after the buyer closes the picker or
switches to another delivery option, so the map code never runs in sign-in or
signed-in views. The page keeps one such guard however often the picker is
opened. The history entry the open picker adds keeps the same address,
so the back gesture that closes the picker is not a navigation away from the
form document.

Follow-up: a browser check on staging lists the exact origins the map calls;
any `connect-src` change for them needs a separate owner decision.

### Furgonetka points map

Buyers type the pickup-point code. Workspace settings can store a map client,
but the checkout API does not serve its key, checkout does not load the
widget, and neither the server, the Kubernetes Caddy edge, nor Vercel gives it
additional CSP sources.

The map proposal is separate from the provider switch. The bundle evidence
for `https://furgonetka.pl/js/dist/map/map.js` shows a runtime started from a
`blob:` script and tiles rendered by `blob:` workers. An HTTPS script origin
alone is not enough. The proposed checkout-only policy would also allow
`https://fonts.googleapis.com` for styles, `https://fonts.gstatic.com` for
fonts, and `https://api.furgonetka.pl` and `https://c.furgonetka.pl` for
connections on server-rendered `/offer/*` forms. Allowing `blob:` would let
scripts already running on those documents execute generated code. The
proposed load conditions are a configured live key, a buyer opening the
Furgonetka picker in a live checkout, no workspace staff or impersonation
session, and a full document navigation on exit. This is not the shipped
policy.

## CLI

```bash
pnpm --silent run cli --tenant acme tenant settings-set \
  --shipping-rates '[{"id":"locker","label":"Parcel locker","amountCents":1499,"carrier":"inpost","pickupPoint":"inpost_locker","active":true}]' \
  --inpost-geowidget-token '<public token>'
pnpm --silent run cli --tenant acme tenant settings-set \
  --checkout-return-origins 'https://shop.example.test,https://www.shop.example.test'
pnpm --silent run cli --tenant acme product create --title 'Printed holder' \
  --type physical --delivery-method shipping --price-cents 4900
pnpm --silent run cli --tenant acme product update <id> --delivery-method pickup
pnpm --silent run cli --tenant acme checkout session --product <id> \
  --shipping-rate locker --pickup-point WAW01M --shipping-phone "+48 500 000 000"
pnpm --silent run cli --tenant acme checkout session --line <id>:2 --line <other-id>:1 \
  --shipping-rate locker --pickup-point WAW01M --shipping-phone "+48 500 000 000"
pnpm --silent run cli --tenant acme simulate-purchase --email buyer@example.com \
  --product <id> --shipping-rate locker --pickup-point WAW01M --shipping-phone "+48 500 000 000"
pnpm --silent run cli --tenant acme orders list --fulfilment to_pack
pnpm --silent run cli --tenant acme orders packing-list --format csv --out packing-list.csv
pnpm --silent run cli --tenant acme orders packing-list --format csv --mode test
pnpm --silent run cli --tenant acme orders ship <orderId> --carrier inpost --tracking 520000011395200025754311
pnpm --silent run cli --tenant acme orders list --fulfilment shipped
pnpm --silent run cli --tenant acme order delivery <orderId> --phone '+48 500 000 000'
pnpm --silent run cli --tenant acme order delivery <orderId> --line1 'Example Street 2' --postal-code '00-001' --city 'Warsaw'
pnpm --silent run cli --tenant acme tenant shipx-set --slot sandbox \
  --organization-id 1234 --token-env SHIPX_SANDBOX_TOKEN
pnpm --silent run cli --tenant acme tenant shipx-set --slot production \
  --organization-id 5678 --token-stdin < shipx-production-token.txt
pnpm --silent run cli --tenant acme tenant shipx-set \
  --sender '{"name":"Anna Sender","email":"shop@example.com","phone":"500600700","street":"Example Street","buildingNumber":"7","city":"Warsaw","postCode":"00-001"}'
pnpm --silent run cli --tenant acme tenant shipx-set --locker-sending-method parcel_locker --courier-sending-method pop
pnpm --silent run cli --tenant acme tenant shipx-set --slot sandbox --clear-credentials
pnpm --silent run cli --tenant acme tenant shipx
pnpm --silent run cli --tenant acme product update <id> --parcel-template large
pnpm --silent run cli --tenant acme --json order shipx show <orderId>
pnpm --silent run cli --tenant acme --json order shipx refresh <orderId>
pnpm --silent run cli --tenant acme --json order shipx create <orderId>
pnpm --silent run cli --tenant acme --json order shipx create <orderId> --mark-shipped
pnpm --silent run cli --tenant acme --json order shipx create <orderId> --sending-method pop
pnpm --silent run cli --tenant acme order shipx label <orderId> --out label.pdf
pnpm --silent run cli --tenant acme order shipx discard <orderId>
pnpm --silent run cli --tenant acme product update <id> \
  --compliance '{"manufacturerName":"Example Workshop","manufacturerAddress":"Example Street 1, 00-001 Warsaw","manufacturerEmail":"safety@example.com","modelIdentifier":"STAND-1"}' \
  --variant-group printed-stand --variant-label 'Black · ASA'
pnpm --silent run cli --tenant acme product update <id> --personalization-file engraving.json
pnpm --silent run cli --tenant acme product image-upload ./front.png
pnpm --silent run cli --tenant acme product update <id> --images-file images.json
pnpm --silent run cli --tenant acme product update <id> --no-personalization
pnpm --silent run cli --tenant acme checkout session --sales-link <link-id> --product <id> \
  --personalization '<id>:For Ann' --accept-condition
pnpm --silent run cli --tenant acme orders personalization <orderId> <productId> --text 'For Anna'
```

`order delivery` reads the current order and sends expected previous values with
the [delivery corrections](#correct-delivery-details). `--line1`, `--postal-code`
and `--city` must be given together; `--line2` is optional, stays unchanged
when omitted and is cleared with an empty string. If an active shipment already
has an InPost ID, change the receiver in
InPost Manager. If a creation attempt is in progress or unresolved and no ID
exists, refresh the shipment or discard the attempt before correcting the
details. A known canceled label does not block corrections, and saving a
correction does not replace it.

`--shipping-rates` replaces the whole list; an empty string for
`--inpost-geowidget-token` clears the token. `--checkout-return-origins` replaces
the list of shop origins that checkout return and cancel addresses may use
(see [Return and cancel addresses](shop-integration.md#return-and-cancel-addresses));
an empty string clears it. `--storefront-mode` and
`--storefront-external-origin` set the [storefront](settings.md#storefront).
`--pickup-point` needs
`--shipping-rate`. Every InPost rate also requires `--shipping-phone` (a Polish
mobile number, for example `+48 500 000 000`). `checkout session --line <product-id>:<quantity>` posts a
cart; repeat it once per product and leave out `--product` and `--sales-link`
(see [Cart: several products and quantities](shop-integration.md#cart-several-products-and-quantities)).
For an order with a line above one unit, `orders list` shows its product lines
as `2 × Title; Title`; other orders keep the product title. For a manufacturer
outside the EU, `--compliance` adds `"manufacturerOutsideEu":true` with
`responsiblePersonName`, `responsiblePersonAddress` and
`responsiblePersonEmail`. `--compliance null` removes the safety information and
`--clear-variant` removes the variant group and label. `product create|update
--sales-channel sales_links_only` limits a product to sales links (see
[Products sold only through sales links](sales-links.md#products-sold-only-through-sales-links));
`--sales-channel any` lifts the limit. `product create|update
--personalization-file <path>` sets the [personalisation](#personalisation)
from a JSON file (`{ "label", "description", "inputLabel", "maxLength",
"condition" }`, validated before the request) and `--no-personalization`
removes it; the two flags exclude each other. `product image-upload <file>`
uploads a gallery photo and prints its URL; `product create|update
--images-file <path>` sets the ordered [gallery](products.md#gallery) from a
JSON array of `{ "url", "alt" }` objects (`-` reads stdin, `[]` removes every
photo). `checkout session` and
`simulate-purchase` take a repeatable `--personalization <product-id>:<text>`
(the text is everything after the first colon) and `--accept-condition`, which
accepts the condition of every entry; `checkout session --line` refuses
`--personalization`. `orders personalization <orderId> <productId> --text
<text>` corrects the text of an order line. `order` is an alias of
`orders`. `tenant shipx-set --slot <sandbox|production>` names the connection
that `--organization-id`, `--token-env`, `--token-stdin` and
`--clear-credentials` change, and is required with them; the other connection
stays as it is. The token is read from the named environment variable or from
stdin, never from a flag, so it does not reach the shell history.
`--sender` needs no slot, and `--sender null` removes the sender so InPost uses
the organization data. Both `tenant shipx-set` and
`shop integrations shipx configure` accept
`--locker-sending-method <parcel_locker|pop|dispatch_order>` and
`--courier-sending-method <pop|dispatch_order>` without a slot; the key command
requires `shop:integrations:write` on a direct-mode key. `tenant shipx` prints both methods, the
sender and both connections with masked credentials.

## Stock

Stock tracking is optional per product. A product without a `product_stock`
row is untracked and sells without a limit, which keeps the behaviour of every
existing product. Staff enable tracking in Studio ("Track stock" in the Stock
section of a physical product's editor or create page) or with
`together product stock enable <productId> --on-hand N [--threshold N]`. The
API accepts tracking for any product type; Studio shows the section only for
physical products. Tracking cannot be switched off once enabled; the count is
corrected with an adjustment. Counts are capped at 1,000,000 pieces. An
adjustment may lower `on_hand` below the pieces reserved by open checkouts (for
example damaged goods); a later commit of a live hold then records `oversold`
and alerts, while a late payment that no longer fits cancels the order (see
Payment and expiry).

### Model

- `product_stock` is the projection: `on_hand`, `reserved`, an optional
  `low_stock_threshold`, and `low_stock_notified_at` and `sold_out_notified_at`
  for alert deduplication.
  Available pieces are `on_hand - reserved`, never below zero.
- `stock_reservations` holds one row per tracked product of a checkout snapshot
  (`active`, `committed` or `released`) with its `expires_at`. The pair
  `(tenant_id, checkout_snapshot_id, product_id)` is unique.
- `stock_events` is append-only. `quantity` is the signed change of the type:
  `tracking_enabled` (initial `on_hand`), `adjusted` and `returned` (change of
  `on_hand`), `reserved` and `released` (change of `reserved`), `committed` and
  `committed_late` (change of `on_hand` actually applied), and `oversold` (the
  pieces sold beyond `on_hand`, not applied). Events carry `reference` with the
  checkout snapshot, order, reservation and reason where they apply.

### Checkout

1. `validateCheckoutSelection` (`validateCartSelection` for a cart) reads the
   stock of the selected products and returns `sold_out` early when any tracked
   product has fewer available pieces than requested (the line quantity of a
   cart, one per product otherwise). This read is advisory only.
2. After the checkout snapshot is captured and before the Stripe session is
   created, `StockRepository.reserve` reserves the quantity of every tracked
   product line of the snapshot (a line without a quantity counts as one piece;
   only a cart request sets a quantity, at most 10 per physical line while this
   hold applies) in one transaction,
   updating products in product-id order so concurrent multi-product
   reservations cannot deadlock. Repeated products in one call are merged into
   one reservation of the summed quantity. The conditional update is the only
   authority:

   ```sql
   update "product_stock" set "reserved" = "product_stock"."reserved" + $1, "updated_at" = $2
   where (("product_stock"."tenant_id" = $3 and "product_stock"."product_id" = $4)
     and "product_stock"."on_hand" - "product_stock"."reserved" >= $5)
   returning "product_id"
   ```

   No updated row for a tracked product rolls the whole reservation back and
   the checkout fails with `sold_out` (HTTP 409, CLI exit code 26) naming the
   product title.
3. With at least one tracked product the Stripe session expires after 31
   minutes (passed as `expires_at`; one minute above the Stripe minimum of 30,
   so the clock read and the request time never take it below the minimum) and
   the reservation after 36 minutes. Untracked-only checkouts keep the Stripe
   default, except a per-unit coupon checkout, which expires at the coupon's
   one-hour redemption deadline (see [Payments](payments.md)). A per-unit
   coupon checkout that holds stock expires at the earlier of the two
   deadlines, normally the 31-minute stock expiry.
4. A failed Stripe session creation, a failure to record the direct handoff
   snapshot, or any other checkout failure after the reservation releases it
   immediately, also when expiring the Stripe session fails as well. A cleanup
   step that fails (expiring the session or releasing the hold) is logged, and
   the checkout fails with the original error.
5. Free and fully discounted checkouts keep the reservation and fulfil at once;
   the fulfilment commits it.
6. Staff test checkouts never reserve or commit live stock. The simulated
   provider reserves and commits like a live checkout, after recording the
   order, and sends the same low-stock e-mail.

The shipping line of a shipped checkout is never a product for stock purposes:
reservation and commit cover product lines only. The sold-out check in step 1
runs before the delivery selection is validated, so a sold-out product fails
with `sold_out` (not `shipping_required`) before anything is written.

### Payment and expiry

The paid branch of `checkout.session.completed` and
`checkout.session.async_payment_succeeded` commits stock inside the payment
transaction that records the order:

- an `active` reservation becomes `committed`: `on_hand` and `reserved` both
  drop by the reserved quantity;
- a `committed` reservation is left unchanged, so webhook retries are safe;
- a `released` reservation (the session outlived the sweep) becomes
  `committed` with a `committed_late` event and `on_hand` drops by the
  reserved quantity;
- a tracked product of the snapshot without any reservation (orders started
  before tracking) is committed late by the quantity of its snapshot line,
  recorded as a `committed` reservation of that quantity;
- an order without a checkout snapshot is committed late once: a retry finds
  the earlier commit event of that order and changes nothing;
- when `on_hand` would go below zero for a line held by the snapshot's own
  `active` reservation it is clamped at zero, an `oversold` event is appended,
  a warning is logged and the low-stock e-mail carries the oversold flag.

Before any of this, still inside the payment transaction and before the buyer
is enrolled, `StockRepository.lockForCommit` locks the snapshot's reservations
and the stock rows in product-id order and checks every tracked line that is
not covered by the snapshot's own `active` or `committed` reservation (a
`released` reservation, a line without one, an order without a snapshot)
against `on_hand - reserved`. The locks stay held until the payment transaction
ends, so two payments for the last piece are serialized. When any line is
short the whole order is cancelled and nothing is decremented:

- the order is recorded as `paid` with `cancel_reason = 'out_of_stock'`
  (the money arrived) and without a fulfilment status, so it never reaches the
  packing list or a ShipX shipment;
- every reservation of the snapshot that is still `active` (a line that fitted
  while another did not) is released with reason `out_of_stock`, so the public
  available count shows those pieces again at once instead of after the hold
  expires;
- the buyer becomes a member because the order needs one, but no product is
  granted, no purchase or welcome e-mail is queued, no automatic invoice job is
  queued and the order is never eligible for Meta conversions;
- one `order_refund_jobs` row is inserted in the same transaction (`pending`,
  the full paid amount, base idempotency key `oos-refund-<orderId>`, unique per
  order); an order paid with zero gets no job;
- staff get the `order-out-of-stock` e-mail (support address, or every staff
  member in their language) with the short products, the amount being refunded
  (or that nothing was charged, for an order paid with zero) and a Studio link
  to the order;
- the buyer gets the `order-sold-out-refund` e-mail (see Buyer communication
  below), queued in the same transaction.

A later event for a checkout session whose order is already cancelled changes
nothing. Recurring prices keep the commit above.

#### Automatic refund of a cancelled order

`dispatchOrderRefundJobs` runs on the existing minute tick (the
`/api/internal/dispatch-email` cron route and the Node ticker, which is
disabled in the packaged Kubernetes app where
`NODE_BACKGROUND_TICKERS_ENABLED=false`) after e-mail
dispatch has finished and before the Meta CAPI dispatch, so a slow or failing
refund run never holds e-mail back, and is also started right after a webhook
queues a refund job; a failing kick or tick is logged and never fails the
webhook response, the e-mail dispatch or the Meta CAPI dispatch. It handles at
most 25 due jobs per run (one on the cron tick, see below) and claims a job only
when the worst case of that job still ends before the run's deadline; jobs it
did not claim stay due for the next tick. When a run stops with due jobs left,
whether the job cap or the deadline stopped it, it logs one warning naming the
reason and their number (`[order-refund] run stopped by <cap|deadline>, <n> due
refund jobs left for the next run`); a run that leaves no due job logs nothing. The minute tick sets the deadline 45 seconds after the tick request
started, so the notification fan-out, the stock sweep and the e-mail dispatch
that run first use part of it; a run started any other way (the kick after a
webhook, the Node ticker) gets 30 seconds from its own start.

The worst case of a job: a job makes at most two Stripe calls (the refund list
and the create call, or one refund list for a status read) while the payment
has at most 100 refunds. A longer refund list is read page by page (100
refunds a page, at most 10 pages), one more call per page, and never past a
deadline: the job's deadline is the run's deadline, and on the cron tick at
most 21 seconds after the job was claimed. The first page is read at once (claiming
the job already made room for it); the list stops before any further page that
could not end by that deadline less the worst case of the create call (a status
read keeps no time for one), so the job still ends by its deadline. A list cut
short this way, or longer than 1,000 refunds, counts as a list that could not
be read (a temporary failure, retried on the schedule below), never as Stripe
refusing the refund, for sold-out and staff refunds alike (decision D-Q3'): no
refund is created, reopened or settled from it. On the cron tick this leaves a
payment with more than 100 refunds to be refunded by the kick after a webhook,
the kick after a staff refund request or the Node ticker (disabled in the
packaged Kubernetes app where `NODE_BACKGROUND_TICKERS_ENABLED=false`), whose
30-second runs leave room for more pages. A staff refund of a payment whose refunds no run can
read in full ends when its retries end: `unconfirmed` with the staff alert when
a create call may have reached Stripe, otherwise `failed` with nothing refunded;
it never pays twice. Every refund call has a 5-second
timeout and no network retry (the SDK's per-request `timeout` and
`maxNetworkRetries: 0`). stripe-node still repeats a request once when its
connection was reset (`ECONNRESET` or `EPIPE`), after a 0.5-second pause, so a
call takes at most 2 × 5 s + 0.5 s = 10.5 s and a job at most 2 × 10.5 s =
21 s. The Meta CAPI dispatch that follows on the cron tick has its own
20-second budget (it starts a Meta request only while its 5-second timeout fits
in it). Two refund jobs (2 × 21 s = 42 s) plus that budget would already
outlast the 60-second function limit, and a refund backlog that kept every tick
busy until the 45-second deadline would leave Meta CAPI no time on any tick, so
the cron tick claims at most one refund job: with the fan-out, the stock sweep
and the e-mail dispatch taking t seconds, the refunds end by t + 21 s and Meta
CAPI by t + 41 s, inside the 60 seconds while t stays under 19 seconds. A job
is still claimed only when its worst case ends by the 45-second deadline (at
most 24 seconds after the tick started); when the work before the refunds
takes longer, the tick claims no refund job. Further due jobs wait for the next
minute or are taken by the kick after a webhook (up to 25 jobs in 30 seconds).
The Node ticker (disabled in the packaged Kubernetes app where
`NODE_BACKGROUND_TICKERS_ENABLED=false`) has no function limit and keeps the
25-job cap. Network retries
stay at 0 because any further SDK retry may wait for a `Retry-After` of up to
60 seconds. On Node the SDK's timeout restarts at each
stage of a request (connecting, sending, waiting for the answer), so a call
that is slow at every stage can outlast its 5 seconds; the arithmetic counts
one timeout per request. A refund request that gets no answer has an unknown
outcome and is retried with the same key. Each job is claimed with `FOR UPDATE SKIP LOCKED`
and a conditional update (`pending` becomes `running` with a 10-minute lease and
one more attempt), so two runs never work on the same job; a `running` job
whose lease expired goes back to `pending` and is retried with the same key.

For each claimed job the dispatcher reads the order of that workspace again:

- it lists the payment intent's refunds (`GET /v1/refunds`, covered by the
  Charges and Refunds permission). A listed refund whose metadata names this
  order (`orderId`) and the job's reason (`reason`) was issued by the job
  itself, for example by a call whose answer never arrived; every other listed
  refund was made outside the job, such as by hand in the Stripe Dashboard;
- it adds up every listed refund that is not `failed` or `canceled`. The
  refund list decides, not the order status. When that sum covers the job's
  amount, no refund call is made: the job ends as `skipped_refunded` only when
  refunds with the status `succeeded` cover the whole amount and none of them
  is the job's own; when the job's own refund is among them it takes that
  refund over (stores its Stripe id and status) and becomes `succeeded`, or
  `submitted` while any refund it relies on is still `pending` or
  `requires_action`. A job that relies on such a refund made outside the job
  becomes `submitted` without a Stripe refund id of its own and is watched by
  the status reads below like its own refund. A job's own refund that is
  `failed` or `canceled` ends the job as `failed` with a staff alert;
- when the sum falls short, it refunds the remainder through `POST /v1/refunds`
  with the payment intent, the workspace's restricted key in the order's mode
  and the job's current idempotency key, stores the Stripe refund id and status
  and marks the job `succeeded` (or `submitted` while Stripe reports that
  refund, or a refund made outside the job that the job relies on, as pending).
  When staff refunded part of the payment by hand, or a hand refund failed
  later, only the remainder is refunded. When the job's own refund is already
  listed but no longer covers the remainder (a hand refund failed after it was
  made), the remainder is refunded under the next key generation. A list call
  that fails is settled like a failed refund call (retried, blocked, or
  `failed` with a staff alert), also for an order already `refunded`. The
  existing `charge.refunded` handler marks the order `refunded`;
- a temporary Stripe failure or a short available balance is retried 1 min,
  5 min, 30 min, 2 h and 6 h later, then every 12 h until seven days after the
  job was queued; the job then ends as `failed`. The delay follows the number
  of consecutive temporary failures (`transient_failure_streak`), not the
  number of attempts: any other outcome, such as a missing permission, resets
  it, so the first temporary failure after hourly permission refusals is
  retried a minute later;
- a charge Stripe reports as already refunded (`charge_already_refunded`) is
  watched like a job that relies on a refund made outside the job: it becomes
  `submitted` and the status reads decide from the refund list; a missing
  payment intent, a refund Stripe rejects for good or an order that is
  not cancelled ends as `failed` at once;
- a key without the Charges and Refunds (write) permission moves the job to
  `blocked_permission` and retries it every hour for 72 hours from the first
  refusal; adding the permission in the Stripe Dashboard lets the next hourly
  attempt pay the refund. After 72 hours the job ends as `failed`, except when
  the order is already `refunded` (a `charge.refunded` reported a full refund
  made outside the platform) and the key either may not list the payment's
  refunds or the list shows no failed or canceled refund that would explain
  the shortfall: the job then ends as `unconfirmed` with the `unconfirmed`
  alert, because the platform cannot tell whether that refund succeeded and
  staff check it in the Stripe Dashboard. When the list shows that the hand
  refund failed, the job ends as `failed` as usual. The time of the first refusal
  (`permission_blocked_at`) is kept until a refund is issued, so a refusal
  after a temporary failure neither restarts the 72 hours nor sends a second
  alert.

Idempotency keys: the job keeps a key generation, starting at 0. Generation 0
sends `oos-refund-<orderId>`, generation n sends `oos-refund-<orderId>-<n>`.
Stripe saves the first response under a key once the endpoint starts executing,
errors included, and keeps keys for at least 24 hours, so resending a key after
an error answer only replays that error. The dispatcher therefore keeps the
same key only when the outcome of the last call is unknown: no HTTP answer
(timeout, connection error, an aborted request or a lease that expired while a
call was running) or a `409 idempotency_key_in_use`, which means the first
request with that key is still executing. After any other error answer the
next attempt uses the next generation. A second refund cannot follow: every
attempt first lists the payment's refunds, takes over one the job issued under
any key generation and subtracts the others, and Stripe never refunds more than
the charge (`charge_already_refunded` makes the job watch the refund list). The
same key is never sent with a different amount: a refund call that is retried
with the same key is preceded by a refund list, and when that list shows the
job's own refund from the unanswered call, or a status read sends the job back
to refund the remainder, the next key generation is used. Should Stripe still
answer an `idempotency_error` (the key was sent before with other parameters,
for example after a crash between the refund call and saving its result while
a hand refund changed the remainder), the job is not failed: it stays
`pending`, moves to the next key generation and tries again at once, after a
fresh refund list.

Staff get the `order-refund-alert` e-mail (support address, or every staff
member in their language) on the first failed attempt, on the first missing
permission (add the permission; waiting refunds are paid by the next hourly
attempt), when a job ends as `failed` (a separate message when the permission
was still missing after 72 hours), when a refund fails after it was issued and
when a refund ends `unconfirmed`. The alert rows are written to the e-mail
outbox in the same database transaction that saves the job's new state, under
the outbox id `order-refund-alert:<jobId>:<alert>:<attempt>:<recipient index>`.
When the staff lookup or the outbox write fails, nothing of that settlement is
saved: the job keeps its previous state, is due again a minute later and the
Stripe call or status read is repeated with the same idempotency key, so the
state change and its alert are saved together on a later tick. Studio shows
the job state, attempts, next attempt, Stripe refund and last error on the
order page. A `failed` job is resolved by refunding the payment by hand in the
Stripe Dashboard (the order then becomes `refunded`). Requeueing a failed job
from Studio is not available yet.

When `charge.refunded` reports a full refund of a cancelled order, the same
payment transaction marks the order `refunded`, moves a `failed` job to
`resolved_externally`, and makes a `pending` job and a `blocked_permission` job
without a Stripe refund of its own due at once (their next attempt time
becomes now, their status stays) and starts the dispatcher, whose refund list
then decides: a hand refund that already `succeeded` ends the job as
`skipped_refunded`, one still `pending` makes the job watch it (and reopen it
should that refund fail), and the job's own refund is taken over. The event
itself never ends a `pending` or `blocked_permission` job, because a hand
refund it reports may still be pending when the event fires and fail later; a
key that may list refunds but not create them still settles the job from the
list. A `failed` job is resolved because the dispatcher never picks a failed
job again either, so without this the order page in Studio would keep showing
the failed refund after staff refunded the payment by hand. Every other job is
left as it is: a `submitted` or `succeeded` job keeps its scheduled status
reads, a `running` job keeps its lease, and a `blocked_permission` job that
already holds a Stripe refund of its own is settled by its next hourly
attempt, whose refund list tells the job's own refund (taken over and tracked)
from one made by hand (subtracted from the amount to refund). A refund or
dispute of a cancelled order revokes no access, because the cancelled order
granted none.

A cancelled order never counts as a purchase: it keeps no access when another
order for the same product is refunded, is not listed under My products, is
not reported by order reconciliation as a paid order missing its grant, is
never the order a download copy is attributed to, is left out of the Studio
30-day revenue summary from the moment it is cancelled, cannot be invoiced by
hand (requesting or sending an invoice is refused with a `conflict` error), and
its physical lines cannot be handed over at pickup (the verification page shows
the cancellation and no issue button).

Stripe does not send `refund.failed` to the platform (the event is not
subscribed), so the dispatcher reads the payment's refunds again 24 hours and
7 days after the job issued its refund or started relying on a refund made
outside the job. Each read lists every refund of the payment intent, not only
the job's own:

- the job's own refund reported as `failed` or `canceled` marks the job
  `failed` and alerts staff to return the money another way;
- when a refund made outside the job failed or was canceled and the refunds
  that are not `failed` or `canceled` no longer cover the job's amount, the
  job goes back to `pending`, due at once, and refunds the remainder under the
  next key generation (a new 24-hour and 7-day read schedule follows);
- when refunds with the status `succeeded` cover the amount, the job is
  `succeeded` (with its own refund) or ends as `skipped_refunded` (refunds made
  outside the job only);
- a refund the job relies on that is still `pending` or `requires_action` at
  the 7-day read, and refund lists that keep failing (retried hourly) until
  8 days after the job issued or observed the refund, end the job as
  `unconfirmed`: staff get an alert to check the refunds in the Stripe
  Dashboard and return the money another way if one failed, and the
  dispatcher stops reading them.

#### Buyer communication for a cancelled order

The buyer's `order-sold-out-refund` e-mail is queued with the order in the
payment transaction under the outbox id
`order-sold-out-refund:<workspaceId>:<orderId>`, so it is sent once per
cancelled order: a repeated or later event for the same session queues nothing
new. It goes to the member's address in the member's language, then the
checkout language, then the workspace default (English or Polish), with the
workspace branding. It says the whole order was cancelled because the goods
sold out before the payment completed, lists the sold-out products and says a
full refund of the paid amount was started automatically, with the usual
timing by payment method from Stripe's documentation: a card refund made soon
after the payment usually shows as a reversal, otherwise as a separate credit
after about 5-10 business days; BLIK about 120 minutes; Przelewy24 a separate
transfer within 3 business days; other methods depend on the provider. An order
paid with zero says nothing was charged instead.

`GET /api/public/checkout/session-status` returns
`{ "status": "cancelled", "charged": true }` for such an order, whether it is
still `paid` or already `refunded`, without the purchase analytics payload and
without the Meta conversion consent payload; `charged` is `false` for an order
paid with zero. The hosted success page (`status=success`) then stops polling
and shows the sold-out message without the sign-in button, saying that the
refund was started, or that nothing was charged when `charged` is `false`, with
a "Back to shop" link to the workspace home (a full document navigation) and,
when the workspace has a support address, a "Contact the seller" link; it
sends no purchase event. The
document keeps its script policy: the analytics libraries may still load as on
any success return, and the full-navigation exit rule is unchanged.

Studio shows a "Cancelled: sold out" badge, with the state of the automatic
refund job, in the order list (status column) and on the order page.

`checkout.session.expired` is not handled. The expiry sweep
`releaseExpiredStockReservations` runs on the existing minute tick (the
`/api/internal/dispatch-email` cron route and the Node ticker, which is
disabled in the packaged Kubernetes app where
`NODE_BACKGROUND_TICKERS_ENABLED=false`) before e-mail
dispatch. It releases at most 100 expired `active` reservations per run, oldest
first, each in its own transaction, and logs one line when it released any. A
failing sweep is logged and never stops that tick's e-mail dispatch.

Refunds never change stock, except a full staff refund with stock return (see
Staff refunds below). Staff put goods back with an adjustment whose
reason is `returned` (recorded as a `returned` event).

#### Staff refunds

An owner or admin can refund a paid order from Studio or the CLI, in full or in
part, through the workspace's own Stripe key of the order's mode. The refund
runs through the same dispatcher, idempotency keys, retries, permission
handling, staff alerts and status reads as the sold-out refund above; there is
no second refund path. Staff refunds are stored in their own table,
`order_staff_refunds`, which the previous release never reads, so a rollback
cannot stop the sold-out refunds; staff refunds waiting to reach Stripe then
wait until the release is back.

An order can be refunded by staff when it is `paid` or `partially_refunded`,
was paid through Stripe with a payment intent, was paid more than zero, was not
cancelled because its goods sold out (its own job refunds it) and something is
left to refund. Anything else is refused with `conflict` or
`validation` and a sentence naming the reason. The refundable remainder is the
paid amount minus the larger of the refunds Stripe lists for the payment (not
`failed` or `canceled`) and the staff refunds the platform recorded that may
still move money; when Stripe's list cannot be read, the platform's records
decide and the preview says so, and Stripe still refuses anything above the
charge. An order marked `refunded` is never refunded from Studio or the CLI
(decision D-Q4'): it was refunded in full, refunded outside the platform or
disputed, and the refusal says so. When a full staff refund fails at Stripe
after `charge.refunded` marked the order refunded, the staff alert tells staff
to refund the payment in the Stripe Dashboard.

- **Every staff refund issues exactly its stored amount, once.** Its own
  Stripe refund is the one whose metadata `refundJobId` names the staff refund,
  or whose id was stored. A staff refund never re-derives its amount from other
  refunds, never pays another refund's shortfall and never reopens because
  another refund failed; a staff refund that fails alerts staff about its own
  amount.
- **Full refund** (no amount): the remainder computed under the order lock when
  it is requested, stored as a remainder refund (`kind = remainder`, which
  offers the stock and packing choices below). The request names the remainder
  staff confirmed in `expectedAmountCents`; when the remainder changed since
  (another refund failed, was issued or was made in the Stripe Dashboard), the
  request is refused with `conflict`, a message naming the current remainder
  and `details.remainderCents`, and nothing is stored. A dashboard refund made
  after the request that leaves less on the charge than the stored amount makes
  Stripe refuse the refund: it ends `failed`, nothing is refunded, no buyer
  e-mail is sent and the staff alert names the stored amount and says nothing
  was refunded. A dashboard refund that fails after a staff refund was
  paid is not paid again by the platform.
- **Partial refund** (any typed amount, also one equal to the remainder):
  stored as an amount refund; `expectedAmountCents` may be left out or must
  equal the amount. Partial refunds may follow each other.
- **Remainder seen**: every new request names the remainder staff saw in
  `expectedRemainderCents` (a full refund may name it in `expectedAmountCents`
  alone; when it sends both they must be equal). Under the order lock a request
  whose remainder differs is refused with `conflict`, a message naming the
  current remainder and `details.remainderCents`, and nothing is stored, so a
  typed amount that a dashboard refund made after the preview turned into the
  whole remainder never ends access or a subscription without staff seeing it.
  Studio reloads the preview; the CLI sends the remainder its operator
  confirmed with `--remainder`, never one it read itself, and prints the new
  preview. A request without
  the field is refused with `validation`, except a replay of a stored refund by
  its request key.
- **Already refunded**: when Stripe answers that the charge is already refunded
  (dashboard refunds cover it), the staff refund has no refund of its own and
  keeps watching. Once dashboard refunds that have succeeded cover the whole
  charge it ends `skipped_refunded`; while such a dashboard refund is still
  pending it keeps watching, and it issues its own amount if that refund fails,
  waiting an hour at a time while another staff refund of the order is waiting
  to reach Stripe.
- **Unknown outcomes**: before every create call the dispatcher saves, under
  the job's lease, that a create attempt is under way
  (`create_outcome_unknown`) together with the key generation it uses; a worker
  lost after Stripe accepted the refund therefore leaves the attempt recorded,
  and a dispatcher that lost the lease sends no request. A staff refund whose
  create call got no answer, a `409 idempotency_key_in_use` or a Stripe server
  error (`5xx`) keeps its key generation, so the next attempt either replays
  the refund Stripe made or makes it once; that attempt lists the payment's
  refunds first and takes over its own by `refundJobId`. The record is cleared
  only when its own Stripe refund is seen (in a list or returned by the create
  call) or when a list that shows none was followed by a create call Stripe
  answered with a refusal. While it is set, no failed refund list (not found,
  missing permission or any other answer) counts as Stripe refusing the refund:
  the read is retried, and a refund whose retries end while its refunds cannot
  be read ends `unconfirmed` with the `unconfirmed` alert, never `failed`, and
  still counts against the remainder and in the refunded totals. Sold-out jobs
  record no attempt and move to the next key generation after a server error,
  as before.
- **One at a time**: at most one staff refund of an order may wait to reach
  Stripe (`pending`, `running`, `blocked_permission`); a second one is refused
  with `conflict` until the first is accepted or failed. Every request carries
  a `requestKey`: the same key for the same order returns the existing refund
  when the amount and choices match, and `conflict` otherwise, so a double
  click or a retried request never refunds twice.
- **Packing and label state**: the preview names whether the order is on the
  packing list and whether it has a shipment or bought label, and the request
  sends that state back in `expectedShipmentState`
  (`{ onPackingList, hasShipmentOrLabel }`). When the state read under the
  order lock differs (a label was bought or the order was packed after the
  preview), the request is refused with `conflict`, a message asking to check
  the refund again and `details.shipmentState` naming the current state, and
  nothing is stored or moved. Studio reloads the preview with its new choices
  and defaults and the CLI sends the state of the preview it just read. A
  request without the field (an older CLI) is not checked.
- **Stock and packing**: a full refund of an order that is `to_pack` without a
  shipment or label returns its committed stock (a `returned` stock event per
  product with `reference = { orderId, reason: "staff_refund" }`) and takes the
  order off the packing list by default; staff may untick either. Goods
  returned to stock cannot stay on the packing list: returning stock while
  keeping a `to_pack` order on the list is refused with `validation` (only an
  otherwise eligible order can be put back later with Ship anyway, which takes
  the stock back; not direct DPD). With a
  shipment or bought label, stock return defaults to off and the label is not
  cancelled; any carrier shipment row of the order counts as a bought label,
  also a claim the carrier has not been called for yet (an attempt that failed
  or was given up is deleted). The carrier claim and the refund serialise on the
  order row: the InPost create use-case takes its claim only after re-reading the
  order under `SELECT … FOR UPDATE` and refuses with `conflict` before any
  carrier call when the order is no longer `to_pack` (a staff refund took it off
  the packing list), and a refund that runs after the claim sees the claim. A
  `shipped` order is never moved. A typed amount that covers the
  whole remainder when it is requested gets the same stock and packing choices
  and defaults; any smaller amount changes no stock, packing or access, and
  asking for either change with it is refused. Both
  choices apply when the refund is requested; a refund that later fails leaves
  them as chosen and the staff alert says so. "Ship anyway"
  (`POST /api/orders/:orderId/packing-list`, `order ship-anyway`) puts an
  otherwise eligible order without fulfilment status back to `to_pack` and, in
  the same transaction, takes back out of stock the units a staff refund returned (an `adjusted`
  stock event with `reference = { orderId, reason: "staff_refund_ship_anyway" }`),
  once. A stored shipping carrier or pickup-point provider of `dpd` returns
  `400 validation` before changing packing or stock; an ordinary refund is
  unaffected (see the note after the routes below). It takes back only units
  on hand that no other checkout has reserved (`on_hand - reserved`); when
  fewer are free than it must take back, it is refused with `conflict` naming
  the products, and staff adjust the stock first.
- **Full refund made outside Together**: when the signed `charge.refunded`
  event shows full coverage, the platform takes an eligible order off the
  packing list. Before opening the fulfilment transaction it lists all refund
  pages for the charge on the Stripe account that sent the event. Committed
  stock returns only if every refund succeeded, refund IDs are unique, and the
  total matches the refunded amount of the full charge. Stripe webhooks do not
  need to include an expanded refund list. An API error or an incomplete list
  leaves success unconfirmed.
  Units already handed over never return automatically. When a pickup is
  recorded, each returnable stock commitment must match its product line.
  Untracked lines have no stock to return, and digital lines have no pickup
  quantities. If a commitment cannot be matched, the order stays on the
  packing list and no stock is returned. If refund success is unconfirmed, the
  order is taken off the list but no stock is returned. Both outcomes send
  staff a review email. A Furgonetka claim that has been released or reached
  its lease expiration can be discarded in the same transaction, with an
  audit event, only if there is no evidence of an attempted shipment. When
  a label was bought, there is an active claim, or a shipment was attempted
  or already exists, the order stays on the list, no stock is returned, and
  the email tells staff not to pack before reviewing the order. Later events
  do not restock an order already taken off the list.
  A refund that later fails does not restore the order's payment status or add
  it back to the list. Studio does not show **Ship anyway** for an external
  refund alone; after checking Stripe, staff can use `order ship-anyway` or
  `POST /api/orders/:orderId/packing-list` only for an otherwise eligible
  order. The same stored shipping carrier or pickup-point provider of `dpd`
  returns `400 validation` before changing packing or stock, with no separate
  exception after an external-only refund. This takes back only the units the
  platform automatically returned.
  Existing shipments, bought labels and recorded staff packing decisions are
  preserved. A partial staff refund with no packing choice and a cancelled
  label do not block removal. For older requests without a recorded choice
  flag, a failed amount smaller than the original total does not block
  removal unless staff already changed stock or packing. If the carrier is
  still creating a shipment, Stripe is asked to retry. An expired attempt
  that never called the carrier does not block removal. Cancelled orders,
  partial external refunds and events without proof of full coverage do not
  change fulfilment. Test-mode refunds never consult or change live stock.
  Stock returns use the `staff_refund` ledger reason so a rolled-back version
  can still take them back, with `providerEventId` identifying external refund returns.
- **Access and subscriptions**: the existing `charge.refunded` handler marks a
  fully refunded order `refunded` and revokes the grants of its products unless
  another purchase keeps them; a partial refund changes no grant. When the
  order is the latest invoice of a subscription that is still running (its most
  recently created order; settling an earlier failed invoice later does not make
  that order the latest, see [Payments](payments.md)), the
  handler also cancels that subscription at Stripe; the preview says so
  (`cancelsSubscription`) and the dialog and the CLI preview name it for a full
  refund. When the recurring order is not the latest one, or has no invoice
  id, a full refund does not cancel the subscription. The preview warns that
  Stripe may still collect subscription payments, including an unpaid invoice
  (`leavesSubscriptionRunning`). The dialog and CLI say: "To stop future
  renewals, cancel the subscription in the Stripe Dashboard. Check unpaid
  invoices too." For a verified subscription effect and an order granting
  access, the dialog says: "Whether the customer keeps access depends on the
  subscription's latest payment." The CLI makes the scope explicit: "After a
  full refund, access may end or continue, depending on the subscription's
  latest payment." An unchecked subscription or order status instead says
  "Check access after the refund." The whole-remainder information box uses
  that same instruction when the status is unchecked, keeping its stock and
  packing guidance unchanged. It does not attribute access to the latest
  payment when a mode mismatch can make the webhook ignore the event.

  Access after the full-refund webhook follows these existing rules, not the
  preview flag. "Latest" means the most recently created order, not the most
  recently settled invoice. Each row assumes no other purchase keeps access:

  | Latest subscription order after the refund | Access |
  | --- | --- |
  | Another order is `paid` or `partially_refunded`, in the same payment mode, and the subscription's paid period has not ended | Existing access stays, including when that latest order has no invoice id |
  | Latest order is failed, pending or refunded | Access is revoked, even while the subscription keeps running |
  | The refunded order is itself the latest and has no invoice id | The handler does not cancel the subscription, but marks that order refunded and revokes access |
  | No latest order exists, or the paid period has ended | Access is revoked |

  Another access-retaining one-time purchase or a qualifying paid subscription
  can keep access. A canceled subscription can still keep access when another
  same-mode order is paid or partially refunded and its paid period has not
  ended: the access-retention check does not require an active subscription.
  A partial refund does not change grants. A subscription
  stored in the other payment mode, or a latest order in the other mode, can
  make the webhook ignore the adjustment before it changes the order or access;
  the preview does not promise a result for that mismatch.

  For a verified subscription effect, the warning is suppressed for an
  `active` subscription set to cancel at
  period end, which will not renew, but not for `past_due` with the same flag:
  the open invoice may still be collected before cancellation. Stripe's public
  [cancellation documentation](https://docs.stripe.com/billing/subscriptions/cancel#handle-invoice-items-when-canceling-subscriptions)
  says: "When you cancel a subscription, all `open` and `draft` invoices for
  that subscription have their `auto_advance` property set to `false`."
  It distinguishes scheduling with `cancel_at_period_end` from cancellation:
  "Sent when a subscription is canceled. The cancellation can result from a
  direct call to delete the subscription or when a subscription with
  `cancel_at_period_end: true` reaches the end of its billing period."
  It does not say scheduling alone stops retries of an already-open invoice.
  The warning therefore names possible payment collection, not renewal.

  If the recurring order has a subscription id but the platform cannot check
  it (missing local readers, an unknown subscription, a subscription stored in
  the other mode, or a latest order in the other mode), the preview returns
  `subscriptionUnverified: true`. New clients prioritize that flag over the
  legacy running-subscription flag. The dialog and CLI say: "The subscription
  could not be checked and may keep running." They show only that subscription
  warning and use "Check access after the refund" for access, together with the
  Dashboard guidance. The dialog and CLI also say "Check the order status
  after the refund", rather than promising a change to Refunded (or Partially
  refunded). This covers the full refund and a partial amount covering the
  whole remainder, as well as a smaller amount when the preview is unchecked.
  The additive `orderStatusUnverified` flag preserves that status caution when
  a known same-mode subscription is canceled but the latest order has another
  mode. That case does not claim the subscription may keep running; staff are
  told to check access because the webhook may ignore the adjustment. Both new
  fields default to false for older responses; this check adds no provider
  request.

  For mixed server/client versions, a known same-mode non-canceled subscription
  with an other-mode latest order keeps `leavesSubscriptionRunning` true unless
  it is set to cancel at period end, alongside both unverified flags. This
  preserves the warning understood by older clients. New clients still show
  only the unchecked warning and access instruction. `cancelsSubscription`
  remains false for unchecked effects; no new cancellation promise is added.
  Other branches preserve the old fields or add caution: a verified `past_due`
  subscription set to cancel at period end still warns about an open invoice.
  No client-version check or forced reload is needed.

  A missing latest order alone does not
  suppress the running-subscription warning when the subscription is known.
  One-time orders and recurring orders without a subscription id have no
  subscription warning. All of these flags describe the current local snapshot,
  not a guarantee of the provider's state at refund time.

  The handler also
  makes the order's waiting staff refunds due at once, so Studio shows the
  outcome within a minute. Access revoked that way is not given back when the
  refund fails later: the `failed_after_submission` alert of a staff refund and
  Studio's refund history tell staff to check the member's access and restore
  it only if it was revoked and should be restored (a partial refund never ends
  access, and another purchase may have kept it) and, because an order marked
  refunded cannot be refunded again here, to refund the payment in the Stripe
  Dashboard. A partial refund keeps access and the subscription, but
  the dialog and the CLI preview say that when the payment ends fully refunded
  (for example through another refund, also one made in the Stripe Dashboard)
  access may end and the subscription stops, as for a full refund.
- **Buyer e-mail**: one refund notice per staff refund (outbox id
  `order-refund-issued:<refundId>`), queued in the transaction that records
  that Stripe holds the platform's own refund as `pending` or `succeeded`; a
  refund that `requires_action` sends it at the status read that first sees it
  `pending` or `succeeded`, the last scheduled one included, even when that
  read ends the refund `unconfirmed` for staff because it is still awaited. It is rendered when it is queued from the
  `order-refund-issued` template, in the language and branding of the sold-out
  e-mail, and stored pre-rendered as an `m2m-transactional` message (subject,
  HTML and text) with source `staff-refunds` and no tenant transport
  requirement, the shape the previous release renders and lists, so a rollback
  neither drops it nor cuts the paging of older e-mails in Sent e-mails
  (decision D10'). It names the amount of the platform's own Stripe refund in
  the currency's own minor units (a zero-decimal currency such as JPY is not
  divided by 100), the short order reference and the usual arrival time; never
  a provider id or the staff note.
- **Staff alerts**: a staff refund raises the alerts of the sold-out refund
  (retrying, blocked by the permission, still blocked after 72 hours, failed,
  failed after it was issued, not confirmed) on the same outbox id scheme
  (`order-refund-alert:<refundId>:<alert>:<attempt>:<recipient>`) and attempt
  rules, but with wording of its own: a staff member asked to refund the amount
  of the order, what state it is in, whether anything was refunded, the stock
  and packing changes that stay for a refund that is no longer tried, the
  access guidance for a refund that failed after it was issued (check the
  member's access and restore it only if it was revoked and should be
  restored) and the last error. The `failed` alert and the one still blocked
  after 72 hours, where nothing was refunded, tell staff to refund the requested
  amount again from the order page as a partial refund, not the whole
  remainder, or at most that amount by hand in the Stripe Dashboard. A retry whose request got an
  answer says the refund has not reached Stripe yet; a retry after an unknown
  outcome has a subject of its own ("outcome not known yet") and says Stripe
  may already have received the request, which the retries repeat, so the
  order is never refunded twice. An `unconfirmed` alert names why (the request
  may have reached Stripe but its refunds could not be read, Stripe still had
  the refund in progress at the last check, a full refund made outside the
  platform the key could not confirm, or no confirmation) and tells staff to
  check the refund of the requested amount in the Stripe Dashboard and act on
  the status shown there: `Succeeded` needs nothing more; `Pending` must not be
  refunded again and is followed there to a final status, since automatic
  checks have stopped; `Requires action` is completed there; and `Failed`,
  `Canceled` or a refund that is not listed means refunding there only the
  unpaid part of the amount this refund requested, never more than Stripe shows
  as left to refund on the payment; the order is updated once Stripe reports
  the refund. The `failed_after_submission` alert of an order already marked
  refunded gives the same guidance; the one of any other order tells staff to
  refund the requested amount again from the order page as a partial refund,
  not the whole remainder. Whether the order is already marked refunded is read
  when the alert is written, after the call to Stripe, so a `charge.refunded`
  that lands during the call is taken into account. The explanation of a staff refund
  in the alerts and in Studio's refund history is derived in the reader's
  language from the refund's status and flags (`create_outcome_unknown`,
  `provider_refund_status`, `permission_blocked_at`) and from the order's
  status; `last_error` keeps only Stripe's own words, without the adapter's
  English description of the call, or a short neutral token when the message
  was written by the platform (for example `waiting_for_other_refund`,
  `refund_pending` or `refund_list_incomplete`).
  Each alert is rendered per recipient in the recipient's language when it is
  queued and stored pre-rendered as an `m2m-transactional` message with source
  `staff-refunds`, like the buyer notice, so the previous release renders and
  lists it. Sold-out alerts keep the `order-refund-alert` payload and wording. A refund that never reached Stripe or failed sends none, and
  neither does a test-mode order, whose checkout sent no buyer e-mail either. A
  test-mode order never took stock, so restocking it returns nothing.
- **Audit**: each row keeps who requested it (`requested_by_user_id`,
  `requested_by_email`), the amount, the staff-only note (at most 500
  characters; control characters other than line breaks and tabs are refused
  with `validation`) and the time. The server logs one line per new request with the
  workspace, order, refund id, actor id and amount, without e-mail addresses or
  Stripe ids. The dispatcher's log lines replace Stripe object ids and keys in
  Stripe's messages with `[provider id]`; the refund keeps the message with its
  object ids for Studio and the staff alert, but every refund failure message
  has Stripe API keys and webhook secrets (`sk_`, `rk_`, `pk_`, `ek_` live or
  test keys and `whsec_` secrets) replaced with `[credential]` before it is
  stored, shown or e-mailed; so is the `failure_reason` of every refund object
  Stripe returns, before the refund that failed after it was issued stores it.
  The log line written when `charge.refunded` makes
  staff refunds due names no Stripe event id. Stripe metadata carries `tenantId`, `orderId`, `reason: staff` and
  `refundJobId` only.

Routes (session only, `order:refund`, see [the route table](route-table.md)):

| Method and path | Purpose |
|---|---|
| `GET /api/orders/:orderId/refund-preview` | Paid amount, the refunds observed (`refundedCents`: the committed refunds in Stripe's list when it was read, else the platform's staff and sold-out refunds with a Stripe refund of their own in `submitted`, `succeeded` or `unconfirmed`) and the remainder staff may refund (`remainderCents`, zero for an order that cannot be refunded; `refundedAmountUnknown` when an order marked refunded has observed refunds below the paid amount), currency, mode, whether the remainder came from Stripe, the staff refunds Stripe's list shows (`providerListedRefundIds`, matched by the refund's Stripe id or the `refundJobId` metadata), the part of Stripe's committed refunds that is not final yet (`providerNotFinalCents`: every committed refund Stripe lists except `succeeded` ones, including `pending`, `requires_action` and refunds with no status, dashboard refunds included; 0 when the list could not be read), stock a full refund can return, packing list, shipment or label, invoice, whether the order gives access (`grantsAccess`), whether a full refund cancels a subscription, the default choices and any refund still waiting. An order marked refunded is previewed too, read-only |
| `POST /api/orders/:orderId/refunds` | `{ requestKey, amountCents?, expectedAmountCents?, expectedRemainderCents?, reason?, restock?, removeFromPackingList?, expectedShipmentState? }` (`expectedAmountCents` required without `amountCents`, `expectedRemainderCents` with it) → `{ refund, created }` |
| `POST /api/orders/:orderId/packing-list` | Ship anyway |

Ordinary staff refunds remain available for orders with legacy direct DPD
shipping. **Ship anyway** is a separate action: for an owner or admin with
`order:refund`, it returns `400 validation` for a stored shipping carrier or
pickup-point provider of `dpd` and does not restore the order to packing.

The routes follow the origin and CSRF policy of other Studio writes and are
rate-limited with the shared limiter per staff member and per workspace: 10 and
60 requests a minute for refunds and ship anyway, 60 and 300 for previews; a
refused request answers `429 rate_limited` with `Retry-After`. The order detail
(`GET /api/orders/:orderId`) carries `staffRefunds` (newest first) and
`refundTotals` (paid, refunded, remaining). The Studio orders list
(`GET /api/orders`) carries `staffRefundStatus` and `staffRefundAmountCents`,
the state and amount of the order's latest staff refund while it is unsettled; `refundJobStatus` keeps meaning only the
sold-out refund job, and the shop key order list and the order feed carry no
staff refund state. The orders export gains a
`refunded_amount` column (CSV, minor units), followed by the trailing
`invoice_requested` (`yes`, `no` or `unknown`). `refunded_amount` and
`refundedCents` (JSON) report the staff and sold-out refunds the platform saw reach Stripe (`submitted`,
`succeeded` or `unconfirmed` with a Stripe refund of their own), never inferred
from a `refunded` status; refunds made outside the platform, disputes, refunds
only requested (`pending`, `running`, `blocked_permission`) and refunds with no
Stripe refund of their own (a worker lost before it called Stripe, or a refund
only watching a refusal as already refunded) are not in it, although the last
ones stay reserved against a second refund. For an order cancelled because its
goods sold out, the sold-out job counts with its target, the whole payment it
refunds, also when refunds made outside the platform already paid part of it
and the job's own Stripe refund paid only the shortfall: the job and those
refunds together returned the payment, so the column says how much of the
order was refunded, not how much the job's own refund paid. The order detail
totals and the preview without Stripe's list count it the same way. The
shop integration order feed is unchanged. An invoiced order gets no automatic
correcting invoice; the preview says the order has one.

In Studio the order detail shows a **Payment** card with the paid, refunded and
remaining amounts. Refunded counts only observed refunds; with Stripe's totals
it names the part Stripe has not finished ("of which X not final at Stripe",
from `providerNotFinalCents`, also for a dashboard refund no staff refund
belongs to), and with the platform's records the staff refunds Stripe has not
confirmed yet, a sold-out refund job with a Stripe refund included until it
succeeds; "The whole amount was refunded" appears only when none of it is
left unfinished and never while the order's sold-out refund job has not
succeeded. With Stripe's totals a staff refund counts in them only when
the preview says Stripe's list shows it, and with the platform's only when it
has a Stripe refund of its own. Any other refund still waiting, one whose
request may have reached Stripe without an answer, or one only watching other
refunds after Stripe answered that the charge is already refunded, is listed
apart as a requested refund, one line per state: "may already be at Stripe"
when its request may have reached Stripe, "being sent to Stripe now" while the
dispatcher is calling Stripe, "not sent to Stripe yet", "waiting for the
permission" with a warning, and "held until other refunds at Stripe settle"
for a watching refund, which is reserved and so appears on the card too. With
Stripe's totals a watching refund is not another deduction: the refunds Stripe
lists already cover it, so it appears as a note below the balance ("A requested
refund of X is held until other refunds at Stripe settle; ... not deducted
again") instead of a requested line.
Whenever the refund preview loaded, the card takes its amounts from the
preview (Stripe's list, or the platform's records with a note saying Stripe's
list could not be read), so a refund made in the Stripe Dashboard shows as
Stripe holds it; only when the preview itself failed does it show the order
detail's totals and say so, and when neither is available it shows the paid
amount and says the refund totals are not available instead of a remainder.
The preview is loaded for an order marked refunded too, so a full refund made
in the Stripe Dashboard shows the amount Stripe lists; the Refund action stays
hidden there. An order marked refunded whose observed refunds do not cover the
payment (refunded outside the platform or disputed) shows "not known here"
instead of a refunded amount, with a note that nothing more can be refunded
there,
a **Refund history** with each refund's amount, requester, time, staff-only
reason and state (a refund waiting for the refund permission also names its
attempts, the next attempt and the last possible one, 72 hours after the first
refusal, from the view's `permissionBlockedAt`), and **Ship anyway** in the delivery card of an order a refund
took off the packing list. The **Refund** action appears only to an owner or
admin with a verified e-mail outside impersonation, for an order the preview
can refund; while another refund of the order waits for Stripe it stays
disabled with the reason. The dialog refunds the whole remainder it shows by
default and sends that remainder as `expectedAmountCents`, and with a partial
amount too as `expectedRemainderCents`; when the server answers that the
remainder changed, the dialog reloads the preview, names the new remainder and
lets staff confirm it, with the consequences of the new remainder (a typed
amount that now covers it says access ends). When it answers that the packing list
or label changed, the dialog reloads the preview, resets the stock and packing
choices to the new defaults, says what happened and lets staff confirm again.
The consequences say that access ends unless another purchase keeps it and,
for the latest invoice of a running subscription, that a full refund cancels
the subscription too; for a smaller partial amount on an order with access or
such a subscription they add that access may end and the subscription stop
once the payment ends fully refunded. Another refund still waiting for
Stripe disables the refund button and offers Close; any other `conflict`
(nothing left, an order that can no longer be refunded, a request key used for
other values) shows the server's message the same way;
Ticking the stock option ticks and locks the packing-list option with a hint
that returned goods cannot stay on the list.
**Partial amount** takes a decimal amount in the order's currency and names the
remainder when the amount is refused; it always asks to keep stock and the
packing list as they are, so a remainder that shrank after the dialog opened
never turns it into a full refund's choices. Every field is locked while the
request is in flight, and a refusal stays pinned above the buttons. The stock option is hidden when nothing
can return to stock (a test-mode order). One request key is generated per
opening of the dialog and reused on a retry, so a double click or a repeated
request returns the same refund. On a phone the dialog opens as a bottom sheet
with the actions pinned below the scrolling content, the primary button first
in both reading and focus order. The orders list shows the
amount and state of the latest unsettled staff refund next to the order status;
on a phone it shows one card per order instead of the table, and a tap anywhere
on a card opens the order while the buyer name still opens the member.

```bash
pnpm --silent run cli --tenant acme order refund-preview <orderId>
pnpm --silent run cli --tenant acme order refund <orderId> --yes --remainder 40.99
pnpm --silent run cli --tenant acme order refund <orderId> --amount 12.50 --remainder 40.99 --reason 'Damaged cover' --yes
pnpm --silent run cli --tenant acme order ship-anyway <orderId>
```

### Low-stock e-mail

A commit that leaves availability at or below the threshold sends the
`stock-low` e-mail to the support address, or else to every staff member in
their language, with the product title, the available count, the threshold, the
oversold flag and a Studio link. The first crossing records
`low_stock_notified_at`; later commits stay quiet until the zero alert. The
zero alert goes to the first commit that takes availability from above zero to
zero (for example a late commit that takes the last free piece while other
checkouts hold the rest) or takes `on_hand` from above zero to zero, whichever
comes first, and records `sold_out_notified_at`. Pieces held by open checkouts
keep availability at zero without a second alert, and a later commit that
empties the shelf stays quiet while `sold_out_notified_at` is set. An alert
counts as sent when at least one recipient was queued; when none was it is not
recorded. An adjustment, a released reservation (explicit or by the expiry
sweep) or a threshold change that lifts availability above the threshold clears
`low_stock_notified_at`; an adjustment or a released reservation that leaves any
piece available clears `sold_out_notified_at`, so the next commit that empties
the shelf sends the zero alert again. Products without a threshold only alert
when oversold.
The e-mail is queued in the payment transaction.

### Public offer

The public offer exposes per product `stock: { tracked, soldOut, low, available }`.
`available` is the number of pieces a buyer can take now (on hand minus the
pieces held by open checkouts, never below zero) for a tracked product and
`null` for an untracked one; the stored on-hand and reserved counts are never
public. `low` means a threshold is set and availability reached it. Each product
also carries `maxQuantity`, the largest quantity one checkout line accepts right
now: `0` when sold out, otherwise the rule bound of its checkout path (10 for a
physical product in the cart, 1 for every other type) capped by `available`. A
membership is never a cart line: its `maxQuantity` of 1 is the single-product
checkout at `/checkout/<product-id>`. The offer ETag
includes a hash of the available count and the low flag of every tracked
product the standalone offer can show: published products with `salesChannel: 'any'`.
A sale, reservation, release or adjustment that changes one of those counts
revalidates cached offers.

A sales link is sold out when any of its products is: the direct handoff page
shows the "checkout unavailable" state (HTTP 409) instead of posting to Stripe,
while crawlers still receive the preview metadata, and the Together checkout
page disables the pay button with a "Sold out" label. The public sales-link
offer carries the number of whole sets left and a `maxQuantity` per line; see
[Public offer](sales-links.md#public-offer).

### Studio and CLI

The product editor shows on hand, reserved and available pieces, an adjustment
form (signed change and reason) and the low-stock threshold. The products list
shows "on hand · reserved", "Sold out" or "Low" for tracked products. The CLI
offers `product stock show|enable|adjust|threshold` and `product list` prints
the same summary for tracked products. All writes require `product:write`.

Stock is not part of the product content snapshot (`core/domain/snapshots/product`):
it is operational state with its own event history, so restoring a product
version never changes stock.

## Follow-ups

These parts of the shop are not built yet and are handled as described:

- Returns (RMA): there is no return flow. Staff refund the buyer in Stripe and
  put the goods back with a stock adjustment whose reason is `returned`.
- Carrier labels: InPost ShipX and Furgonetka support tracking webhooks.
  Return labels and multi-parcel shipments are not supported.
  For ShipX, Together sends `dispatch_order` as the sending
  method only when it is saved for the service or chosen for a new shipment.
  It does not call a separate dispatch-order API; whether the sending method
  alone books courier pickup is not yet verified. See [InPost ShipX](#inpost-shipx).
  Other carriers stay manual: staff buy the label with the carrier and type
  the tracking number when they mark the order as shipped.
- Parcel-locker map origins: the `connect-src` decision stays as described in
  [Content security policy for the parcel locker map](#content-security-policy-for-the-parcel-locker-map).
