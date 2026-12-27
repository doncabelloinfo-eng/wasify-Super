# Setup guide — Vercel + Supabase + Meta + Shopify

Follow this top to bottom. It takes about 30 minutes.

---

## Step 1 — Supabase

**a) Create the project**

[supabase.com](https://supabase.com) → **New project**. Pick a region close to
your customers (Frankfurt / `eu-central-1` for Spain). Save the database
password somewhere safe.

**b) Run the schema**

Left sidebar → **SQL Editor** → **New query** → paste the entire contents of
[`supabase/schema.sql`](supabase/schema.sql) → **Run**.

You should see `Success. No rows returned`. That created 54 tables with Row
Level Security on every one. Running it again later is safe — it never drops
data.

**c) Enable email login**

**Authentication → Sign In / Providers → Email** → make sure it is enabled.

> If **Confirm email** is on, you must click the link in your inbox before your
> first sign-in. To skip that while testing, turn it off here.

**d) Copy the three keys**

**Project Settings → API keys**

| Copy this | Into this variable |
|---|---|
| Project URL (`https://xxxx.supabase.co`) | `NEXT_PUBLIC_SUPABASE_URL` |
| `anon` / `public` key — also shown as **publishable** | `NEXT_PUBLIC_SUPABASE_ANON_KEY` |
| `service_role` key — also shown as **secret**, click *Reveal* | `SUPABASE_SERVICE_ROLE_KEY` |

> Supabase renamed these in 2025. If you see `sb_publishable_…` and
> `sb_secret_…` instead of the older JWT-looking keys, use those — publishable
> is the anon key, secret is the service-role key. Both styles work.

**The `service_role` key bypasses all security.** It goes in Vercel only —
never in client code, never in a repo, never shared.

---

## Step 2 — Generate two secrets yourself

Run these locally (Mac/Linux terminal, or Git Bash on Windows):

```bash
openssl rand -hex 32     # -> ENCRYPTION_KEY  (must be exactly 64 characters)
openssl rand -hex 24     # -> CRON_SECRET     (any long random string)
```

**These two are not obtained from anywhere.** They are passwords you invent.
Nothing external issues them — the app simply compares what it receives against
what you stored. Any long random string works; the commands above just produce
a good one.

No terminal? Use [generate-random.org/api-key-generator](https://generate-random.org/api-key-generator)
— for `ENCRYPTION_KEY` you need **64 characters, hex only** (`0-9`, `a-f`).

> **`ENCRYPTION_KEY` can never be changed once WhatsApp or Shopify tokens are
> saved.** It is the key those tokens are encrypted with — change it and they
> become unreadable, and you have to reconnect both integrations. Save it in a
> password manager now.

### `CRON_SECRET` vs `AUTOMATION_CRON_SECRET`

The app accepts either, and they do the same job — but **each pairs with a
different HTTP header**, and mixing them is the most common reason a scheduler
gets a silent `401`:

| If you set this variable | Your scheduler must send this header |
|---|---|
| `CRON_SECRET` | `Authorization: Bearer <value>` |
| `AUTOMATION_CRON_SECRET` | `x-cron-secret: <value>` |

Set **one** of them. If you are unsure which you have, open
`https://YOUR-APP.vercel.app/api/health` — the `cron` block names the variable
it found and the exact header to paste:

```json
"cron": {
  "usingVariable": "AUTOMATION_CRON_SECRET",
  "headerName": "x-cron-secret",
  "authHeader": "x-cron-secret: <your AUTOMATION_CRON_SECRET>"
}
```

A rejected cron call says the same thing in its response body, so a
misconfigured job diagnoses itself.

---

## Step 3 — Meta app and token

One Meta app in your own business portfolio and one **System User token** cover
WhatsApp, lead forms and lead quality. Nothing from Meta has to go into Vercel:
everything is pasted in **Integrations → Meta** (Step 7) and saved encrypted.

**a) The app**

1. [developers.facebook.com/apps](https://developers.facebook.com/apps) → your
   app, or **Create app** inside your own business portfolio.
2. **Use cases** → the app needs three: WhatsApp, the one for lead ads and
   Pages, and the Marketing API. Add the permissions that the card in
   Integrations lists (it has a copy button).
3. **App settings → Basic** → note the **App ID** and the **App secret**.
4. **Publish** the app. Until then Meta only sends test leads, never real ones.

**b) The System User token**

