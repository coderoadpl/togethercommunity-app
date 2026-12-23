# Terminology glossary

Use one canonical term per concept on every user-facing surface. The
[English dictionary](../apps/web/src/i18n/en.ts) and
[Polish dictionary](../apps/web/src/i18n/pl.ts) hold localized wording, including
error messages. Transactional email copy follows the same terminology.
Write in a competent, warm, direct voice. If a user-facing term is missing here,
add it here before using it in either dictionary.

## People and roles

| Concept | PL | EN | Decision notes |
|---|---|---|---|
| Instance operator | operator instancji | instance operator | Authenticated with the operator secret, independently of workspace roles. |
| Operator workspace creation | utworzenie obszaru roboczego przez operatora | operator workspace provisioning | Creates the workspace and grants ownership to an existing verified account. |
| Workspace readiness | gotowość obszaru roboczego | workspace readiness | A read-only checklist of persisted configuration evidence. |
| Person with access | uczestnik | member | Use across courses, community, Studio, and email; avoid course-only labels. Do not use kursant or członek in user-facing copy. Seed data display names may keep legacy Kursant fixtures. |
| Person running a workspace | twórca | creator | A persona word, never a permission label. |
| Workspace owner role | właściciel | owner | Use in role labels and permission descriptions. |
| Administrator role | administrator | admin | A permission level, not a synonym for creator. |
| Owner and admins collectively | zespół | staff | Use for shared permissions and moderation messages. |
| Visitor before purchase | No noun needed | No noun needed | Describe the action, such as sharing a checkout link; after purchase, use member. Do not use klient or customer. |

## Commerce

