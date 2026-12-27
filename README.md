# Leadnest — B2B leads, WhatsApp and email for Shopify merchants

Leads from a Meta form arrive here, get their messages through workflows you
draw yourself, and end as a company in Shopify. Around it: a WhatsApp and an
email inbox, an AI agent that drafts answers, broadcasts, and the older shop
tools (COD confirmation, cart recovery, keyword chatbot). Everything is scoped
to one merchant per login. The app was called Wasify before; that name lives on
in the repository and in some internal keys.

---

## Setup

**→ Follow [SETUP.md](SETUP.md).** It walks through Supabase, every environment
variable and exactly where to find it, Vercel, cron-job.org scheduling, and
connecting WhatsApp and Shopify — with a troubleshooting table at the end.

After deploying, `https://your-app.vercel.app/api/health` reports which
variables are missing and what each one breaks.

### Scheduling

This repo ships a `vercel.json` with three crons, which need **Vercel Pro**
(Hobby allows only one run per day — far too coarse for a 45-minute cart
reminder):

| Schedule | URL | What it does |
|---|---|---|
| every 15 min | `/api/cron/tick` | COD reminders, cart-recovery sends, automation waits, workflow waits, queued broadcasts, snooze wake-ups |
| hourly | `/api/cron/sync` | Shopify reconciliation — the schedulable twin of "Sync now"; finishes a large history import on its own |
| daily 03:00 | `/api/cron/daily` | RFM scoring, segment refresh, log pruning, a light backfill |

**Vercel's cron scheduler authenticates with `Authorization: Bearer
<CRON_SECRET>` — it only does this when an environment variable named exactly
`CRON_SECRET` exists.** `AUTOMATION_CRON_SECRET` alone is not enough for the
built-in crons, because Vercel cannot send custom headers. Set `CRON_SECRET`
and the routes accept it; both variables may coexist.

On **Hobby**, delete `vercel.json` (its `*/15` schedule is rejected at deploy
time) and schedule the same three URLs at [cron-job.org](https://cron-job.org)
instead — each `GET`, carrying your secret: `CRON_SECRET` pairs with
`Authorization: Bearer <value>`, `AUTOMATION_CRON_SECRET` with
`x-cron-secret: <value>`. `/api/health` prints the exact line.

Every sweep is idempotent, so running any of them more often than needed —
or from both schedulers at once — is harmless.

Vercel validates `vercel.json` against a strict schema and rejects any key it
does not recognise — including comment-style keys such as `_note`. Keep it to
real options only, or the deployment fails before it builds.

---

## Workflows

The Workflows screen is a visual builder: what starts it, then steps, waits and
branches. Nothing about a business is fixed in the code.

- **Three states.** *Draft* does nothing. *Ask me first* runs for every lead,
  but each message waits in the lead until a person presses Send now. *Live*
  sends by itself, and is refused until Meta has approved every text in it.
- **Ready-made.** `src/lib/workflows/defaults.ts` holds a complete lead journey
  (welcome, reminders, kit, account, first order, reorder) and a chat with
  buttons. Installing one makes a copy that belongs to the account.
- **Test workflow** shows what an invented lead would get. Nothing is sent.
- **Export / Import** carries workflows with their texts to another account or
  another installation, as one JSON file without contacts, tags or people.
- **The offer is a setting.** Settings > Offer holds the brand name, who gets a
  free kit and when, discounts, links and the facts the AI may tell. Conditions
  ("Free kit is…"), blanks in messages (`{{kit_items}}`) and the AI follow it.

| File | What it does |
|---|---|
| `src/lib/workflows/model.ts` | Steps, conditions, preview and checks. No database, no browser: the screen and the engine use the same code |
| `src/lib/workflows/engine.ts` | Starts, waits, goes on and stops |
| `src/lib/workflows/store.ts` | Saving, installing, export and import |
| `src/lib/b2b/jobs.ts` | The queue every message to a lead goes through: permission, sending hours, one of each per lead |
| `src/lib/b2b/offer.ts` | The offer and its starting values |

### A second installation

One installation per business: its own Supabase project, Vercel project and Meta
app, so nobody's customers share a database.

1. Follow [SETUP.md](SETUP.md) with new accounts and a new `ENCRYPTION_KEY`.
   Set `NEXT_PUBLIC_BUSINESS_NAME` to the name shown in the app.
2. In the first installation press Workflows > Export; in the new one, Import.
   Everything arrives as Draft, and the texts still have to go to Meta: an
   approval belongs to one WhatsApp account.
3. Fill in Settings > Offer. Until then it holds the starting values of
   `offer.ts`, which describe another business.
4. Switch each workflow to *Ask me first*, try it with your own number, then Live.

---

## How the pieces fit

```
Meta ──► /api/whatsapp/webhook ─┐
                                ├─► resolve tenant by phone_number_id
Shopify ► /api/shopify/webhook ─┘   └─► find-or-create contact + conversation
                                        └─► workflow ─► automations ─► chatbot
                                            └─► COD reply ─► opt-out check

Meta form ► /api/meta/webhook ─► lead ─► workflow ─► queue ─► WhatsApp or email
                                 └─► company request in Shopify

cron-job.org ─► /api/cron/tick ──► COD timers, recovery sweep, workflow waits,
                                   automation waits, broadcast batches
