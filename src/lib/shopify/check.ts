import { ok, problem, todo, type Check } from '@/lib/checks'
import { adminGraphql, missingScopes, RECONNECT, SCOPE_REASONS, withToken, type AdminResult, type ShopifyConfig } from './admin'
import { appToConnect } from './app'
import { listShopifyWebhooks, WEBHOOK_TOPICS } from './webhooks'

/** Vercel's name of a server region, and the AWS one Shopify's allowlist asks for. */
const AWS_REGIONS: Record<string, string> = {
  arn1: 'eu-north-1', bom1: 'ap-south-1', cdg1: 'eu-west-3', cle1: 'us-east-2', cpt1: 'af-south-1', dub1: 'eu-west-1', dxb1: 'me-central-1',
  fra1: 'eu-central-1', gru1: 'sa-east-1', hkg1: 'ap-east-1', hnd1: 'ap-northeast-1', iad1: 'us-east-1', icn1: 'ap-northeast-2',
  kix1: 'ap-northeast-3', lhr1: 'eu-west-2', pdx1: 'us-west-2', sfo1: 'us-west-1', sin1: 'ap-southeast-1', syd1: 'ap-southeast-2', yul1: 'ca-central-1',
}

/** Where this server's calls to Shopify come from. */
export function serverRegion(vercel = process.env.VERCEL_REGION): { vercel: string; aws: string | null } | null {
  return vercel ? { vercel, aws: AWS_REGIONS[vercel] ?? null } : null
}

const NEW_VERSION = 'Dev Dashboard > your app > Versions > Create version: paste the permission list from step 1, press Release, then press Connect here again.'

/** Why Shopify said no, in plain words. */
export function shopifyRefusal(res: { error: string; status?: number }): { detail: string; fix: string } {
  const text = res.error
  if (res.status === 403 && !/not approved|access denied/i.test(text)) {
    const aws = serverRegion()?.aws
    return {
      detail: 'Shopify refused the call because of where it came from (403). The IP allowlist of the app does not include this server.',
      fix: `Dev Dashboard > Organization settings > Network policies: open the policy of this app and allow AWS, service EC2${aws ? `, region ${aws}` : ''}. It can take 30 minutes to count.`,
    }
  }
  if (res.status === 401) return { detail: 'Shopify no longer accepts the saved connection. The app was removed or its secret was changed.', fix: 'Press Connect once more.' }
  if (res.status === 402 || res.status === 423) return { detail: 'The store is paused, frozen or locked at Shopify.', fix: 'Open the Shopify admin of the store and solve what it shows there, usually the bill.' }
  if (/not approved to (access|use)/i.test(text)) {
    const field = /not approved to use the (\w+) field/i.exec(text)?.[1]
    return {
      detail: `Shopify does not let this app read ${field ? `the ${field.replace(/([A-Z])/g, ' $1').toLowerCase()} of customers` : 'customers'} (protected customer data).`,
      fix: 'Dev Dashboard > your app > Settings > Access requests > Protected customer data access > Manage: choose Level 1 and Level 2 with name, email, phone and address, and save. ' +
        'If the app belongs to the organization of the store itself, it can only read them on the Grow plan or higher: make the app in your Partner organization instead.',
    }
  }
  if (/access denied|ACCESS_DENIED/i.test(text)) return { detail: `A permission is missing. Shopify says: ${firstMessage(text)}`, fix: NEW_VERSION }
  if (/throttled/i.test(text)) return { detail: 'Shopify is busy with this store right now.', fix: 'Wait a minute and test again.' }
  return { detail: `Shopify answered: ${firstMessage(text)}`, fix: 'Test again in a few minutes. If it stays, press Connect once more.' }
}

function firstMessage(text: string): string {
  try {
    const json = JSON.parse(text)
    return String((Array.isArray(json) ? json[0]?.message : json?.message ?? json) ?? text).slice(0, 240)
  } catch {
    return text.slice(0, 240)
  }
}