| Concept | PL | EN | Decision notes |
|---|---|---|---|
| Sellable unit | produkt | product | A product grants access to content; products and courses are distinct. |
| Multi-product purchase URL | link sprzedażowy | sales link | A workspace offer with an ordered, non-removable set of product lines. |
| Products purchased together | pakiet | bundle | One payment for all products on a sales link. |
| Order or invoice position | pozycja | line | One product with its own price and VAT rate. |
| Product tax rate | stawka VAT | VAT rate | Rates are 5%, 8%, 23%, or exempt with a legal basis. |
| Item collected in person | produkt fizyczny | physical product | No access grant. Delivery is collected in person by default or shipped by parcel. |
| How a physical product reaches the buyer | dostawa | delivery | Product setting and checkout step heading. Values: odbiór osobisty / collected in person, wysyłka paczką / shipped by parcel. |
| Sending products by parcel | wysyłka | shipping | Studio settings section and the orders filter and column heading Wysyłka / Fulfilment. |
| Workspace-configured delivery choice | sposób dostawy | delivery option | Has a name shown to buyers, a price and a VAT rate; at most five. |
| InPost parcel locker | paczkomat | parcel locker | Identified by a 4–12 character code, for example WAW01M. |
| Paid shipped order awaiting packing | do spakowania | to pack | Fulfilment status set when a shipped order is paid. |
| Order handed to the carrier | wysłane | shipped | Fulfilment status after Oznacz jako wysłane / Mark as shipped; the buyer receives the tracking number. |
| CSV of orders to pack | lista do spakowania | packing list | One row per order with the delivery details and items. |
| Carrier parcel reference | numer przesyłki | tracking number | 4–64 characters; InPost numbers link to the InPost tracking page. |
| EU product safety information | bezpieczeństwo produktu (GPSR) | product safety (GPSR) | Manufacturer, model and safety warnings shown on the offer of physical products. |
| Product offered in several colours or materials | wariant | variant | Each variant is its own product; variants share a variant group. |
| Physical collection status | wydano | issued | Counts physical items handed to the buyer. |
| First physical collection time | Wydano po raz pierwszy | First issued | Timestamp of the first handover; distinct from a content edition. |
| Staff order verification action | Zweryfikuj zamówienie | Verify order | Opens the paid status, purchased lines, and physical collection status. |
| Opaque order verification code | token | token | Random code used in the verification URL and manual lookup; distinct from the order number. |
| Order reference | numer zamówienia | order number | Identifies the paid order in the confirmation email and staff lookup. |
| Price | cena | price | One-time or recurring; recurring prices have a billing interval. |
| Recurring purchase | subskrypcja | subscription | Statuses: active, payment past due, canceled. Do not use abonament. |
| Internal bookkeeping document | dokument wewnętrzny (WEW) | internal document (WEW) | Prepared by the accountant from the sales summary; the summary is not a tax document. |
| Consumer sales with no issued invoice | sprzedaż konsumencka bez faktury | uninvoiced consumer sales | Paid consumer orders without a NIP; refunds are applied by recording period, while issued or excluded invoices, zero-value orders, test-mode orders, foreign currencies, and billing countries outside Poland stay outside the PLN totals. |
| Sales ledger entry | zamówienie | order | Statuses: paid, pending, failed, refunded; lowercase in tables. |
| Money returned to the buyer by staff | zwrot | refund | Staff refund from Studio or the CLI; distinct from the automatic refund of a sold-out order. Verb: zwrócić pieniądze / refund. |
| Refund of part of the paid amount | zwrot częściowy | partial refund | Below the remainder it changes no stock, packing list or access. |
| Amount still refundable | pozostaje do zwrotu | left to refund | Shown with Paid / Refunded on the order page. |
| Put a refunded order back to pack | wyślij mimo to | ship anyway | Only for an order taken off the packing list; takes back the units the refund returned to stock. |
| Access entitlement | dostęp | grant | Long form: przyznany dostęp. Verb: przyznać / grant. States include active, expired, and perpetual. |
| Withdraw an entitlement | cofnąć dostęp | revoke | Keep distinct from claiming free access. Do not use odbierz for revocation. |
| Free checkout action | odbierz bezpłatnie | get it for free | Checkout call to action. |
| Purchase surface | płatność | checkout | Distinguish the whole surface from the payment step; do not use checkout as a Polish noun. |
| Shareable purchase URL | link do zakupu | checkout link | Use consistently instead of purchase link or link do płatności. |
| Provider billing UI | portal płatności | billing portal | Member heading: Płatności / Payments; action: Zarządzaj płatnościami / Manage payments. |
| Payment integration | dostawca płatności | payment provider | Use the same term in orders, subscriptions, and integrations. |
| Adopting an existing provider subscription | Podłącz subskrypcję Stripe | Adopt Stripe subscription | Action label for connecting an existing Stripe subscription to a member. Progress copy uses Podłączanie subskrypcji… / Adopting subscription…; hints explain that billing continues unchanged; refusal and timeline copy use the same adoption concept. |
| Imported price | cena zaimportowana | imported price | Compact price label is Zaimportowana / Imported. Imported recurring periods use localized interval copy from the importedPeriod dictionary key and must not imply the price is active for new checkout. |
| Free sample content | bezpłatna lekcja próbna | free preview lesson | Use consistently across sample content. |
| Copy identifier | identyfikator kopii | copy identifier | An opaque identifier stored only in downloaded file metadata. |
| Personalisation size limit | limit rozmiaru personalizacji | personalisation size limit | Files above this configured ceiling are delivered without an embedded copy identifier. |
| Additional copy history | Pokaż więcej kopii | Show more copies | Loads the next page of issued download copies. |
| Copy recipient | odbiorca kopii | copy recipient | The member linked to an issued download copy. |
| Copy order | zamówienie | order | Show Brak zamówienia / No order when no paid order is linked. |
| Issued copies | wydane kopie | issued copies | The private staff registry of download attempts, including unpersonalised fallbacks. |
| File version | wersja pliku | file version | A numbered revision of a downloadable file. |
| Version note | opis wersji | version note | Publisher-provided description visible to buyers. |
| Edition | wydanie | edition | An author-marked, numbered snapshot of lesson content that readers can open. Distinct from a file version (a downloadable file) and from change-history versions (every save, staff only). |
| Edition note | notatka do wydania | edition note | Optional author note shown with an edition. |
| Lesson editions | wydania lekcji | lesson editions | Reader dialog, opened from the edition badge, listing the current lesson first and then its other editions. |
| Downloadable product files | pliki do pobrania | downloadable files | Use for files delivered by digital download products. |

## Content structure