```

### Rules that must not be broken

These were learned the hard way in the previous production app. Each one is
enforced in code, and most are covered by a test.

1. **Never message a paying customer.** The recovery sweep re-reads the
   checkout immediately before every send and stops if it completed.
2. **Only Approved templates are sendable.** Every send resolves the exact
   name and language against templates synced from Meta, which is what avoids
   error #132001.
3. **Free text only inside the 24-hour window**, measured from the last
   *inbound* message. Outbound never resets it. The server refuses free text
   once it expires — the UI cannot bypass it.
4. **Everything is idempotent.** One COD row per order, one recovery row per
   checkout, one conversation per contact, wamid-deduped messages, and counter
   gates on every timer. Running a sweep twice never double-sends.
5. **Backfilled data never triggers messaging.** Imported orders are written
   with `source='backfill'`; only live webhook events start a conversation.
   (Recovery *rows* are the deliberate exception, so the carts page has
   history — sending stays gated.) A backfill never downgrades a row already
   stamped `webhook`, and a null never overwrites a stored value — the phone
   usually arrives on a later `checkouts/update`, and a thin REST payload
   would otherwise blank the field the reminder depends on.
6. **Contact dedupe is one algorithm.** `phonesMatch()` — exact digits or the
   last 8 — used by the webhook, new-chat, CSV import, COD and recovery alike.
   Two implementations means split threads.
7. **Tokens are encrypted** with AES-256-GCM (`iv:ct:tag` hex) and never
   returned to the browser.
8. **Webhook routing keys are unique.** `phone_number_id` and `store_domain`
   are globally unique, so a second tenant cannot squat another's routing.
9. **Meta dynamic URL buttons take only a suffix.** The base URL lives in the
   template; the app sends the cart link's path and query as `{{1}}`.
10. **Marketing needs consent.** STOP / BAJA / PARAR / UNSUBSCRIBE opt a
    contact out instantly and suppress their number. COD confirmations are
    transactional and unaffected.
11. **Shopify scopes must match the released app version exactly.** Shopify
    refuses to register a webhook whose scope was not granted, and does so
    quietly at connect time — the feature then never fires. Note that
    `checkouts/*` is gated on `read_orders`, not `read_checkouts`. Widening
    scopes needs merchant re-consent; old tokens keep old scopes until they
    reconnect. The exact list and a per-scope explanation are in
    [SETUP.md Step 4](SETUP.md); a test pins every topic to its scope.
12. **GDPR topics are dashboard-only.** `customers/data_request`,
    `customers/redact` and `shop/redact` are not in the Admin API's topic
    enum — registering one fails, and used to abort the whole registration
    loop. They are set with `compliance_topics` in `shopify.app.toml` and handled at the same
    endpoint. `shop/redact` arrives ~48h *after* uninstall, once the token is
    gone, so those topics resolve the tenant by store domain alone.
13. **Conversion is the checkout's, progress is ours.** `shopify_checkouts`
    owns `recovered`/`completed_at`; `checkout_recoveries` owns status and
    counters. The carts page reads the green "Recovered" badge strictly from
    the checkout — a tracking row at `done` only means three reminders went
    out, and reading it as a recovery would invent revenue.
14. **A failed reminder is not a sent one.** The stage stays due and retries
    (five attempts), so correcting a bad template also rescues the carts
    already in flight.

---

## Local development

```bash
npm install
cp .env.example .env.local     # fill it in
npm run dev                    # http://localhost:3000
npm test                       # unit tests
npm run typecheck
```

For webhooks locally, tunnel with `ngrok http 3000` and set
`NEXT_PUBLIC_SITE_URL` to the tunnel URL.

### Testing the timers without waiting

Back-date a row, then trigger the sweep:

```sql
update checkout_recoveries set created_at = now() - interval '2 hours' where id = '...';
```

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://your-app.vercel.app/api/cron/tick
# or, if you set AUTOMATION_CRON_SECRET instead:
curl -H "x-cron-secret: $AUTOMATION_CRON_SECRET" https://your-app.vercel.app/api/cron/tick
```

Every sweep is idempotent, so you can run it as often as you like.

---

## Project layout

```
supabase/schema.sql          the whole database, idempotent
src/app/(auth)/              login, signup
src/app/(app)/               the 14 screens, wrapped in the shell
src/app/api/                 route handlers
src/lib/
  phone.ts                   sanitize / validate / match — the dedupe rules
  window.ts                  the 24-hour customer-service window
  crypto.ts                  AES-256-GCM token storage
  contacts.ts                shared find-or-create for contacts + conversations
  whatsapp/                  Graph API client and send helpers
  shopify/                   Admin API, OAuth, webhook registration, backfill
  workflows/                 the builder's model, engine, texts and store
  b2b/                       leads, stages, offer, message queue, companies
  ai/                        the agent that drafts or sends answers
  engines/                   cod · recovery · automations · chatbot ·
                             broadcasts · segments · discounts
src/components/              shell, UI primitives, charts, segment builder
```

---

## What is not built yet

Stated plainly so nothing looks finished when it is not:

- **Team logins** — agents are assignment labels. They route conversations and
  deals and appear in reports, but they do not have their own seats. Real
  multi-user access needs an org layer and a rewrite of every RLS policy, so it
  is a deliberate next step rather than a half-built one.
- **Workflows send texts only.** Templates with a picture, a file or a personal
  button link are refused by the builder.
- **Multi-store** — one Shopify store and one WhatsApp number per account, as
  agreed. The store switcher in the top bar shows the connected store and says
  so.
- **True holdout experiments** — the Analytics comparison of messaged vs
  not-messaged customers is observational and labelled as such in the UI. A
  causal number needs a control group assigned before sending.
- **Revenue attribution** is last-touch over a 7-day window and currently
  credits any order from a contact you messaged in the period.
