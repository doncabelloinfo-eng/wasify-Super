import { secretOf, type B2bConfig } from '@/lib/b2b/config'
import { ok, problem, todo, type Check } from '@/lib/checks'
import { fetchNumberLimit, fetchPhoneNumberInfo, fetchSubscribedApps, graphFetch } from '@/lib/whatsapp/graph'
import { appToken, metaApp } from './app'
import { isRegistered } from './choose'
import { META_PERMISSIONS } from './permissions'
import { inspectToken, missingPermissions } from './token'

const DAY = 86_400_000
const NEW_TOKEN = 'Business settings > System users > your System User > Generate token: choose the app, tick every permission from step 1, copy the token and paste it in step 2.'
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Madrid' })

/** Every part of the Meta connection, asked at Meta now. Works for a connection made before this screen existed too. */
export async function checkMeta(db: any, userId: string, row: any, b2b: B2bConfig, site: string | null): Promise<Check[]> {
  const app = metaApp(row)
  const asApp = appToken(app)
  const groups = await Promise.all([appAndToken(), whatsapp(), leads(), quality()])
  return groups.flat()

  async function appAndToken(): Promise<Check[]> {
    if (!asApp) return [todo('app', 'App ID and secret', app.appSecret ? 'The App ID is missing.' : 'Not saved yet.', 'Do step 1 and 2 below.')]
    if (!app.token) {
      const res = await graphFetch(app.appId!, asApp, { query: { fields: 'name' } })
      return [
        res.ok ? ok('app', 'App ID and secret', `${res.data.name ?? 'The app'} answers.`) : problem('app', 'App ID and secret', res.error.message, 'Copy both again from App settings > Basic in the Meta app.'),
        todo('token', 'System User token', 'Not saved yet.', 'Do step 2 below.'),
      ]
    }
    const res = await inspectToken(app, app.token)
    if (!res.ok) return [problem('token', 'System User token', res.error, NEW_TOKEN)]
    const { info } = res
    await db.from('whatsapp_config').update({ meta_token_expires_at: info.expiresAt }).eq('user_id', userId)

    const left = info.expiresAt ? Date.parse(info.expiresAt) - Date.now() : Infinity
    const missing = missingPermissions(info.scopes)
    return [
      ok('app', 'App ID and secret', 'They belong together and match the token.'),
      left < 7 * DAY ? problem('token', 'System User token', `It ends on ${day(info.expiresAt!)}.`, NEW_TOKEN)
        : info.type === 'USER' ? problem('token', 'System User token', 'This is the token of a person. It stops when that person changes the password or leaves.', NEW_TOKEN)
        : ok('token', 'System User token', info.expiresAt ? `Valid until ${day(info.expiresAt)}. You get a warning a week before.` : 'Valid, and it never ends.'),
      missing.length
        ? problem('permissions', 'Permissions', `Missing: ${missing.map((p) => `${p} (${META_PERMISSIONS[p]})`).join(', ')}.`, `Add them to the app under Use cases, then: ${NEW_TOKEN}`)
        : ok('permissions', 'Permissions', 'All of them are there.'),
    ]
  }

  async function whatsapp(): Promise<Check[]> {
    const token = secretOf(row?.access_token)
    if (!row?.phone_number_id || !token) return [todo('number', 'WhatsApp number', 'No number is chosen.', 'Choose it in step 3.')]
    const [phone, tier, news, addresses, last] = await Promise.all([
      fetchPhoneNumberInfo(row.phone_number_id, token),
      fetchNumberLimit(row.phone_number_id, token),
      row.waba_id ? fetchSubscribedApps(row.waba_id, token) : null,
      asApp ? graphFetch<{ data: any[] }>(`${app.appId}/subscriptions`, asApp) : null,
      db.from('whatsapp_webhook_events').select('created_at').eq('user_id', userId).in('event_type', ['messages', 'statuses']).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    ])
    await db.from('whatsapp_config').update({
      connection_status: phone.ok ? 'connected' : 'error', connection_error: phone.ok ? null : phone.error.message, last_verified_at: new Date().toISOString(),
      ...(phone.ok ? { quality_rating: phone.data.quality_rating ?? null, verified_name: phone.data.verified_name, display_phone_number: phone.data.display_phone_number } : {}),
      ...(tier ? { messaging_tier: tier } : {}),
    }).eq('user_id', userId)
    if (!phone.ok) return [problem('number', 'WhatsApp number', phone.error.message, 'Generate a new token (step 1) and paste it (step 2).')]

    const checks: Check[] = [isRegistered(phone.data)
      ? ok('number', 'WhatsApp number', `${phone.data.display_phone_number} · ${phone.data.verified_name}`)
      : problem('number', 'WhatsApp number', `${phone.data.display_phone_number} is not registered for this kind of connection, so it cannot send.`, 'If no other software needs it any more, open "Register the number" below.')]

    /* our app on the WhatsApp account */
    const label = 'WhatsApp news for this app'
    const subscribed = (news?.ok ? (news.data?.data ?? []) : []).map((s: any) => ({ id: String(s.whatsapp_business_api_data?.id ?? ''), name: s.whatsapp_business_api_data?.name ?? 'an unnamed app', elsewhere: s.override_callback_uri as string | undefined }))
    const ours = subscribed.find((s: any) => s.id === app.appId)
    const others = subscribed.filter((s: any) => s !== ours).map((s: any) => s.name)
    if (!news) checks.push(problem('news', label, 'The WhatsApp account of the number is not known.', 'Choose the number again in step 3.'))
    else if (!news.ok) checks.push(problem('news', label, news.error.message, 'Choose the number again in step 3.'))
    else if (!app.appId && others.length) checks.push(ok('news', label, `Switched on for: ${others.join(', ')}. Which one is this app shows once the App ID is saved.`))
    else if (!ours) checks.push(problem('news', label, others.length ? `Only other apps receive it: ${others.join(', ')}.` : 'No app receives it.', 'Choose the number again in step 3.'))
    else if (ours.elsewhere && site && !ours.elsewhere.startsWith(site)) checks.push(problem('news', label, `This number sends its news to ${ours.elsewhere}.`, 'Choose the number again in step 3.'))
    else checks.push(ok('news', label, others.length ? `Switched on. Other apps that receive the same messages: ${others.join(', ')}.` : 'Switched on. No other app receives the messages.'))

    /* the address, which only a person can set */
    const here = site ? `${site}/api/whatsapp/webhook` : null
    const set = addresses?.ok ? (addresses.data.data ?? []).find((s) => s.object === 'whatsapp_business_account') : null
    const at = last.data?.created_at as string | undefined
    const byHand = 'Do step 4 below: paste the address and the verify token in the Meta app and tick "messages".'
    const fields = (set?.fields ?? []).map((f: any) => (typeof f === 'string' ? f : f.name))
    if (set && here && set.callback_url !== here) checks.push(problem('address', 'Address for WhatsApp messages', `The Meta app sends them to ${set.callback_url}.`, byHand))
    else if (set && fields.length && !fields.includes('messages')) checks.push(problem('address', 'Address for WhatsApp messages', 'The address is right, but "messages" is not ticked.', byHand))
    else if (at) checks.push(ok('address', 'Address for WhatsApp messages', `Set. The last news came on ${day(at)}.`))
    else if (set) checks.push(todo('address', 'Address for WhatsApp messages', 'Set, but nothing has arrived yet.', 'Write a WhatsApp message to the number to try it.'))
    else checks.push(todo('address', 'Address for WhatsApp messages', 'Nothing has arrived yet.', byHand))
    return checks
  }

  async function leads(): Promise<Check[]> {
    const token = secretOf(b2b.page_access_token)
    if (!b2b.page_id || !token) return [todo('page', 'Facebook Page and lead forms', 'No Page is chosen.', 'Choose it in step 3.')]
    const [forms, news, addresses] = await Promise.all([
      graphFetch<{ data: any[] }>(`${b2b.page_id}/leadgen_forms`, token, { query: { fields: 'id,name', limit: '50' } }),
      graphFetch<{ data: any[] }>(`${b2b.page_id}/subscribed_apps`, token),
      asApp ? graphFetch<{ data: any[] }>(`${app.appId}/subscriptions`, asApp) : null,
    ])
    if (!forms.ok) return [problem('page', 'Facebook Page and lead forms', forms.error.message, 'Generate a new token (step 1) and paste it (step 2).')]
    const count = forms.data.data?.length ?? 0
    const checks: Check[] = [ok('page', 'Facebook Page and lead forms', `${b2b.page_name ?? 'The Page'}: ${count ? `${count} lead forms can be read` : 'no lead form yet'}.`)]

    const chosen = b2b.lead_form_id ? (forms.data.data ?? []).some((f) => String(f.id) === b2b.lead_form_id) : false
    const box = (use: string) => b2b.lead_form_boxes.some((b) => b.use === use)
    checks.push(!b2b.lead_form_id ? todo('form', 'Lead form', 'No form is chosen, so no lead is taken.', 'Choose it in Leads > Setup.')
      : !chosen ? problem('form', 'Lead form', `"${b2b.lead_form_name}" is no longer on this Page.`, 'Choose the right form in Leads > Setup.')
      : !box('contact') ? problem('form', 'Lead form', `"${b2b.lead_form_name}": no checkbox is known as the permission for WhatsApp and email, so nobody is messaged.`, 'Look at the checkboxes in Leads > Setup.')
      : ok('form', 'Lead form', `"${b2b.lead_form_name}". ${box('call') ? 'The permission for calls is read from its own checkbox.' : 'It has no checkbox for calls, so nobody may be called by an AI.'}`))

    const mine = news.ok && (news.data.data ?? []).some((s) => (!app.appId || String(s.id) === app.appId) && (s.subscribed_fields ?? []).includes('leadgen'))
    const page = addresses?.ok ? (addresses.data.data ?? []).find((s) => s.object === 'page') : null
    const here = !!site && page?.callback_url === `${site}/api/meta/webhook`
    checks.push(mine && (here || !addresses?.ok)
      ? ok('leadnews', 'New leads within seconds', 'Switched on.')
      : problem('leadnews', 'New leads within seconds', page && !here ? `The Meta app sends Page news to ${page.callback_url}.` : 'Not switched on. Leads arrive with the 15-minute check only.', 'Choose the Page again in step 3.'))

    const polled = b2b.last_polled_at ? Date.parse(b2b.last_polled_at) : 0
    checks.push(!b2b.intake_enabled ? todo('poll', 'Check for missed leads', 'Receiving leads is switched off.', 'Switch on "Receive leads" in Leads > Setup.')
      : b2b.last_error ? problem('poll', 'Check for missed leads', b2b.last_error, 'Generate a new token (step 1) and paste it (step 2).')
      : Date.now() - polled < 45 * 60_000 ? ok('poll', 'Check for missed leads', 'Runs every 15 minutes.')
      : problem('poll', 'Check for missed leads', 'It has not run in the last 45 minutes.', 'Vercel > Settings > Environment Variables: add CRON_SECRET, then redeploy.'))
    return checks
  }

  async function quality(): Promise<Check[]> {
    const token = secretOf(b2b.capi_access_token)
    if (!b2b.dataset_id || !token) return [todo('dataset', 'Lead quality back to Meta', 'No dataset is chosen.', 'Choose it in step 3.')]
    const set = await graphFetch(b2b.dataset_id, token, { query: { fields: 'id,name' } })
    return [set.ok
      ? ok('dataset', 'Lead quality back to Meta', `${set.data.name ?? b2b.dataset_id} can be reached. ${b2b.capi_enabled ? 'Sending is switched on.' : 'Sending is switched off in Leads > Setup.'}`)
      : problem('dataset', 'Lead quality back to Meta', set.error.message, 'Generate a new token (step 1) and paste it (step 2).')]
  }
}