| Concept | PL | EN | Decision notes |
|---|---|---|---|
| Course content | kurs | course | Distinct from the product selling access. |
| Reusable content group | moduł | module | Can be attached to multiple courses. |
| Group inside a module | rozdział | chapter | Contains lessons. |
| Learning unit | lekcja | lesson | Contains content blocks. |
| Lesson building block | blok treści | content block | Short form: blok / block. |
| Collapsible lesson reading preview | `lesson.showAll` / `lesson.collapseText` in the Polish dictionary | Show all / Collapse text | Reveals the full lesson text or returns to the clipped reading preview; distinct from collapsing an embedded editor. |
| Embedded editor collapse action | `lesson.collapseEmbed` in the Polish dictionary | Collapse the editor | Applies only to the embedded editor, not the lesson reading preview. |
| Course outline | program kursu | course program | Member course page heading: Course program. Eyebrow: course syllabus. |
| Connect or disconnect a module | podepnij / odepnij | attach / detach | Use the same pair throughout. Do not use podłącz / odłącz for this concept. |
| Publication state | wersja robocza / opublikowany | draft / published | Use consistently for state labels. |
| Archived course filter | `courses.archived` in the Polish dictionary | Archived | Use the established archived state term, including in the confirmation dialog. |
| Course archive action | `courses.archiveCourse` in the Polish dictionary | Archive course | Hides a course from discovery and new access selection; does not delete it. |
| Course restore action | `courses.restore` in the Polish dictionary | Restore | Returns an archived course to active lists and pickers. |
| Product draft deletion | `products.deleteDraft` in the Polish dictionary | Delete draft | Use the canonical draft term in both the action and its permanent-deletion confirmation. |
| Member's owned content | biblioteka | library | Use in access and missing-course messages. |

## Community

| Concept | PL | EN | Decision notes |
|---|---|---|---|
| Lesson conversation | dyskusja | discussion | A discussion contains threads. |
| Root post and replies | wątek | thread | Actions: obserwuj wątek / follow thread; wyciszono / muted. |
| Message inside a thread | wpis | post | Verb: Opublikuj / Post; response: odpowiedź / reply, Odpowiedz / Reply. |
| Community feed area | przestrzeń | space | A space is inside a workspace; never use space for the tenant in English. |
| Emoji response | reakcja | reaction | Closed set: thumbs up, heart, celebration, light bulb, laughing. Verb: zareaguj / react. |
| Subscribe to a feed | obserwuj przestrzeń | follow space | Opposite: przestań obserwować / unfollow. |
| Staff moderation restriction | ban | ban | Keep distinct from member-to-member blocking. |
| Private contact restriction | zablokuj / odblokuj | block / unblock | A symmetric cut-off; copy must not disclose who blocked whom. |
| Report private contact | zgłoś rozmowę | report conversation | Staff surface: Zgłoszone rozmowy prywatne / Reported direct conversations; action: Close report. |
| Member messaging surface | wiadomości | messages | One item: wiadomość / message; the two-person exchange: rozmowa / conversation. Avoid direct messages in member-facing copy. |

## Workspace and account

| Concept | PL | EN | Decision notes |
|---|---|---|---|
| Staff workspace UI | Studio | Studio | Use Studio in user-facing copy; internal route paths remain `/panel`. |
| Tenant | platforma | workspace | Never expose tenant in user-facing copy. The Polish workspace term is distinct from the community-space term. |
| Tenant as named to visitors | społeczność | community | Visitor-facing public pages and the workspace-not-found screens name the workspace a community; Studio, member account and billing keep workspace / platforma. Never confuse it with a space (przestrzeń). |
| Login identity | konto | account | Shared authentication identity. |
| Automatic lesson text expansion | `account.lessonTextAutoExpandLabel` in the Polish dictionary | Expand lesson text automatically | A member preference for the initial reading-preview state, independent of video autoplay policy. |
| Browser-local preference help | `account.lessonTextAutoExpandHint` in the Polish dictionary | Remembered in this browser. | Applies to the current browser only, not every device signed in to the account. |
| Passwordless login URL | link do logowania | sign-in link | The one term on sign-in screens in both languages; avoid magic link there. |
| Passwordless credential | klucz dostępu | passkey | Keep distinct from an API key. |
| Additional sign-in factor | weryfikacja dwuetapowa | two-factor authentication | Spell it out in action labels. |
| S3-compatible service | magazyn plików | file storage | Its container is a bucket in both languages. |
| Tenant credential surface (any scope) | klucz API | API key | Umbrella term for every key created under Integrations; the scope names the purpose. Keep distinct from a passkey. |
| Short-lived migration credential | klucz importu | import key | An API key with the import scopes. Avoid migration API key. |
| Read-only reporting credential scope | Raporty (tylko odczyt) | Reports (read only) | Scope label of an API key. Activity reports, not content reports. |
| Tenant activity summary | raport aktywności | activity report | Reporting data served to read-only API keys. Distinct from a content report (zgłoszenie) in moderation. |
| Member authentication event in the staff timeline | Zalogowano | Signed in | Timeline label of a recorded sign-in; the details cell carries the method when known. |
| Setup status | Skonfigurowane / Nieskonfigurowane | Configured / Not configured | One adjectival pair throughout setup checklists. |
| Staff preview of member UI | podgląd uczestnika | member view / member preview | Staff navigation uses `Member preview` while the active banner and audit labels use `Member view`; name whose view it is, without impersonation jargon. |
| Invoice provider | iFirma | iFirma | Preserve trademark casing. |