1. [business.facebook.com/settings](https://business.facebook.com/settings) →
   check the business name at the top → **Users → System users** → choose one
   or **Add** (role Admin).
2. **Assign assets** → the app, the Page, the WhatsApp account and the dataset,
   each with full control.
3. **Generate token** → choose the app → end date **Never** → tick the same
   permissions → copy the token straight into Integrations.

---

## Step 4 — Shopify app *(skip if you are not using Shopify)*

The method: a **custom app of the Partner organization**, made in the **Dev
Dashboard**, with **custom distribution**, not embedded. Not a legacy custom app
from the store admin, not a pasted `shpat_` token: on the Basic plan an app
that belongs to the store's own organization cannot read customer names, email
addresses and phone numbers.

### 4a. Create the app and its version

[dev.shopify.com/dashboard](https://dev.shopify.com/dashboard) → choose the
Partner organization → **Create app** (or open the existing one) → **Versions →
Create version**. **Integrations → Shopify** has a copy button for each value:

| Field | Value |
|---|---|
| **App URL** | `https://YOUR-APP.vercel.app/api/shopify/install` |
| **Embed app in Shopify admin** | ☐ off. The sign-in cookies are blocked inside that frame. |
| **Webhooks API version** | `2026-04`, the same as `SHOPIFY_API_VERSION` in `src/lib/shopify/admin.ts` |
| **Scopes** | the line from the card, see below |
| **Optional scopes** | empty |
| **Use legacy install flow** | ☐ off |
| **Redirect URLs** | `https://YOUR-APP.vercel.app/api/shopify/callback`, character for character, no slash at the end |

Press **Release**.

### 4b. Scopes

```
read_customers,write_customers,read_orders,write_orders,read_fulfillments,read_products,read_discounts,write_discounts,read_metaobjects
```

This is `SHOPIFY_SCOPES` in `src/lib/shopify/admin.ts`, where each one is
listed with its reason. Carts and the `checkouts/*` news need `read_orders`;
`read_checkouts` was asked for earlier and is not used by anything.

### 4c. Customer data

**API access → Protected customer data access**: the app needs customer data
plus the fields name, email, address and phone. Custom distribution needs no
review for it. The test in Integrations reads one customer and says in plain
words when Shopify still blocks a field.

### 4d. Install and connect

1. **Settings → Credentials** → paste Client ID and Client secret in
   **Integrations → Shopify**, press **Save keys**.
2. **Distribution → Custom distribution** → enter the store → open the install
   link. Shopify brings you back here, you sign in if needed, and the
   connection finishes by itself: news is switched on, products are copied and
   one customer is read as a test.
3. Already installed? Press **Connect** instead of using the link.

New keys wait next to the old ones until Shopify has accepted them, so a wrong
paste never breaks a running connection.

### 4e. After changing scopes

Release a new version, then press **Connect** once more and approve. Until then
the store keeps the old permissions, and the test names what is missing.

### 4f. Network policy (from 1 January 2027)

From 1 January 2027, 23:59 ET, an organization in which one app has no enforced
network policy cannot install its custom apps on other stores. Existing
installs keep working. **Dev Dashboard → Organization settings → Network
policies** → one policy per app → allow the cloud provider **AWS**, service
**EC2**, and the region that the card in Integrations names. Do it after the
connection works; a 403 in the test afterwards means the region is wrong.

---

## Step 5 — Vercel

Import the repo, then **Settings → Environment Variables**. Add all of these to
**Production, Preview and Development**:

| Variable | Where it came from | Required? |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Step 1d — Project URL | Yes |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Step 1d — anon / publishable | Yes |
| `SUPABASE_SERVICE_ROLE_KEY` | Step 1d — service_role / secret | Yes |
| `ENCRYPTION_KEY` | Step 2 — `openssl rand -hex 32` | Yes |
| `CRON_SECRET` **or** `AUTOMATION_CRON_SECRET` | Step 2 — you invent it (`openssl rand -hex 24`). Set one; each uses a different header. | Yes |
| `META_APP_ID`, `META_APP_SECRET` | Step 3 — only a fallback for what is saved in Integrations → Meta. Setups that already use them keep working. | No |
| `NEXT_PUBLIC_SITE_URL` | **This** project's Vercel domain — see the warning below | Yes |
| `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET` | Step 4 — only a fallback for what is saved in Integrations → Shopify. | No |

**Four traps with `NEXT_PUBLIC_SITE_URL`:**

- **Never leave the example value.** `.env.example` ships
  `https://your-app.vercel.app`, and copying that file into Vercel wholesale
  carries the placeholder through as a real value. It looks fine — it *is* a
  valid URL — but it is not your domain, so Shopify replies *"The redirect_uri
  is not whitelisted"*, and the Integrations screen prints webhook URLs on a
  domain you do not own. The app now refuses to start OAuth in that state and
  says so, and `/api/health` marks the variable failed rather than present.
- **Use *this* project's domain.** Find it in Vercel under **Settings →
  Domains**, or on the deployment card as *Assigned domains*. If you also had
  an older Wasify project deployed, its domain is a different app — pointing
  this variable (or your cron jobs) at the old one means the new app never
  receives anything while everything still looks like it returns `200 OK`.
- **No trailing slash.** `https://your-project.vercel.app` — not `…app/`
- **Use the stable production domain**, not a per-deployment preview URL like
  `your-project-mcbp5vubg-you.vercel.app`. That changes on every build, and it
  builds the Shopify redirect and webhook callbacks — if it drifts, OAuth breaks.

Chicken-and-egg: you do not know the domain until the first deploy. Deploy
once, copy the domain, add the variable, then trigger a new build.

### Making a new build pick up changed variables

`NEXT_PUBLIC_*` values are baked in at build time, so changing them has no
effect until the app is rebuilt.

Vercel's **Deployments → ⋯ → Redeploy** sometimes refuses with:

> *This deployment can not be redeployed. Please try again from a fresh commit.*

That is expected for older deployments. Just push any new commit to the branch
Vercel treats as production and it will build automatically with the current
variables:

```bash
git commit --allow-empty -m "Rebuild with updated environment variables"
git push
```

Then confirm with `https://YOUR-APP.vercel.app/api/health`.

### Verify

Open `https://YOUR-APP.vercel.app/api/health`. It tells you exactly what is
missing:

```json
{
  "ok": true,
  "summary": "All environment variables are set.",
  "cron": {
    "tick": "https://your-app.vercel.app/api/cron/tick",
    "daily": "https://your-app.vercel.app/api/cron/daily",
    "authHeader": "x-cron-secret: <your AUTOMATION_CRON_SECRET>",
    "headerName": "x-cron-secret",
    "usingVariable": "AUTOMATION_CRON_SECRET"
  }
}
```

If `ok` is `false`, `missing.required` names each variable and what it breaks.
It reports presence only — it never shows a value.

---

## Step 6 — Scheduling

### On Vercel Pro — nothing to schedule by hand

The repo ships a `vercel.json` with all three crons (tick every 15 minutes,
sync hourly, daily at 03:00). They deploy with the app; the **Crons** tab in
your Vercel project shows each run and its response.

One requirement: **an environment variable named exactly `CRON_SECRET` must
exist** — Vercel's scheduler authenticates by sending
`Authorization: Bearer <CRON_SECRET>` and cannot send any other header. If you
only set `AUTOMATION_CRON_SECRET` earlier, add `CRON_SECRET` too (any value,
`openssl rand -hex 24`; both may coexist), then redeploy.

If you also created cron-job.org jobs earlier, delete them once the Vercel
Crons tab shows green runs — duplicates are harmless (every sweep is
idempotent) but pointless.

### On Vercel Hobby — cron-job.org instead

Hobby only allows one cron run per day, far too coarse for a 45-minute cart
reminder. Delete `vercel.json` (Hobby rejects its `*/15` schedule at deploy
time) and create the jobs below at [cron-job.org](https://cron-job.org).

Create **two** jobs (plus the optional third).

### Job 1 — Wasify tick *(the important one)*

| Field | Value |
|---|---|
| Title | `Wasify tick` |
| URL | `https://YOUR-APP.vercel.app/api/cron/tick` |
| Schedule | **Every 15 minutes** — in the custom fields, minutes `0,15,30,45`, every hour, every day |
| Request method | `GET` |

Then open **Advanced** and add a header. **Which header depends on which
variable you set in Vercel:**

| If Vercel has… | Header key | Header value |
|---|---|---|
| `CRON_SECRET` | `Authorization` | `Bearer YOUR_SECRET` — the word `Bearer`, one space, then the secret |
| `AUTOMATION_CRON_SECRET` | `x-cron-secret` | `YOUR_SECRET` — the secret on its own, no prefix |

Not sure? `https://YOUR-APP.vercel.app/api/health` prints the exact line to use
under `cron.authHeader`.

Without the right header the endpoint returns `401` and nothing runs — but the
`401` body names the header it expected, so you are never guessing.

This job drives: COD reminders and no-reply cancellations, cart-recovery
reminders, automation waits, workflow waits, queued broadcasts, snooze wake-ups.

### Job 2 — Wasify daily

| Field | Value |
|---|---|
| Title | `Wasify daily` |
| URL | `https://YOUR-APP.vercel.app/api/cron/daily` |
| Schedule | Once a day, `03:00` |
| Request method | `GET` |
| Header | the same header you used for Job 1 |

This one does the Shopify backfill, nightly RFM scoring, segment refresh and
log pruning. It never sends a message.

### Job 3 — Wasify Shopify sync *(optional but recommended)*

| Field | Value |
|---|---|
| Title | `Wasify sync` |
| URL | `https://YOUR-APP.vercel.app/api/cron/sync` |
| Schedule | Once an hour |
| Request method | `GET` |
| Header | the same header you used for Job 1 |

The cron-safe twin of the **Sync now** button (which cannot be scheduled — it
needs a signed-in browser). Webhooks already deliver new orders and carts in
real time; this job is the safety net that re-reconciles anything a missed
webhook dropped, and it finishes a large store's history import by itself —
each run continues where the last stopped, so nobody has to keep pressing
Sync. Sync runs newest-first and skips unchanged rows, so on a quiet hour
this costs a handful of API reads and writes nothing.

### Checking it works

A successful run returns `200` with a body like:

```json
{"ok":true,"duration_ms":812,"results":{"cod":{"reminders":0,"cancelled":0},
"recovery":{"sent":0,"stopped":0},"automations":0,"flows":0,
"broadcasts":{"started":0,"sent":0},"snooze":{"woken":0}}}
```

All zeros is correct when there is nothing due.

- `401` → wrong header for the variable you set, or the value does not match.
  The response body names the header this deployment expects.
- `503` → neither `CRON_SECRET` nor `AUTOMATION_CRON_SECRET` is set in Vercel

Or test it yourself:

```bash
# if you set CRON_SECRET
curl -i -H "Authorization: Bearer YOUR_SECRET" \
  https://YOUR-APP.vercel.app/api/cron/tick

# if you set AUTOMATION_CRON_SECRET
curl -i -H "x-cron-secret: YOUR_SECRET" \
  https://YOUR-APP.vercel.app/api/cron/tick
```

### Notes

- **Every 15 minutes is the recommended floor.** More often is harmless (every
  sweep is idempotent — running twice never double-sends) but pointless.
- cron-job.org times out long requests. If a run times out, the Vercel function
  usually finishes anyway, and if it does not the next tick resumes where it
  stopped. A red entry now and then is not data loss.
- Hobby has a monthly invocation allowance. Every 15 min ≈ 2,900 calls/month,
  comfortably inside it. Every minute ≈ 43,000.

---

## Step 7 — Connect Meta

**Integrations → Meta**. The card leads through it:

1. Paste **App ID**, **App secret** and **System User token** → **Save and
   check**. It says when the token ends and names every missing permission.
2. **Find my accounts** → choose the WhatsApp number, the Page and the dataset,
   and press **Use this** for each. If one is not listed, choose *Type the ID
   myself*. Each is tested first and saved only if it works. The Page news and
   the WhatsApp account are subscribed by the app.
3. The one step that Meta leaves to a person: app → **Use cases → WhatsApp →
   Customize → Production setup → Configure webhooks** → paste **Callback URL**
   and **Verify token** from the card → **Verify and save** → switch on
   **messages**.
4. **Test everything**. Every line is green or says what to do.
5. **Send test message** to your own number. Write to the business number from
   it first: outside the 24-hour window Meta accepts templates only.

**The number is never registered or moved by itself.** While other software
still sends from it, leave *Register the number* alone: it ends the connection
of the other software at once.

**Real leads.** Meta's testing tool
([Lead Ads Testing Tool](https://developers.facebook.com/tools/lead-ads-testing))
only proves the connection. The real proof is a lead from a person who has **no
role** on the app, sent through a published form after the app is published. If
that lead arrives by the 15-minute check but not at once, the Page news is not
delivered; if it does not arrive at all, a permission is missing. Receiving
leads is switched on in **Leads → Setup**.

---

## Step 8 — Shopify features

The store itself is connected in Step 4d. Then, if you use them:

- **Integrations → COD order confirmation → Configure** — turn it on, pick your
  approved templates, set the reminder hours.
- **Integrations → Abandoned cart recovery → Configure** — turn it on, set the
  delays, pick templates and an optional discount.

Both stay off until you enable them, so nothing is sent by accident.

### Order confirmation via Shopify Flow *(optional)*

A WhatsApp confirmation with a track-your-order button on every new order,
fired by Shopify Flow rather than a webhook.

1. **Vercel** → add `FLOW_SECRET` (`openssl rand -hex 24`), redeploy.
2. **Meta** → create a template with three body variables ({{1}} first name,
   {{2}} order number, {{3}} total) and a **Dynamic URL** button. The button's
   base URL depends on the **Track button clicks** choice in step 3 — the
   customer lands on their order-status page either way:

   | Track clicks | Button base URL | Path of the tap |
   |---|---|---|
   | ✅ on | `https://YOUR-APP.vercel.app/o/{{1}}` | invisible 302 through the app (click recorded) → order page |
   | ☐ off | `https://YOUR-STORE.com/{{1}}` (the domain your order pages live on) | straight to the order page — the app is never in the path |
3. **Wasify** → Integrations → **Order confirmation (Shopify Flow)** →
   Configure → enable it and pick the template.
4. **Shopify admin** → **Flow → Create workflow**:
   - Trigger: **Order created**
   - Action: **Send HTTP request** — method `POST`, URL
     `https://YOUR-APP.vercel.app/api/flow/order-confirmation`, header
     `Authorization: Bearer <FLOW_SECRET>`, body:

   ```json
   {
     "order_id": "{{ order.legacyResourceId }}",
     "order_name": "{{ order.name }}",
     "first_name": "{{ order.customer.firstName }}",
     "phone": "{{ order.customer.phone | default: order.billingAddress.phone }}",
     "total": "{{ order.totalPriceSet.shopMoney.amount }}",
     "currency": "{{ order.totalPriceSet.shopMoney.currencyCode }}",
     "status_url": "{{ order.statusPageUrl }}",
     "shop": "{{ shop.myshopifyDomain }}",
     "country_code": "{{ order.billingAddress.countryCode }}"
   }
   ```

The endpoint answers `200` with a `skipped` reason for anything a retry cannot
fix — invalid phone, duplicate order, feature off — so Flow never retry-storms.
One link per order (`UNIQUE (shop, order_id)`), and `/o/<code>` records the
click before redirecting to the order status page.

### Back-in-stock alerts *(optional)*

Customers sign up on an out-of-stock product page (the theme widget calls
`POST /api/stock/subscribe`); when Shopify Flow reports a restock, pending
subscribers get a WhatsApp with a buy link. Alerts are **per variant** — the
M-size subscriber is never pinged when only L restocks.

1. **Meta** → two templates, submitted together so they review in parallel.
   Category Utility, 2 body variables ({{1}} name, {{2}} product), Dynamic URL
   button with base `https://YOUR-APP.vercel.app/s/{{1}}`:
   - `back_in_stock_en` (en) — "Hi {{1}}, good news! {{2}} is available again…"
   - `back_in_stock_es` (es) — "¡Hola {{1}}! Buenas noticias. {{2}} ya está disponible…"

   > Meta often reclassifies these as **Marketing** (no active order, promotes
   > a product). Marketing conversations cost more than utility in Spain —
   > budget for that and don't be surprised.

2. **Shopify Flow** → trigger **Product variant inventory quantity changed**
   → condition: quantity is above 0 → action **Send HTTP request**:
   - `POST https://YOUR-APP.vercel.app/api/flow/inventory-restock`
   - Header `Authorization: Bearer <FLOW_SECRET>` (the same secret as order
     confirmation — do NOT reuse the cron secrets)
   - Body: `{ "variant_id": "{{ productVariant.legacyResourceId }}",
     "product_id": "…", "available": "{{ productVariant.inventoryQuantity }}",
     "shop": "{{ shop.myshopifyDomain }}" }`

3. Optional env: `STOCK_ALERT_ORIGINS` (storefront domains allowed to call the
   subscribe endpoint) and `KLAVIYO_PRIVATE_KEY` (email backup profile push).

4. **Theme widget** — a complete drop-in lives at
   [`storefront/back-in-stock.liquid`](storefront/back-in-stock.liquid):
   sold-out detection per variant, the bell button / link, the drawer with
   multi-select chips, consent checkbox and honeypot, posting the exact
   payload the endpoint expects. Install: Themes → Edit code → Snippets →
   new snippet `back-in-stock` → paste the file → in the product template
   below the buy buttons add `{% render 'back-in-stock', product: product %}`
   → set `wbis_app_url` at the top of the snippet to your deployment.

**Flood control is built in:** each restock messages at most **3 subscribers
per unit** that came in, FIFO. With 200 pending and 5 units restocked, 15 are
messaged and 185 stay pending for the next restock — because 195 people
landing on an already-sold-out page press block/report, and that sinks the
WhatsApp quality rating for everything else this app sends.

**Turning recovery on will not blast your history.** A sequence only ever
*starts* for a cart younger than **Max cart age** (default 24 hours) — older
checkouts imported by the sync are marked *Too old — not messaged* on the
carts page and stay that way. Once a fresh cart's first reminder has been
sent, its later reminders follow your delays normally, even past the window —
reminder 3 at 48 hours is the design. The age is always measured from when
the customer abandoned the cart, never from when the data reached Wasify.

### Building the cart-recovery template in Meta

One rule matters more than the rest: **the button URL type must be `Dynamic`,
not `Static`.**

| Field | Value | Why |
|---|---|---|
| Type of variable | `Number` | Positional `{{1}}` — what Wasify sends |
| Body | `Hi *{{1}}*, …` | Map `{{1}}` to *First name* in Wasify |
| Variable sample | a real first name, e.g. `Ana` | Meta reviews the sample; `Dear` reads as "Hi *Dear*" |
| Footer | include `Reply STOP to opt out` | Matches the STOP keywords Wasify honours |
| Button → URL type | **`Dynamic`** | Meta substitutes a **suffix** onto the base URL |
| Button → Website URL | `https://your-store.com/{{1}}` | Wasify appends the checkout path and query |
| Button → URL sample | `cart/c/abc123?key=xyz` | Any plausible path |

A `Static` button pointing at your home page fails twice over: Meta rejects the
send with **#132012** (a static button accepts no parameter), and even if it
went through, the customer would land on the home page with an **empty cart** —
which is the entire point of the reminder.

Wasify reads the shape of the approved template before sending, so a static
button is reported as a configuration error rather than a wall of failures.

### Testing it without waiting

**Integrations → Shopify → Test cart reminder** lists your recent abandoned
checkouts and fires reminder 1, 2 or 3 at one of them immediately — the same
template, cart link and discount the timer would use, so a pass means the real
thing works.

It does **not** advance the sequence, so testing never consumes a reminder the
customer should still receive, and it works before `Enable cart recovery` is
switched on. It does send a real message to a real customer, so test against
your own number first.

A failed reminder no longer counts as sent either: the stage stays due and
retries on the next tick (up to five attempts), so correcting a template also
rescues the carts already in flight.

Each reminder needs **one** template. The Spanish field is optional — add it
only if you serve Spanish-speaking customers, and Wasify picks it by the
customer's locale.

---

## Troubleshooting

| Symptom | Cause |
|---|---|
| Deploy fails: *"Hobby accounts are limited to daily cron jobs"* | The shipped `vercel.json` needs Vercel **Pro**. On Hobby, delete the file and use cron-job.org (Step 6). |
| *"This deployment can not be redeployed. Please try again from a fresh commit."* | Vercel will not rebuild an older deployment. Push any commit (`git commit --allow-empty -m "rebuild"`) — the new build picks up your current environment variables. |
| Env var changed but the app behaves as before | `NEXT_PUBLIC_*` values are baked in at build time. A rebuild is required, not just saving the variable. |
| Everything looks fine but nothing reaches the app | The URL points at a different project. Check `NEXT_PUBLIC_SITE_URL` and your cron jobs against **Settings → Domains** for *this* project. |
| Deploy fails: *maxDuration must be between 1 and 60* | The cron and import routes declare 300s, which needs Vercel **Pro**. On Hobby, lower them to 60. |
| Vercel crons run but every one is `401` | Vercel authenticates with `Authorization: Bearer <CRON_SECRET>` and only when a variable named exactly `CRON_SECRET` exists. `AUTOMATION_CRON_SECRET` alone does not cover the built-in crons — add `CRON_SECRET` and redeploy. |
| Deploy fails: *`vercel.json` schema validation failed … should NOT have additional property* | Vercel rejects any key it does not recognise, including comment-style keys like `_note`. JSON has no comments. Strip the offending key. |
| WhatsApp webhook returns `503` | No App secret is known. Save it in **Integrations → Meta** (or set `META_APP_SECRET`). This is deliberate: an unverified webhook would let anyone who knows the URL inject messages into your inbox. |
| WhatsApp webhook returns `401` | The App secret belongs to another Meta app than the one that sends the news. |
| Webhook verification fails in Meta | The verify token does not match. Copy it again from **Integrations → Meta**, step 4. |
| Shopify OAuth: *"redirect_uri is not whitelisted"* | Read the `redirect_uri=` in the failing URL's address bar — it is exactly what Shopify was asked to accept. If it says `your-app.vercel.app`, `NEXT_PUBLIC_SITE_URL` is still the example value (Step 5). Otherwise **Redirect URLs** in the app version is empty or does not match it character-for-character — including the trailing slash. Both sides must agree. See Step 4a. |
| Shopify returns to `/api/shopify/callback` and the page shows **HTTP ERROR 500** | The OAuth handshake worked — the failure is storing the result. Almost always `ENCRYPTION_KEY` or `SUPABASE_SERVICE_ROLE_KEY` missing from Vercel. The callback now redirects back to Integrations with the variable named instead of a blank 500; `/api/health` reports the same thing. |
| Shopify answers `403` to everything | The network policy of the app does not allow this server. See Step 4f. |
| Scopes list looks short — no `read_orders` or `read_discounts` | Expected. Shopify collapses an implied read scope into its write counterpart, so `write_orders` covers `read_orders` and `write_discounts` covers `read_discounts`. |
| Orders appear but products and abandoned carts stay at 0 | Was the REST Admin API, which Shopify closed to apps created after 1 April 2025 — orders still arrived because they come in on a webhook, while everything needing a backfill returned nothing, silently. The backfill is GraphQL now, and **Sync now** reports the real error instead of a cheerful zero. |
| Shopify connects, but no orders or carts arrive | A webhook could not be registered because its scope was missing. **Test Shopify** names it. Release a version with the scope (Step 4b), then press **Connect** again. |
| Cart reminders fail with *#132012* | Usually the template's button is **Static**. Cart recovery needs a **Dynamic** URL button — Meta substitutes only a suffix onto the base URL. See Step 8. Also check every `{{n}}` is mapped to a value. |
| Cart reminder link goes to the home page, cart empty | Same cause: a static button URL. The customer's checkout link is passed as the button's suffix, which only a dynamic button accepts. |
| Cart reminders send with no discount code | `write_discounts` was not granted. Release the version, then press **Connect** in Integrations → Shopify. |
| Shopify admin shows the app in a frame and login loops | **Embed app in Shopify admin** is ticked. Untick it — this app is not embedded, and its cookies are blocked inside that iframe. |
| Cron returns `401` | Usually the wrong header for the variable you set: `CRON_SECRET` needs `Authorization: Bearer <secret>`, `AUTOMATION_CRON_SECRET` needs `x-cron-secret: <secret>`. The `401` body names the right one. |
| Cart reminders never send | Recovery not enabled, no template set for that stage, or no cron job runs (Step 6). |
| Templates will not send | Only **Approved** templates can be sent. Press **Sync from Meta** on the Templates screen. |
| Login says *"Invalid login credentials"* right after signup | Email confirmation is on — check your inbox, or turn it off in Supabase → Authentication → Providers → Email. |

Whatever the symptom, `https://YOUR-APP.vercel.app/api/health` is the first
place to look.