const CUSTOMER = `{ customers(first: 1, sortKey: UPDATED_AT, reverse: true) {
  nodes { id firstName lastName email phone defaultAddress { address1 } }
} }`

/** Every part of the Shopify connection, asked at Shopify now. */
export async function checkShopify(db: any, row: ShopifyConfig | null, site: string | null): Promise<Check[]> {
  const app = appToConnect(row)
  if (!app) return [todo('app', 'App keys', 'No Shopify app is saved yet.', 'Do steps 1 to 3 below.')]
  const checks: Check[] = [
    app.source === 'pending'
      ? todo('app', 'App keys', 'Saved. Shopify has not confirmed them yet.', 'Press Connect.')
      : ok('app', 'App keys', app.source === 'env' ? 'Taken from the server settings.' : 'Saved.'),
  ]

  const config = await withToken(row)
  if (!row || !config) {
    // A token that ended a moment ago: the row in hand still says connected.
    checks.push(row?.connection_status === 'error' || row?.access_token
      ? problem('store', 'Store', row?.connection_error ?? RECONNECT, 'Press Connect.')
      : todo('store', 'Store', 'No store is connected.', 'Type the store address and press Connect.'))
    return checks
  }

  const domain = config.store_domain
  const ask = <T = any>(query: string): Promise<AdminResult<T>> => adminGraphql<T>(domain, config.token, query)
  const [shop, customer, hooks, saved] = await Promise.all([
    ask('{ shop { name } currentAppInstallation { accessScopes { handle } } }'),
    ask(CUSTOMER),
    listShopifyWebhooks(domain, config.token),
    db.from('shopify_products').select('id', { count: 'exact', head: true }).eq('user_id', config.user_id),
  ])

  if (!shop.ok) {
    const why = shopifyRefusal(shop)
    checks.push(problem('store', 'Store', why.detail, why.fix))
    return checks // nothing else can work, and saying so five times helps nobody
  }
  checks.push(ok('store', 'Store', `${shop.data.shop.name} answers.`))

  const missing = missingScopes((shop.data.currentAppInstallation?.accessScopes ?? []).map((s: any) => s.handle).join(','))
  checks.push(missing.length
    ? problem('scopes', 'Permissions', `Missing: ${missing.map((s) => `${s} (${SCOPE_REASONS[s]})`).join(', ')}.`, NEW_VERSION)
    : ok('scopes', 'Permissions', 'All of them are granted.'))

  if (!customer.ok) {
    const why = shopifyRefusal(customer)
    checks.push(problem('customers', 'Customer name, email, phone and address', why.detail, why.fix))
  } else {
    checks.push(customer.data.customers?.nodes?.length
      ? ok('customers', 'Customer name, email, phone and address', 'One customer was read as a test. Nothing of it was saved.')
      : todo('customers', 'Customer name, email, phone and address', 'Shopify allows it, but the store has no customer to test with.'))
  }

  const address = site ? `${site}/api/shopify/webhook` : null
  const have = new Set(hooks.filter((h) => h.address === address).map((h) => h.topic))
  const gaps = WEBHOOK_TOPICS.filter((t) => !have.has(t))
  checks.push(gaps.length
    ? problem('webhooks', 'News from Shopify (webhooks)', `${have.size} of ${WEBHOOK_TOPICS.length} are switched on. Missing: ${gaps.join(', ')}.`, 'Press "Switch on news". If one stays missing, its permission is missing too.')
    : ok('webhooks', 'News from Shopify (webhooks)', `All ${WEBHOOK_TOPICS.length} are switched on.`))

  checks.push(saved.count
    ? ok('products', 'Products', `${saved.count} ${saved.count === 1 ? 'product is' : 'products are'} saved here.`)
    : todo('products', 'Products', 'No product is saved here yet.', 'Press "Get products".'))

  return checks
}