## Sign in with Together

Terms of the sign-in provider screens, which appear only where the provider is
enabled.

| Concept | PL | EN | Decision notes |
|---|---|---|---|
| Together as the sign-in provider of another app | logowanie przez Together | sign in with Together | Eyebrow of the consent screen. |
| External app registered to use Together sign-in | aplikacja korzystająca z logowania | sign-in client | Workspace settings section and lists. In Polish, use aplikacja once the context is clear; never klient. Keep distinct from an API key. |
| Sign-in client identifier | identyfikator aplikacji | client ID | The workspace owner passes it to the platform operator for an attestation. |
| Host of the client's registered return address | domena adresu powrotnego | return address host | The host that the host proof covers. Polish names the host domena throughout this flow. |
| What a member agrees to share with a client | dane udostępniane aplikacji | information shared with the app | Listed on the consent screen; actions Zezwól / Allow and Odmów / Deny. Polish calls the scope zakres zgody, English permissions. |
| Fresh identity check before a sensitive step | potwierdzenie tożsamości | identity confirmation | Dialog title Potwierdź swoją tożsamość / Confirm it’s you; action Potwierdź tożsamość / Confirm identity. |
| Making a sign-in client usable | aktywacja | activation | The workspace owner requests it (Poproś o aktywację / Request activation); only platform approval completes it. Statuses: Domena wymaga weryfikacji / Host verification needed, Oczekuje na zatwierdzenie / Awaiting approval, Aktywna / Active, Wycofana / Retired. |
| Proof of control over the return address host | dowód kontroli nad domeną | host proof | Recorded by DNS verification or an operator attestation; rejection clears it. |
| Checking the host proof | weryfikacja domeny | host verification | Done through a DNS TXT record, or by an operator attestation where the environment allows it. |
| DNS record that carries the host proof | rekord TXT | TXT record | Name and value are shown once; the value (wartość TXT / TXT value) expires. Action Sprawdź DNS / Check DNS; a match shows Potwierdzono przez DNS / DNS verified. |
| Host proof recorded by a platform operator | poświadczenie operatora | operator attestation | Only where the environment allows it. Action Poświadcz domenę / Attest host, with a required Uzasadnienie poświadczenia / Reason for attestation. |
| Account that reviews sign-in clients for the platform | operator platformy | platform operator | A Together account with the platform owner role, outside the client's workspace. Distinct from the instance operator, who uses the operator secret. Screen eyebrow Administracja platformą / Platform operations. |
| Clients waiting for platform approval | zatwierdzanie aplikacji | sign-in client approvals | Screen heading; actions Zatwierdź / Approve and Odrzuć / Reject. |

## Redirects

| Concept | PL | EN | Decision notes |
|---|---|---|---|
| Redirect usage count | użycia | hits | Count each matching GET request once; avoid visits because the counter does not identify visitors. |
| Protected redirect source | zablokowane źródło | locked source | A locked source can be retargeted but not deleted. Use lock / zablokuj for the action. |
| Lesson section identifier | kotwica sekcji | section anchor | Lowercase fragment appended after `#`; do not expose fragment as the primary user-facing term. |

## Actions and tone

Use the same action vocabulary throughout the product.

