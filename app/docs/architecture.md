# Architecture

Together uses a layered TypeScript architecture. `core/domain` contains pure
domain types and rules; `core/server` contains use cases and ports. Adapters
implement those ports, and server composition wires them together.
`core/contract` defines the shared HTTP boundary. Web and CLI request/response
calls go through `core/client`; neither client imports server use cases or
database adapters. See [the repository rules](../CLAUDE.md) for the enforced
layer boundaries and required verification gates.

## CLI-first verification

Verify product capabilities through the CLI first, using its JSON envelopes and
taxonomy exit codes. Add resource support in this order: domain schema, contract
route, port and use case, adapter repository, server route, client method, CLI
command, then web page. Runtime verification uses `pnpm run smoke`; completion
also requires the static `pnpm run check` gate.

Run `pnpm run cli-parity` for the current totals and per-action inventory after
client or command changes:

```bash
pnpm run cli-parity
```

The report lists every method returned by `createApiClient` in
`core/client/http.ts`, the HTTP client consumed by the web action bindings, and
whether a TypeScript-resolved call exists in non-test CLI source. Missing
methods are grouped by the first API path segment after `/api/`. Aliases and
calls in CLI helper files count; strings, uncalled references, and unrelated
methods with the same name do not. This is a static call inventory, not proof of
runtime coverage or a comparison of command options. Auth-port methods, query
descriptors, and cache invalidation helpers are outside this API method table.
Missing methods are report-only and do not cause a nonzero exit status.

See [CLI usage and lesson preview commands](cli.md).

## Checkout price history

Coupon previews resolve the same product prices and currency as checkout. The
history repository compares only rows in the selected price's currency;
unlinked legacy history counts only in the product's base currency. With no
matching history it uses the current amount. A bundle sums the per-product
history, and a cart also multiplies each line by its quantity. Hosted product,
sales-link (including bundle) and cart pages show this line only for a preview
whose currency and original amount match the displayed selection, including
non-base currencies. A stale preview is dropped and must be validated again.

## Course outline UI

The member course outline uses the MIT-licensed `@mui/x-tree-view` community
package alongside Material UI 9. `SimpleTreeView` and `TreeItem` provide
accessible tree semantics and keyboard navigation. The application retains
branch expansion, lesson links, access and progress indicators, and theme
styles. Modules with exactly one chapter show lessons directly beneath the
module; modules with multiple chapters retain their chapter rows.

## Studio orders grid

The Studio orders table uses the MIT-licensed `@mui/x-data-grid` Community
edition. The desktop grid and its library load in a separate lazy chunk; the
phone cards do not load that chunk. Studio implements its own column reordering,
header filter menus and simultaneous server-side filters over Community's grid,
without relying on the Pro column-reordering and multi-filter APIs.

## Web bundle

The web entry module holds the router, the theme, the English dictionary and
the typed client. Route components load through TanStack Router's
`lazyRouteComponent` from one facade module per area under
`apps/web/src/routes/`; search validators stay in the entry so a route can
validate its URL before its chunk arrives. Links preload their chunk on intent.
The rich text editor and the QR code encoder load on first use.

The Polish dictionary loads on demand as the named lazy chunk `pl`, with its
own budget. With a stored Polish preference the app renders nothing until
the dictionary arrives. On a workspace
host both dictionaries are requested at once, and the workspace gate keeps its
loading screen until the workspace's default language has loaded. If the chunk
cannot load, the app shows English, and the language switcher and the document
language say English too.

After a deployment a browser tab can still hold the previous entry and ask for
chunk files that no longer exist. `apps/web/src/lib/stale-chunk-reload.ts`
reloads the document once per missing chunk in that case; a second failure for
the same chunk reaches the route error view instead of reloading again. The
Polish dictionary goes through the same reload once, and a second failure
falls back to English.

`pnpm run build:web` fails when the build exceeds the budget in
`apps/web/build/web-bundle-budget.ts`: a gzip limit for the initial JavaScript,
a limit per named lazy chunk and a default for every other lazy chunk. It also
fails when a module of the `home`, `checkout`, `member` or `auth` features, the
editor, the QR code encoder, the tree view, the data grid or the Polish
dictionary (`apps/web/src/i18n/pl.ts`) reaches the initial chunks; the three
search and filter validators listed in `apps/web/build/bundle-budget.ts` are
the only exceptions. Raise a limit in the
same change that needs it and state the measured size in the pull request.