| Concept | PL | EN | Decision notes |
|---|---|---|---|
| Save | Zapisz | Save | Use for persisting edits. |
| Create | Utwórz | Create | Use for creating a new object. |
| Add | Dodaj | Add | Use for adding an item. |
| Delete | Usuń | Delete | Use when destroying content. |
| Remove | Usuń | Remove | Use when taking an item out of a collection. The established Remove member label is an exception; its dialog must explain the data impact. |
| Revoke | Cofnij dostęp | Revoke | Use only for withdrawing an access grant. |
| Renew | Odnów | Renew | Use for extending access or subscription state. |
| Publish | Opublikuj | Publish | Use for publication state transitions. |
| Manage | Zarządzaj | Manage | Use for management surfaces and external portals. |
| Close | Zamknij | Close | Use after an action has succeeded. |
| Cancel | Anuluj | Cancel | Use while the user can still abandon the flow. |
| Irreversibility notice | Tej operacji nie można cofnąć. | This cannot be undone. | One canonical sentence. |
| Upload progress | Przesyłanie… | Uploading… | Use the single ellipsis character for progress states. |

Errors explain what happened and what the user can do next, without blame or
raw backend messages. Expose diagnostic identifiers as Trace ID / Identyfikator
śledzenia. Keep headings short and put details in the body. Member-safe errors
are the default; creator integration hints belong only in Studio.

Polish copy addresses the user directly, with grammatically required capitalized
second-person forms. Avoid gendered past-tense statements addressed to the user;
use present tense, imperatives, or noun phrases. Third-person gender alternatives
are permitted. English uses plain you.

## Formatting and localization

Apply these mechanics consistently in both dictionaries and transactional email.

| Concept | PL | EN | Decision notes |
|---|---|---|---|
| Button casing | sentence case | sentence case | Buttons, table headings, and section headings use sentence case. |
| Field labels | lowercase except proper names | lowercase except proper names | Preserve proper-name casing such as Stripe, Bunny Stream, and iFirma. |
| Quotes | „lowered-raised” | “curly” | Use language-appropriate typographic quotes. |
| Dashes | spaced dash | spaced dash | Use spaced dashes for asides; do not use a bare hyphen as punctuation. |
| Ellipsis | … | … | Use a single ellipsis character for progress states. |
| Numbers and currency | `Intl` with `pl-PL` | `Intl` with `en-GB` | Dates use `dateStyle: 'medium'`. The shared formatter is [`apps/web/src/lib/format.ts`](../apps/web/src/lib/format.ts). |
| Email term | e-mail | email | Polish email terminology uses a hyphen; English does not. |
| Plurals | three-form helper | count-aware copy | Polish plurals use the three-form helper, including agreeing adjectives. |
| Duration abbreviations | godz. / min | h / min | Duration abbreviations and localized examples belong in the dictionaries. |
| Vendor terms | established proper nouns | established proper nouns | Avoid English technical nouns in Polish copy where a canonical translation exists; retain established vendor terms such as bucket. |

## Forbidden anglicisms (PL)

Never in Polish copy: member, workspace, tenant, checkout (as a noun), billing
(bare), subskrybent, draft, feature, dashboard (use przegląd), progress (use
postęp or postępy), community (use społeczność). Technical proper nouns are fine
(Stripe, webhook, restricted key, PDF, HTML, CSV, JSON); gloss in parentheses
when a Polish label exists, such as klucz ograniczony (restricted key).

## Customer-owned statistics storage

| Concept | English | Polish |
|---|---|---|
| Telemetry connection in Integrations | Campaign statistics store | Magazyn statystyk kampanii |
| Customer-controlled analytics database | Statistics store | Magazyn statystyk |
| MongoDB connection URI | Connection string | Ciąg połączenia |
| Outbound platform networking | Outbound IP address | Wychodzący adres IP |
| Pending replication | Statistics sync | Synchronizacja statystyk |
| Coverage lost at buffer capacity | Missing events | Brakujące zdarzenia |

## Surveys

| Concept | PL | EN | Decision notes |
|---|---|---|---|
| One-question feedback form | ankieta | survey | Supports a score and an optional comment. |
| Submitted survey answer | odpowiedź | response | One current response per signed-in member. |
| Score-dependent closing message | zakończenie | ending | Authored in Markdown by workspace staff. |
| Numeric survey answer | ocena | score | NPS uses 0–10; stars use 1–5. |
