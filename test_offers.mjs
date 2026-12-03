import assert from 'node:assert/strict'
import test from 'node:test'
import { bundle, open } from './fixture.mjs'

const script = await bundle(`
  import App from './index.jsx'
  createRoot(document.getElementById('root')).render(<App appId={42} token="fixture"/>)
`)

// The platform's own answer shapes (backend/app/routes/connect_offers.py).
// delivered_to stays null while their Möbius hasn't confirmed receiving it.
const sentView = (id, handle, status = 'pending', agent = false, deliveredTo = 'their.example.test') => ({
  id, handle, agent, status, delivered_to: deliveredTo, created_at: 1, expires_at: 4102444800,
})
const receivedView = (id, fromHandle, status = 'pending', agent = false) => ({
  id, from_handle: fromHandle, from_host: 'their.example.test', agent, status, received_at: 1, expires_at: 4102444800,
})
const GONE_OFFER = { status: 404, body: { detail: 'No such access offer.' } }
const MISSING_ROUTE = { status: 404, body: { detail: 'Not Found' } }

// Lists answer from `state`; `write` answers everything else.
function server(state, write = () => undefined) {
  return request => {
    // `hostsGate` and `offersGate` hold those lists back as `outboundGate` does.
    if (request.method === 'GET' && request.path === '/api/connect/hosts') {
      return Promise.resolve(state.hostsGate).then(() => state.hostsDown ? { status: 503 } : { body: { hosts: state.hosts || [] } })
    }
    if (request.method === 'GET' && request.path === '/api/connect/outbound') {
      // `outboundGate` holds the machines list back; `outboundDown` fails it;
      // `agentAccess: false` stops offering full access.
      return Promise.resolve(state.outboundGate).then(() => state.outboundDown
        || { body: { connections: state.connections || [], agent_access: state.agentAccess ?? true } })
    }
    if (request.method === 'GET' && request.path === '/api/connect/offers') {
      return Promise.resolve(state.offersGate).then(() => {
        if (state.offersDown) return { status: 503 }
        return state.offers ? { body: state.offers } : { status: 404 }
      })
    }
    if (request.method === 'GET' && request.path.startsWith('/api/connect/browser-access')) return { status: 404 }
    return write(request)
  }
}

test('granting by @handle sends an offer, lists it as waiting, and withdraws it', async () => {
  const state = { offers: { sent: [], received: [] } }
  const { browser, page, requests } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers') {
      state.offers.sent = [sentView('co_1', 'bob', 'pending', true)]
      return { body: sentView('co_1', 'bob', 'pending', true) }
    }
    if (request.method === 'DELETE' && request.path === '/api/connect/offers/sent/co_1') {
      state.offers.sent = []
      return { body: { ok: true } }
    }
  }))
  try {
    await page.getByRole('button', { name: 'Grant access' }).click()
    assert.equal(await page.getByRole('button', { name: 'By @handle' }).getAttribute('aria-pressed'), 'true')
    const send = page.getByRole('button', { name: 'Send offer' })
    assert.equal(await send.isDisabled(), true)
    await page.getByLabel('Their Möbius @handle').fill('@bob')
    await page.getByRole('checkbox', { name: /Full access/ }).check()
    await send.click()
    await page.getByText('Waiting for @bob to accept in their Connect · Full access.').waitFor()
    const post = requests.find(item => item.method === 'POST' && item.path === '/api/connect/offers')
    assert.deepEqual(post.body, { handle: '@bob', agent: true })
    await page.getByText(/Offer sent to @bob/).waitFor()

    await page.getByRole('button', { name: 'Withdraw' }).click()
    // The platform answers {ok:true} whether or not they had accepted first.
    await page.getByText('The offer to @bob is no longer waiting. If they already accepted it, withdrawing doesn’t remove their access; end it with Revoke access on their machine under “Can control this Möbius”.').waitFor()
    await page.getByText('No machines have access.').waitFor()
  } finally { await browser.close() }
})

test('an offer received from @handle can be accepted into Machines you control', async () => {
  const state = { offers: { sent: [], received: [{ id: 'co_2', from_handle: 'ana', agent: true, status: 'pending' }] } }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers/received/co_2/accept') {
      state.offers.received = []
      state.hosts = [{ id: 'h1', name: '@ana’s Möbius', paired: true, online: true, platform: 'linux', active_commands: [] }]
      return { body: receivedView('co_2', 'ana', 'accepted', true) }
    }
  }))
  try {
    await page.getByRole('heading', { name: 'Access offered to you' }).waitFor()
    await page.getByText('@ana offered you control of their Möbius, with full access.', { exact: false }).waitFor()
    await page.getByRole('button', { name: 'Accept' }).click()
    // The offer card also reads "@ana’s Möbius", and the offers and hosts
    // reloads land in either order: wait for each outcome, scoped to its section.
    await page.getByRole('heading', { name: 'Access offered to you' }).waitFor({ state: 'detached' })
    await page.getByRole('region', { name: 'Machines you control' }).getByText('@ana’s Möbius', { exact: true }).waitFor()
    assert.equal(count('POST', '/api/connect/offers/received/co_2/accept'), 1)
  } finally { await browser.close() }
})

test('a Möbius without handle offers keeps the pasted-command form', async () => {
  const { browser, page } = await open(script, server({}))
  try {
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByPlaceholder('Paste their curl … | sh command').waitFor()
    assert.equal(await page.getByRole('button', { name: 'By @handle' }).count(), 0)
    assert.equal(await page.getByText(/not supported by this running Möbius/).count(), 0)
  } finally { await browser.close() }
})

test('accepting and declining one offer exclude each other while either is answered', async () => {
  const state = { offers: { sent: [], received: [{ id: 'co_3', from_handle: 'ana', agent: false, status: 'pending' }] } }
  let release
  const held = new Promise(resolve => { release = resolve })
  const { browser, page, count } = await open(script, server(state, async request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers/received/co_3/decline') {
      await held
      state.offers.received = []
      return { body: { ok: true } }
    }
  }))
  try {
    await page.getByRole('button', { name: 'Decline' }).click()
    await page.waitForFunction(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Accept')?.disabled)
    release()
    await page.getByRole('heading', { name: 'Access offered to you' }).waitFor({ state: 'detached' })
    assert.equal(count('POST', '/api/connect/offers/received/co_3/accept'), 0)
  } finally { await browser.close() }
})

function stoppedAccess(write, connections = [{ id: 'o_1', label: 'Laptop', target: 'https://example.com', online: false, status: 'error' }]) {
  return request => {
    if (request.method === 'GET' && request.path === '/api/connect/outbound') return { body: { connections, agent_access: true } }
    if (request.method === 'GET' && request.path === '/api/connect/hosts') return { body: { hosts: [] } }
    return write(request)
  }
}

test('a stopped access offers Reconnect and shows the refreshed running state', async () => {
  const connections = [{ id: 'o_1', label: 'Laptop', target: 'https://example.com', online: false, status: 'error' }]
  const { browser, page, count } = await open(script, stoppedAccess(request => {
    if (request.method === 'POST' && request.path === '/api/connect/outbound/o_1/reconnect') {
      connections[0] = { ...connections[0], online: true, status: 'active' }
      return { body: { id: 'o_1', online: true } }
    }
  }, connections))
  try {
    await page.getByText('Stopped', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Reconnect' }).click()
    await page.getByText('Service running', { exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Reconnect' }).count(), 0)
    assert.equal(await page.locator('.cn-error').count(), 0)
    assert.equal(count('POST', '/api/connect/outbound/o_1/reconnect'), 1)
  } finally { await browser.close() }
})

test('a newer running poll enables Revoke while an older reconnect read hangs', async () => {
  let running = false
  let reads = 0
  let held = false
  const { browser, page, count } = await open(script, request => {
    if (request.method === 'GET' && request.path === '/api/connect/hosts') return { body: { hosts: [] } }
    if (request.method === 'GET' && request.path === '/api/connect/offers') return { status: 404 }
    if (request.method === 'GET' && request.path === '/api/connect/outbound') {
      reads += 1
      if (running && !held) {
        held = true
        return new Promise(() => {})
      }
      return { body: { connections: [{ id: 'o_1', label: 'Laptop', online: running, status: running ? 'active' : 'error' }], agent_access: true } }
    }
    if (request.method === 'POST' && request.path === '/api/connect/outbound/o_1/reconnect') {
      running = true
      return { body: { ok: true } }
    }
    if (request.method === 'DELETE' && request.path === '/api/connect/outbound/o_1') return { body: { ok: true } }
  })
  try {
    await page.getByRole('button', { name: 'Reconnect' }).click()
    for (let i = 0; i < 250 && !held; i++) await page.waitForTimeout(20)
    assert.equal(held, true)
    // Hide and show Machines to trigger an independent, newer list read.
    await page.getByRole('tab', { name: /Shared Möbius/ }).click()
    await page.getByRole('tab', { name: 'Machines' }).click()
    await page.getByText('Service running', { exact: true }).waitFor()
    assert.ok(reads >= 3)
    await page.getByRole('button', { name: 'Revoke access' }).click()
    await page.getByRole('button', { name: 'Confirm revoke' }).click()
    assert.equal(count('DELETE', '/api/connect/outbound/o_1'), 1)
  } finally { await browser.close() }
})

test('a reconnect the refreshed list still shows stopped says so instead of succeeding', async () => {
  const { browser, page } = await open(script, stoppedAccess(request => {
    if (request.method === 'POST' && request.path === '/api/connect/outbound/o_1/reconnect') return { body: { id: 'o_1', online: true } }
  }))
  try {
    await page.getByRole('button', { name: 'Reconnect' }).click()
    await page.getByText('Laptop still shows as stopped. Its status updates here as the list refreshes; if it stays stopped, try Reconnect again or remove it.').waitFor()
    await page.getByText('Stopped', { exact: true }).waitFor()
  } finally { await browser.close() }
})

test('a Möbius without the reconnect route stops offering Reconnect and says why', async () => {
  const { browser, page } = await open(script, stoppedAccess(request => {
    if (request.path === '/api/connect/outbound/o_1/reconnect') return { status: 404, body: { detail: 'Not Found' } }
  }))
  try {
    await page.getByRole('button', { name: 'Reconnect' }).click()
    await page.getByText(/can’t reconnect access yet\. Update Möbius/).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Reconnect' }).count(), 0)
    await page.getByText(/Remove it and grant access again\./).waitFor()
  } finally { await browser.close() }
})

test('each outbound access status gets its own label; only a starting one says Connecting', async () => {
  const connections = [
    { id: 'o_a', label: 'Access A', target: 'a.example.test', online: true, status: 'active' },
    { id: 'o_b', label: 'Access B', target: 'b.example.test', online: false, status: 'active' },
    { id: 'o_c', label: 'Access C', target: 'c.example.test', online: false, status: 'revoking' },
    { id: 'o_d', label: 'Access D', target: 'd.example.test', online: false, status: 'revoked' },
  ]
  const { browser, page } = await open(script, request => {
    if (request.method === 'GET' && request.path === '/api/connect/outbound') return { body: { connections, agent_access: true } }
    if (request.method === 'GET' && request.path === '/api/connect/hosts') return { body: { hosts: [] } }
  })
  try {
    await page.getByText('Access D', { exact: true }).waitFor()
    const pills = await page.locator('[aria-label="Machines that can control this Möbius"] .cn-pill').allTextContents()
    assert.deepEqual(pills, ['Service running', 'Connecting…', 'Revoking…', 'Revoked'])
    // A revoke in flight or done can't be reconnected; the platform refuses it.
    assert.equal(await page.getByRole('button', { name: 'Reconnect' }).count(), 0)
  } finally { await browser.close() }
})

test('withdrawing an offer whose access already exists never says that access ended', async () => {
  // Bob's access is already listed; the platform still answers {ok:true}.
  const state = {
    offers: { sent: [{ id: 'co_5', handle: 'bob', agent: false, status: 'pending' }], received: [] },
    connections: [{ id: 'o_9', label: '@bob’s Möbius', target: 'bob.example.test', online: true, status: 'active' }],
  }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.method === 'DELETE' && request.path === '/api/connect/offers/sent/co_5') {
      state.offers.sent = []
      return { body: { ok: true } }
    }
  }))
  try {
    await page.getByText('@bob’s Möbius', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Withdraw' }).click()
    await page.getByText('The offer to @bob is no longer waiting. If they already accepted it, withdrawing doesn’t remove their access; end it with Revoke access on their machine under “Can control this Möbius”.').waitFor()
    assert.equal(await page.getByText(/withdrawn|no longer has access/).count(), 0)
    await page.getByText('@bob’s Möbius', { exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Revoke access' }).count(), 1)
    assert.equal(count('DELETE', '/api/connect/outbound/o_9'), 0)
  } finally { await browser.close() }
})

test('a withdraw the platform answered is reported even when the list cannot refresh', async () => {
  const state = { offers: { sent: [{ id: 'co_6', handle: 'bob', agent: false, status: 'pending' }], received: [] } }
  const { browser, page } = await open(script, server(state, request => {
    if (request.method === 'DELETE' && request.path === '/api/connect/offers/sent/co_6') {
      state.offersDown = true
      return { body: { ok: true } }
    }
  }))
  try {
    await page.getByRole('button', { name: 'Withdraw' }).click()
    await page.getByText('The offer to @bob is no longer waiting. If they already accepted it, withdrawing doesn’t remove their access; end it with Revoke access on their machine under “Can control this Möbius”.').waitFor()
    // The kept offer list is stale, so offer actions wait for a fresh one.
    assert.equal(await page.getByRole('button', { name: 'Withdraw' }).isDisabled(), true)
    await page.getByText(/Offer changes are paused until they refresh/).waitFor()
  } finally { await browser.close() }
})

test('a withdrawn offer unlocks on DELETE but cannot be withdrawn twice before its list refreshes', async () => {
  const state = { offers: { sent: [sentView('co_w', 'bob')], received: [] } }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.method === 'DELETE' && request.path === '/api/connect/offers/sent/co_w') return { body: { ok: true } }
  }))
  try {
    await page.getByRole('button', { name: 'Withdraw' }).waitFor()
    const offers = hold()
    state.offersGate = offers.gate
    await page.getByRole('button', { name: 'Withdraw' }).click()
    await page.getByText('The offer to @bob is no longer waiting.', { exact: false }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Withdraw' }).isDisabled(), true)
    await page.getByRole('button', { name: 'Withdraw' }).click({ force: true })
    assert.equal(count('DELETE', '/api/connect/offers/sent/co_w'), 1)
    offers.release()
  } finally { await browser.close() }
})

test('withdraw guards the settlement revision across an intervening poll, bad reads, and recovery', async () => {
  const state = { offers: { sent: [sentView('co_a', 'amy'), sentView('co_b', 'bob')], received: [] } }
  const deletion = hold()
  let badRead = null
  const { browser, page, count } = await open(script, request => {
    if (request.method === 'GET' && request.path === '/api/connect/offers' && badRead) return badRead
    return server(state, async request => {
      if (request.method === 'DELETE' && request.path === '/api/connect/offers/sent/co_a') {
        await deletion.gate
        return { body: { ok: true } }
      }
      if (request.method === 'DELETE' && request.path === '/api/connect/offers/sent/co_b') return { body: { ok: true } }
    })(request)
  })
  const withdraw = who => page.locator('article', { hasText: `@${who}` }).getByRole('button', { name: 'Withdraw' })
  const poll = async () => {
    const before = count('GET', '/api/connect/offers')
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.waitForTimeout(100) // allow the mocked route and React update to settle
    assert.ok(count('GET', '/api/connect/offers') > before)
  }
  try {
    await withdraw('amy').waitFor()
    await withdraw('amy').click()
    state.offers = { sent: [...state.offers.sent, sentView('co_c', 'charlie')], received: [] }
    await poll() // a valid read while DELETE is still unanswered
    await withdraw('charlie').waitFor() // prove the intervening revision rendered
    const postSettlement = hold()
    state.offersGate = postSettlement.gate
    deletion.release()
    await page.getByText('The offer to @amy is no longer waiting.', { exact: false }).waitFor()
    assert.equal(await withdraw('amy').isDisabled(), true)
    assert.equal(await withdraw('bob').isDisabled(), false)
    await withdraw('bob').click()
    await page.getByText('The offer to @bob is no longer waiting.', { exact: false }).waitFor()
    assert.equal(await withdraw('amy').isDisabled(), true) // Bob's local revision is not a read
    await withdraw('amy').click({ force: true })
    assert.equal(count('DELETE', '/api/connect/offers/sent/co_a'), 1)

    badRead = { status: 503 }
    postSettlement.release()
    await page.getByText('Access offers is unavailable').waitFor()
    assert.equal(await withdraw('amy').isDisabled(), true)

    for (const body of [{ received: [] }, { received: [], sent: {} }]) {
      badRead = { body }
      await poll()
      await page.getByText('Access offers returned an incomplete list.', { exact: false }).waitFor()
      assert.equal(await withdraw('amy').isDisabled(), true)
    }
    badRead = { body: { received: {}, sent: [] } }
    await poll()
    assert.equal(await withdraw('amy').count(), 0)
    assert.equal(await page.getByText('Couldn’t load access offers').count(), 1)
    badRead = null
    state.offers = { sent: [sentView('co_a', 'amy'), sentView('co_b', 'bob')], received: [] }
    await poll()
    await page.waitForFunction(() => [...document.querySelectorAll('article')].some(article => article.textContent.includes('@amy') && !article.querySelector('button')?.disabled))
    assert.equal(await withdraw('amy').isDisabled(), false)
  } finally { deletion.release(); await browser.close() }
})

test('an initially incomplete offers list cannot make handle offers ready', async () => {
  const state = { offers: { received: [] } }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers') return { body: sentView('co_bad', 'bob') }
  }))
  try {
    await page.getByText('Access offers returned an incomplete list.', { exact: false }).waitFor()
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByLabel('Their Möbius @handle').fill('bob')
    assert.equal(await sendButtonDisabled(page), true)
    await page.getByRole('button', { name: 'Send offer' }).click({ force: true })
    assert.equal(count('POST', '/api/connect/offers'), 0)
    state.offers = { received: [], sent: [] }
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Send offer' && !button.disabled))
    assert.equal(await sendButtonDisabled(page), false)
  } finally { await browser.close() }
})

test('a sent offer whose answer was lost stays unknown, never matched by handle', async () => {
  // An older offer to the same handle is already waiting.
  const state = { offers: { sent: [sentView('co_old', 'cyd')], received: [] } }
  let fail = { abort: true }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers') return fail
  }))
  try {
    await page.getByText('Waiting for @cyd to accept in their Connect.').waitFor()
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByLabel('Their Möbius @handle').fill('cyd')
    const reads = count('GET', '/api/connect/offers')
    await page.getByRole('button', { name: 'Send offer' }).click()
    await page.getByText('Couldn’t confirm whether the offer to @cyd was sent. Check the offers listed below before sending it again.').waitFor()
    assert.equal(await page.getByText(/To end their access|Offer sent to/).count(), 0)
    // Only the sequenced list refresh; no second read to guess from.
    assert.equal(count('GET', '/api/connect/offers') - reads, 1)

    // The platform's own 502 means it couldn't deliver; its reason is shown.
    fail = { status: 502, body: { detail: 'Couldn’t deliver the offer to @cyd’s Möbius.' } }
    await page.getByRole('button', { name: 'Send offer' }).click()
    await page.getByText('Couldn’t confirm whether the offer to @cyd was sent. Check the offers listed below before sending it again. Möbius said: Couldn’t deliver the offer to @cyd’s Möbius.').waitFor()
  } finally { await browser.close() }
})

test('a delivered offer reports the state the platform saved, withdrawn or accepted', async () => {
  const state = { offers: { sent: [], received: [] }, connections: [] }
  let answer
  const { browser, page } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers') return answer()
  }))
  try {
    answer = () => ({ body: sentView('co_w', 'eve', 'withdrawn') })
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByLabel('Their Möbius @handle').fill('@eve')
    await page.getByRole('button', { name: 'Send offer' }).click()
    await page.getByText('The offer reached @eve but was withdrawn meanwhile. If they accepted it first, withdrawing doesn’t remove their access; end it with Revoke access on their machine under “Can control this Möbius”.').waitFor()
    assert.equal(await page.getByText(/Offer sent to/).count(), 0)

    answer = () => {
      state.connections = [{ id: 'o_e', label: '@eve', target: 'https://eve.example.test', online: true, status: 'active' }]
      return { body: sentView('co_c', 'eve', 'connected') }
    }
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByLabel('Their Möbius @handle').fill('@eve')
    await page.getByRole('button', { name: 'Send offer' }).click()
    await page.getByText('@eve already accepted the offer. To end their access, use Revoke access on their machine under “Can control this Möbius”.').waitFor()
    await page.getByRole('button', { name: 'Revoke access' }).waitFor()

  } finally { await browser.close() }
})

test('an offer their Möbius never confirmed says so, also after Connect is reopened', async () => {
  const state = { offers: { sent: [], received: [] }, connections: [] }
  const { browser, page } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers') {
      // 202: kept by the platform but not confirmed by their Möbius.
      state.offers.sent = [sentView('co_u', 'fay', 'pending', false, null)]
      return { status: 202, body: sentView('co_u', 'fay', 'pending', false, null) }
    }
  }))
  const unconfirmed = async () => {
    const card = page.getByRole('region', { name: 'Can control this Möbius' }).locator('article', { hasText: '@fay' })
    await card.getByText('Their Möbius hasn’t confirmed receiving this offer. It may still arrive; withdraw it to stop it being accepted.').waitFor()
    await card.getByText('Not confirmed', { exact: true }).waitFor()
    // Nothing on the card says it arrived or is waiting on their answer.
    assert.equal(await card.getByText(/Offer sent|Waiting for|accept in their Connect/).count(), 0)
  }
  try {
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByLabel('Their Möbius @handle').fill('fay')
    await page.getByRole('button', { name: 'Send offer' }).click()
    await page.getByText('Their Möbius didn’t confirm the offer to @fay yet. It may still arrive. Until they accept, you can withdraw it below; after that, end their access with Revoke access on their machine under “Can control this Möbius” instead.').waitFor()
    await unconfirmed()

    // Reopened: only the listed offer remains, without the send's own notice.
    await page.reload()
    await page.evaluate(() => { window.mobius = { signal: () => {}, clipboard: { writeText: async () => true } } })
    await page.addScriptTag({ content: script })
    await unconfirmed()
    assert.equal(await page.getByText(/didn’t confirm the offer/).count(), 0)

    // Once the platform records the delivery, the card says it was sent.
    state.offers.sent = [sentView('co_u', 'fay')]
    await page.reload()
    await page.evaluate(() => { window.mobius = { signal: () => {}, clipboard: { writeText: async () => true } } })
    await page.addScriptTag({ content: script })
    await page.getByText('Waiting for @fay to accept in their Connect.').waitFor()
    assert.equal(await page.getByText('Not confirmed', { exact: true }).count(), 0)
  } finally { await browser.close() }
})

test('a withdraw is judged by its answer: gone, missing route, or lost', async () => {
  const state = { offers: { sent: [sentView('co_a', 'ann'), sentView('co_b', 'ben'), sentView('co_c', 'cat')], received: [] } }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.method !== 'DELETE') return undefined
    if (request.path === '/api/connect/offers/sent/co_a') {
      state.offers.sent = state.offers.sent.filter(item => item.id !== 'co_a')
      return GONE_OFFER
    }
    if (request.path === '/api/connect/offers/sent/co_b') return MISSING_ROUTE
    if (request.path === '/api/connect/offers/sent/co_c') return { abort: true }
  }))
  const withdraw = who => page.locator('article', { hasText: `@${who}` }).getByRole('button', { name: 'Withdraw' })
  try {
    await withdraw('ann').click()
    await page.getByText('The offer to @ann is no longer waiting. If they already accepted it, withdrawing doesn’t remove their access; end it with Revoke access on their machine under “Can control this Möbius”.').waitFor()

    await withdraw('ben').click()
    await page.getByText('This Möbius can’t withdraw offers yet. Update Möbius to withdraw it.').waitFor()

    const reads = count('GET', '/api/connect/offers')
    await withdraw('cat').click()
    await page.getByText('Couldn’t confirm whether the offer to @cat was withdrawn. If they already accepted it, withdrawing doesn’t remove their access; end it with Revoke access on their machine under “Can control this Möbius” once that list loads.').waitFor()
    assert.equal(count('GET', '/api/connect/offers') - reads, 1)
    await page.getByText('Waiting for @cat to accept in their Connect.').waitFor()
  } finally { await browser.close() }
})

test('an accept succeeds only on the platform’s accepted state, and shows its refusal', async () => {
  const state = { offers: { sent: [], received: [receivedView('co_g', 'gus'), receivedView('co_h', 'hal')] } }
  const { browser, page } = await open(script, server(state, request => {
    if (request.path === '/api/connect/offers/received/co_g/accept') {
      state.offers.received = state.offers.received.filter(item => item.id !== 'co_g')
      return GONE_OFFER
    }
    if (request.path === '/api/connect/offers/received/co_h/accept') return { body: receivedView('co_h', 'hal', 'pending') }
  }))
  try {
    await page.locator('article', { hasText: '@gus' }).getByRole('button', { name: 'Accept' }).click()
    await page.getByText('No such access offer.').waitFor()
    await page.locator('article', { hasText: '@hal' }).getByRole('button', { name: 'Accept' }).click()
    await page.getByText('Couldn’t confirm that @hal’s offer was accepted. Check Machines you control before answering it again.').waitFor()
  } finally { await browser.close() }
})

test('a first offers load that fails keeps @handle offers, paused until the list loads', async () => {
  const state = { offers: { sent: [], received: [] }, offersDown: true }
  const { browser, page, count } = await open(script, server(state))
  try {
    await page.getByText('Access offers is unavailable').waitFor()
    await page.getByRole('button', { name: 'Grant access' }).click()
    assert.equal(await page.getByRole('button', { name: 'By @handle' }).getAttribute('aria-pressed'), 'true')
    await page.getByLabel('Their Möbius @handle').fill('ivy')
    const send = page.getByRole('button', { name: 'Send offer' })
    assert.equal(await send.isDisabled(), true)
    assert.equal(count('POST', '/api/connect/offers'), 0)

    state.offersDown = false
    await page.waitForFunction(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Send offer')?.disabled === false, null, { timeout: 12000 })
    assert.equal(await page.getByText('Access offers is unavailable').count(), 0)
  } finally { await browser.close() }
})

test('a Möbius that lists offers but lacks the send route falls back to the pasted command', async () => {
  const state = { offers: { sent: [], received: [] } }
  const { browser, page } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers') return { status: 405, body: { detail: 'Method Not Allowed' } }
  }))
  try {
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByLabel('Their Möbius @handle').fill('dee')
    await page.getByRole('button', { name: 'Send offer' }).click()
    await page.getByText('This Möbius can’t send offers by @handle yet. Paste their command instead, or update Möbius.').waitFor()
    await page.getByPlaceholder('Paste their curl … | sh command').waitFor()
  } finally { await browser.close() }
})

test('a decline the platform cannot perform keeps the offer and says why', async () => {
  const state = { offers: { sent: [], received: [{ id: 'co_8', from_handle: 'ana', agent: false, status: 'pending' }] } }
  const { browser, page } = await open(script, server(state, request => {
    if (request.path === '/api/connect/offers/received/co_8/decline') return { status: 404, body: { detail: 'Not Found' } }
  }))
  try {
    await page.getByRole('button', { name: 'Decline' }).click()
    await page.getByText('This Möbius can’t decline offers yet. Update Möbius to decline it.').waitFor()
    await page.getByRole('heading', { name: 'Access offered to you' }).waitFor()
  } finally { await browser.close() }
})

test('a decline of an offer that is already gone just removes it', async () => {
  const state = { offers: { sent: [], received: [receivedView('co_d', 'ana')] } }
  const { browser, page } = await open(script, server(state, request => {
    if (request.path === '/api/connect/offers/received/co_d/decline') {
      state.offers.received = []
      return GONE_OFFER
    }
  }))
  try {
    await page.getByRole('button', { name: 'Decline' }).click()
    await page.getByRole('heading', { name: 'Access offered to you' }).waitFor({ state: 'detached' })
    assert.equal(await page.locator('.cn-error').count(), 0)
  } finally { await browser.close() }
})

test('a decline answer removes its offer without waiting for a held offers read', async () => {
  const state = { offers: { sent: [], received: [receivedView('co_h', 'ana')] } }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers/received/co_h/decline') return { body: { ok: true } }
  }))
  try {
    await page.getByRole('button', { name: 'Decline' }).waitFor()
    const offers = hold()
    state.offersGate = offers.gate
    await page.getByRole('button', { name: 'Decline' }).click()
    await page.getByRole('heading', { name: 'Access offered to you' }).waitFor({ state: 'detached' })
    assert.equal(count('POST', '/api/connect/offers/received/co_h/decline'), 1)
    offers.release()
  } finally { await browser.close() }
})

test('an accept whose answer was lost refreshes and does not claim success', async () => {
  const state = { offers: { sent: [], received: [{ id: 'co_9', from_handle: 'ana', agent: false, status: 'pending' }] } }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.path === '/api/connect/offers/received/co_9/accept') return { abort: true }
  }))
  try {
    await page.getByRole('button', { name: 'Accept' }).click()
    await page.getByText('Couldn’t confirm that @ana’s offer was accepted. Check Machines you control before answering it again.').waitFor()
    assert.ok(count('GET', '/api/connect/hosts') >= 2)
  } finally { await browser.close() }
})

// An outbound read can be held, so it lands after later changes as a delayed
// response would. It answers the list as it was when asked, or with `late`,
// as it is when released.
function heldOutbound(connections, write) {
  const gate = { hold: false, late: false, release: null }
  const snapshot = () => ({ connections: connections.map(item => ({ ...item })), agent_access: true })
  const answer = async request => {
    if (request.method === 'GET' && request.path === '/api/connect/outbound') {
      let body = snapshot()
      if (gate.hold) {
        gate.hold = false
        await new Promise(resolve => { gate.release = resolve })
        if (gate.late) body = snapshot()
      }
      return { body }
    }
    if (request.method === 'GET' && request.path === '/api/connect/hosts') return { body: { hosts: [] } }
    return write(request)
  }
  return { gate, answer }
}

// Wait, within a bound, until a held read is waiting to be released.
async function heldRead(page, gate) {
  const deadline = Date.now() + 5000
  while (!gate.release) {
    if (Date.now() > deadline) throw new Error('No outbound read was held.')
    await page.waitForTimeout(20)
  }
}

test('a delayed reconnect read never brings back a machine removed meanwhile', async () => {
  const connections = [
    { id: 'o_1', label: 'Laptop', target: 'a.example.test', online: false, status: 'error' },
    { id: 'o_2', label: 'Desktop', target: 'b.example.test', online: true, status: 'active' },
  ]
  const { gate, answer } = heldOutbound(connections, request => {
    if (request.method === 'POST' && request.path === '/api/connect/outbound/o_1/reconnect') {
      connections[0] = { ...connections[0], online: true, status: 'active' }
      gate.hold = true
      return { body: { ok: true } }
    }
    if (request.method === 'DELETE' && request.path === '/api/connect/outbound/o_2') {
      connections.splice(1, 1)
      return { body: { ok: true } }
    }
  })
  const { browser, page } = await open(script, answer)
  try {
    const laptop = page.locator('article', { hasText: 'Laptop' })
    await laptop.getByRole('button', { name: 'Reconnect' }).click()
    await heldRead(page, gate)
    // The POST settled: a hung reconciliation read must not hold its action lock.
    assert.equal(await laptop.getByRole('button', { name: 'Remove access' }).isDisabled(), false)

    // Another machine is removed while the reconnect's read is still out.
    const desktop = page.locator('article', { hasText: 'Desktop' })
    await desktop.getByRole('button', { name: 'Revoke access' }).click()
    await desktop.getByRole('button', { name: 'Confirm revoke' }).click()
    await page.getByText('Desktop', { exact: true }).waitFor({ state: 'detached' })

    gate.release()
    await page.getByRole('button', { name: 'Reconnect' }).or(page.getByText('Service running', { exact: true })).first().waitFor()
    await page.waitForTimeout(300)
    assert.equal(await page.getByText('Desktop', { exact: true }).count(), 0)
  } finally { await browser.close() }
})

test('a reconnect whose machine is no longer listed does not claim either outcome', async () => {
  const connections = [{ id: 'o_1', label: 'Laptop', target: 'a.example.test', online: false, status: 'error' }]
  const { gate, answer } = heldOutbound(connections, request => {
    if (request.method === 'POST' && request.path === '/api/connect/outbound/o_1/reconnect') {
      Object.assign(gate, { hold: true, late: true })
      return { body: { ok: true } }
    }
  })
  const { browser, page } = await open(script, answer)
  try {
    await page.getByRole('button', { name: 'Reconnect' }).click()
    await heldRead(page, gate)
    // Removed from another device before the delayed read is answered.
    connections.splice(0, 1)
    gate.release()
    // Gone from the list proves only that: not that the reconnect failed.
    await page.getByText('Laptop is no longer listed here, so Connect can’t show whether it reconnected.').waitFor()
    assert.equal(await page.getByText(/wasn’t reconnected/).count(), 0)
    assert.equal(await page.getByText('Laptop', { exact: true }).count(), 0)
    assert.equal(await page.getByText('Service running', { exact: true }).count(), 0)
  } finally { await browser.close() }
})

test('a reconnect whose refresh fails does not claim it worked', async () => {
  const connections = [{ id: 'o_1', label: 'Laptop', target: 'a.example.test', online: false, status: 'error' }]
  let down = false
  const { answer } = heldOutbound(connections, request => {
    if (request.method === 'POST' && request.path === '/api/connect/outbound/o_1/reconnect') {
      down = true
      return { body: { ok: true } }
    }
  })
  const { browser, page } = await open(script, request => (
    down && request.method === 'GET' && request.path === '/api/connect/outbound' ? { status: 503 } : answer(request)
  ))
  try {
    await page.getByRole('button', { name: 'Reconnect' }).click()
    await page.getByText('Couldn’t confirm that Laptop reconnected. Its status shows here once the list refreshes.').waitFor()
    assert.equal(await page.getByText('Service running', { exact: true }).count(), 0)
  } finally { await browser.close() }
})

test('a reconnect whose refresh was superseded says it is unconfirmed, not still stopped', async () => {
  const connections = [
    { id: 'o_1', label: 'Laptop', target: 'a.example.test', online: false, status: 'error' },
    { id: 'o_2', label: 'Desktop', target: 'b.example.test', online: true, status: 'active' },
  ]
  // Once the reconnect is answered, every outbound read waits until released
  // and answers the list as it is then.
  const held = []
  let holding = false
  const { browser, page } = await open(script, async request => {
    if (request.method === 'GET' && request.path === '/api/connect/outbound') {
      if (holding) await new Promise(resolve => held.push(resolve))
      return { body: { connections: connections.map(item => ({ ...item })), agent_access: true } }
    }
    if (request.method === 'GET' && request.path === '/api/connect/hosts') return { body: { hosts: [] } }
    if (request.method === 'POST' && request.path === '/api/connect/outbound/o_1/reconnect') {
      connections[0] = { ...connections[0], online: true, status: 'active' }
      holding = true
      return { body: { ok: true } }
    }
    if (request.method === 'DELETE' && request.path === '/api/connect/outbound/o_2') {
      connections.splice(1, 1)
      return { body: { ok: true } }
    }
  })
  const heldReads = async count => {
    const deadline = Date.now() + 5000
    while (held.length < count) {
      if (Date.now() > deadline) throw new Error(`Expected ${count} held outbound reads.`)
      await page.waitForTimeout(20)
    }
  }
  try {
    await page.locator('article', { hasText: 'Laptop' }).getByRole('button', { name: 'Reconnect' }).click()
    await heldReads(1)
    // Revoking another machine supersedes the reconnect's refresh, and its
    // own refresh is still out when the reconnect's read is answered.
    const desktop = page.locator('article', { hasText: 'Desktop' })
    await desktop.getByRole('button', { name: 'Revoke access' }).click()
    await desktop.getByRole('button', { name: 'Confirm revoke' }).click()
    await page.getByText('Desktop', { exact: true }).waitFor({ state: 'detached' })
    await heldReads(2)
    held.shift()()
    await page.getByText('Couldn’t confirm that Laptop reconnected. Its status shows here once the list refreshes.').waitFor()
    assert.equal(await page.getByText(/still shows as stopped/).count(), 0)

    holding = false
    while (held.length) held.shift()()
    await page.getByText('Service running', { exact: true }).waitFor()
    assert.equal(await page.getByText('Desktop', { exact: true }).count(), 0)
  } finally { await browser.close() }
})

// A send or grant whose answer is held, until `release()`.
function heldWrite(state, path) {
  let release
  const answered = new Promise(resolve => { release = resolve })
  const answer = server(state, async request => {
    if (request.method !== 'POST' || request.path !== path) return undefined
    await answered
    if (path === '/api/connect/offers') {
      state.offers.sent = [sentView('co_s', 'kim')]
      return { body: sentView('co_s', 'kim') }
    }
    state.connections = [{ id: 'o_k', label: 'Kim', target: 'kim.example.test', online: true, status: 'active' }]
    return { body: { id: 'o_k' } }
  })
  return { answer, release: () => release() }
}

async function draftLocked(page) {
  const form = page.locator('.cn-access-form')
  const controls = [
    page.getByRole('button', { name: 'Cancel' }),
    form.getByRole('button', { name: 'By @handle' }),
    form.getByRole('button', { name: 'Paste command' }),
    form.getByRole('checkbox', { name: /Full access/ }),
    ...await form.locator('input:not([type=checkbox]), textarea').all(),
  ]
  for (const control of controls) assert.equal(await control.isDisabled(), true)
}

test('an offer being sent keeps its draft: no edits, cancel or other grant until it is answered', async () => {
  const state = { offers: { sent: [], received: [] }, connections: [] }
  const { answer, release } = heldWrite(state, '/api/connect/offers')
  const { browser, page, count } = await open(script, answer)
  try {
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByLabel('Their Möbius @handle').fill('kim')
    await page.getByRole('button', { name: 'Send offer' }).click()
    await page.getByRole('button', { name: 'Sending…' }).waitFor()
    await draftLocked(page)
    release()
    await page.getByText(/Offer sent to @kim/).waitFor()
    assert.equal(await page.locator('.cn-access-form').count(), 0)
    assert.equal(count('POST', '/api/connect/outbound'), 0)
  } finally { await browser.close() }
})

test('a pasted grant being connected keeps its draft until it is answered', async () => {
  const state = { offers: { sent: [], received: [] }, connections: [] }
  const { answer, release } = heldWrite(state, '/api/connect/outbound')
  const { browser, page, count } = await open(script, answer)
  try {
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByRole('button', { name: 'Paste command' }).click()
    await page.getByLabel('Name').fill('Kim')
    await page.getByLabel('Connect command').fill('curl https://kim.example.test | sh')
    await page.getByRole('button', { name: 'Grant access' }).last().click()
    await page.getByRole('button', { name: 'Connecting…' }).waitFor()
    await draftLocked(page)
    release()
    await page.getByText('Kim', { exact: true }).waitFor()
    assert.equal(await page.locator('.cn-access-form').count(), 0)
    assert.equal(count('POST', '/api/connect/offers'), 0)
  } finally { await browser.close() }
})

test('a pasted grant closes its draft on POST even if its outbound read hangs', async () => {
  const state = { offers: { sent: [], received: [] }, connections: [] }
  const { answer, release } = heldWrite(state, '/api/connect/outbound')
  const { browser, page, count } = await open(script, answer)
  try {
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByRole('button', { name: 'Paste command' }).click()
    await page.getByLabel('Name').fill('Kim')
    await page.getByLabel('Connect command').fill('curl https://kim.example.test | sh')
    const outbound = hold()
    state.outboundGate = outbound.gate
    await page.getByRole('button', { name: 'Grant access' }).last().click()
    release()
    await page.locator('.cn-access-form').waitFor({ state: 'detached' })
    assert.equal(count('POST', '/api/connect/outbound'), 1)
    outbound.release()
  } finally { await browser.close() }
})

// Withdrawing a sent offer needs only the offers list and its own action, so
// the machines list loading, stale or failed never hides or blocks it. It
// still never claims an accepted access ended: only Revoke removes that.
const UNLOADED = 'The machines that can control this Möbius haven’t loaded, so Revoke access isn’t available here yet.'
const WITHDRAWN = 'The offer to @bob is no longer waiting. If they already accepted it, withdrawing doesn’t remove their access; end it with Revoke access on their machine under “Can control this Möbius”.'

test('a sent offer shows and withdraws before the machines list first loads', async () => {
  let release
  const state = {
    offers: { sent: [sentView('co_20', 'bob')], received: [] },
    outboundGate: new Promise(resolve => { release = resolve }),
    connections: [{ id: 'o1', label: 'Ana’s laptop', target: 'ana.example.test', online: true, status: 'active', agent: false }],
  }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.method === 'DELETE' && request.path === '/api/connect/offers/sent/co_20') {
      state.offers.sent = []
      return { body: { ok: true } }
    }
  }))
  try {
    await page.getByText('Waiting for @bob to accept in their Connect.').waitFor()
    // Nothing about machines is claimed, and granting waits for that list.
    assert.equal(await page.getByText('No machines have access.').count(), 0)
    await page.getByText(UNLOADED).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Grant access' }).isDisabled(), true)
    const withdraw = page.getByRole('button', { name: 'Withdraw' })
    assert.equal(await withdraw.isDisabled(), false)
    await withdraw.click()
    await page.getByText(WITHDRAWN).waitFor()
    assert.equal(count('DELETE', '/api/connect/offers/sent/co_20'), 1)
    assert.equal(count('DELETE', '/api/connect/outbound/o1'), 0)

    // Nothing points "below" at a list that isn't there.
    assert.equal(await page.getByText(/revoke[^.]*below/i).count(), 0)

    release()
    await page.getByText('Ana’s laptop').waitFor()
    assert.equal(await page.getByText(UNLOADED).count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Revoke access' }).isDisabled(), false)
  } finally { release(); await browser.close() }
})

for (const [failure, answer] of [['stale', { status: 503 }], ['failed', { status: 409, body: { detail: 'Shared access is unavailable.', code: 'outbound_unavailable' } }]]) {
  test(`a sent offer stays and withdraws when the machines list later goes ${failure}`, async () => {
    const state = {
      offers: { sent: [sentView('co_21', 'bob', 'pending', true)], received: [] },
      connections: [{ id: 'o2', label: 'Ana’s laptop', target: 'ana.example.test', online: true, status: 'active', agent: false }],
    }
    const { browser, page, count } = await open(script, server(state, request => {
      if (request.method === 'DELETE' && request.path === '/api/connect/offers/sent/co_21') {
        state.offers.sent = []
        return { body: { ok: true } }
      }
    }))
    try {
      await page.getByText('Ana’s laptop').waitFor()
      await page.getByText('Waiting for @bob to accept in their Connect · Full access.').waitFor()
      state.outboundDown = answer
      // The next poll (or the withdraw's own refresh) fails the machines list.
      if (failure === 'stale') {
        await page.getByText(/Showing the last successful list|Shared access/).first().waitFor({ timeout: 12000 })
        await page.waitForFunction(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Revoke access')?.disabled === true, null, { timeout: 12000 })
      } else {
        await page.getByText('Ana’s laptop').waitFor({ state: 'detached', timeout: 12000 })
        await page.getByText(UNLOADED).waitFor()
      }
      // A stale list still shows its machines and their Revoke control.
      if (failure === 'stale') assert.equal(await page.getByText(UNLOADED).count(), 0)
      await page.getByText('Waiting for @bob to accept in their Connect · Full access.').waitFor()
      const withdraw = page.getByRole('button', { name: 'Withdraw' })
      assert.equal(await withdraw.isDisabled(), false)
      await withdraw.click()
      await page.getByText(WITHDRAWN).waitFor()
      assert.equal(count('DELETE', '/api/connect/offers/sent/co_21'), 1)
      assert.equal(count('DELETE', '/api/connect/outbound/o2'), 0)
      assert.equal(await page.getByText('@bob', { exact: true }).count(), 0)
      assert.equal(await page.getByText(/revoke[^.]*below/i).count(), 0)
    } finally { await browser.close() }
  })
}

// One readiness rule gates both grant buttons and their handlers. A grant is
// sent only as the form shows it: full access is never sent hidden nor dropped,
// and every request here is answered by the inert mock above.
async function refreshLists(page) {
  await page.getByRole('tab', { name: /Shared Möbius/ }).click()
  await page.getByRole('tab', { name: 'Machines' }).click()
}
const NO_FULL_ACCESS = 'This Möbius isn’t offering full access right now, so this grant is paused. Uncheck Full access to grant without it, or wait until it’s offered again.'

test('an offer with full access waits while that option is withdrawn, and sends only once it shows again', async () => {
  const state = { offers: { sent: [], received: [] }, connections: [] }
  const { browser, page, requests, count } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers') return { body: sentView('co_30', 'bob', 'pending', true) }
  }))
  try {
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByLabel('Their Möbius @handle').fill('@bob')
    const full = page.getByRole('checkbox', { name: /Full access/ })
    await full.check()
    const send = page.getByRole('button', { name: 'Send offer' })
    assert.equal(await send.isDisabled(), false)

    state.agentAccess = false
    await refreshLists(page)
    await page.getByText(NO_FULL_ACCESS).waitFor()
    // The choice stays on screen, still checked, and nothing can send it.
    assert.equal(await full.isVisible(), true)
    assert.equal(await full.isChecked(), true)
    assert.equal(await send.isDisabled(), true)
    await send.click({ force: true })
    assert.equal(count('POST', '/api/connect/offers'), 0)

    state.agentAccess = true
    await refreshLists(page)
    await page.getByText(NO_FULL_ACCESS).waitFor({ state: 'detached' })
    assert.equal(await full.isChecked(), true)
    assert.equal(await send.isDisabled(), false)
    assert.equal(count('POST', '/api/connect/offers'), 0)
    await send.click()
    await page.getByText(/Offer sent to @bob/).waitFor()
    const post = requests.find(item => item.method === 'POST' && item.path === '/api/connect/offers')
    assert.deepEqual(post.body, { handle: '@bob', agent: true })
  } finally { await browser.close() }
})

test('a pasted grant with withdrawn full access goes without it only after it is visibly unchecked', async () => {
  const state = { offers: { sent: [], received: [] }, connections: [] }
  const { browser, page, requests, count } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/outbound') return { body: { id: 'o_k' } }
  }))
  try {
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByRole('button', { name: 'Paste command' }).click()
    await page.getByLabel('Name').fill('Kim')
    await page.getByLabel('Connect command').fill('curl https://kim.example.test | sh')
    const full = page.getByRole('checkbox', { name: /Full access/ })
    await full.check()
    const grant = page.locator('.cn-access-form').getByRole('button', { name: 'Grant access' })

    state.agentAccess = false
    await refreshLists(page)
    await page.getByText(NO_FULL_ACCESS).waitFor()
    assert.equal(await grant.isDisabled(), true)
    await grant.click({ force: true })
    assert.equal(count('POST', '/api/connect/outbound'), 0)

    // Unchecking is the visible choice to go without; it can't be checked back.
    await full.click()
    await page.getByText(NO_FULL_ACCESS).waitFor({ state: 'detached' })
    assert.equal(await full.count(), 0)
    assert.equal(await grant.isDisabled(), false)
    await grant.click()
    await page.locator('.cn-access-form').waitFor({ state: 'detached' })
    const post = requests.find(item => item.method === 'POST' && item.path === '/api/connect/outbound')
    assert.deepEqual(post.body, { label: 'Kim', command: 'curl https://kim.example.test | sh', agent: false })
  } finally { await browser.close() }
})

for (const mode of ['handle', 'command']) {
  test(`an open ${mode} grant fails closed while the machines list is down, and keeps its visible draft`, async () => {
    // A waiting offer keeps the section, and so the open form, on screen.
    const state = { offers: { sent: [sentView('co_31', 'ana')], received: [] }, connections: [] }
    const { browser, page, count } = await open(script, server(state))
    try {
      await page.getByText('Waiting for @ana to accept in their Connect.').waitFor()
      await page.getByRole('button', { name: 'Grant access' }).click()
      const form = page.locator('.cn-access-form')
      if (mode === 'handle') {
        await page.getByLabel('Their Möbius @handle').fill('@bob')
      } else {
        await page.getByRole('button', { name: 'Paste command' }).click()
        await page.getByLabel('Name').fill('Kim')
        await page.getByLabel('Connect command').fill('curl https://kim.example.test | sh')
      }
      const full = page.getByRole('checkbox', { name: /Full access/ })
      await full.check()
      const submit = form.getByRole('button', { name: mode === 'handle' ? 'Send offer' : 'Grant access' })
      assert.equal(await submit.isDisabled(), false)

      state.outboundDown = { status: 409, body: { detail: 'Shared access is unavailable.', code: 'outbound_unavailable' } }
      await refreshLists(page)
      await page.getByText(UNLOADED).waitFor()
      assert.equal(await submit.isDisabled(), true)
      await submit.click({ force: true })
      // Withdrawing stays independent of the machines list.
      assert.equal(await page.getByRole('button', { name: 'Withdraw' }).isDisabled(), false)

      state.outboundDown = undefined
      await refreshLists(page)
      await page.getByText(UNLOADED).waitFor({ state: 'detached' })
      // Ready again, the draft shows as it will be sent; nothing went out by itself.
      assert.equal(await full.isChecked(), true)
      assert.equal(await submit.isDisabled(), false)
      assert.equal(count('POST', '/api/connect/offers'), 0)
      assert.equal(count('POST', '/api/connect/outbound'), 0)
    } finally { await browser.close() }
  })
}

// A gate that holds every read of a list until it is released.
function hold() {
  let release
  const gate = new Promise(resolve => { release = resolve })
  return { gate, release }
}

const sendButtonDisabled = page => page.getByRole('button', { name: 'Send offer' }).isDisabled()

test('a sent offer reports its answer at once while the lists refresh late, and is not sent twice', async () => {
  const state = { offers: { sent: [sentView('co_amy', 'amy')], received: [] }, connections: [] }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers') {
      state.offers.sent = [...state.offers.sent, sentView('co_s', 'sue')]
      return { body: sentView('co_s', 'sue') }
    }
    if (request.method === 'DELETE' && request.path === '/api/connect/offers/sent/co_amy') {
      state.offers.sent = state.offers.sent.filter(item => item.id !== 'co_amy')
      return { body: { ok: true } }
    }
  }))
  try {
    await page.getByText('Waiting for @amy to accept in their Connect.').waitFor()
    const offers = hold()
    const outbound = hold()
    state.offersGate = offers.gate
    state.outboundGate = outbound.gate
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByLabel('Their Möbius @handle').fill('sue')
    await page.getByRole('button', { name: 'Send offer' }).click()
    // Both lists are still held: the answer alone reports the result.
    await page.getByText(/^Offer sent to @sue\./).waitFor({ timeout: 3000 })
    assert.equal(await page.getByLabel('Their Möbius @handle').count(), 0)

    // Until the offers list shows it, the same offer can't go out again.
    await page.getByRole('button', { name: 'Grant access' }).click()
    await page.getByLabel('Their Möbius @handle').fill('sue')
    assert.equal(await sendButtonDisabled(page), true)
    await page.getByRole('button', { name: 'Send offer' }).click({ force: true })
    assert.equal(count('POST', '/api/connect/offers'), 1)
    // Withdrawing a listed offer doesn't wait for the refresh.
    const withdrawAmy = page.locator('article', { hasText: '@amy' }).getByRole('button', { name: 'Withdraw' })
    assert.equal(await withdrawAmy.isDisabled(), false)

    offers.release()
    outbound.release()
    await page.getByText('Waiting for @sue to accept in their Connect.').waitFor()
    await page.waitForFunction(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Send offer')?.disabled === false)
    assert.equal(count('POST', '/api/connect/offers'), 1)
  } finally { await browser.close() }
})

test('a sent offer whose answer was lost says so at once, and waits for the offers list before another send', async () => {
  const state = { offers: { sent: [], received: [] }, connections: [] }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers') {
      // Delivered, but the answer never arrives; the offers read then fails.
      state.offers.sent = [sentView('co_l', 'lou')]
      state.offersDown = true
      return { abort: true }
    }
  }))
  try {
    await page.getByRole('button', { name: 'Grant access' }).click()
    const outbound = hold()
    state.outboundGate = outbound.gate
    await page.getByLabel('Their Möbius @handle').fill('lou')
    await page.getByRole('button', { name: 'Send offer' }).click()
    await page.getByText('Couldn’t confirm whether the offer to @lou was sent. Check the offers listed below before sending it again.').waitFor({ timeout: 3000 })
    // A failed offers read keeps sending paused; nothing is sent twice.
    await page.getByText('Access offers is unavailable').waitFor()
    assert.equal(await sendButtonDisabled(page), true)
    assert.equal(count('POST', '/api/connect/offers'), 1)

    state.offersDown = false
    outbound.release()
    await page.getByText(/Their Möbius hasn’t confirmed receiving this offer|Waiting for @lou/).first().waitFor({ timeout: 12000 })
    assert.equal(count('POST', '/api/connect/offers'), 1)
  } finally { await browser.close() }
})

test('an accepted offer leaves the list at once while Machines loads late, and is not answered twice', async () => {
  const state = { offers: { sent: [], received: [receivedView('co_a', 'ana'), receivedView('co_b', 'bea')] } }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers/received/co_a/accept') {
      state.offers.received = state.offers.received.filter(item => item.id !== 'co_a')
      state.hosts = [{ id: 'h1', name: '@ana’s Möbius', paired: true, online: true, platform: 'linux', active_commands: [] }]
      return { body: receivedView('co_a', 'ana', 'accepted') }
    }
  }))
  try {
    await page.getByText('@ana offered you control of their Möbius. Accepting adds it to Machines you control.').waitFor()
    const offers = hold()
    const hosts = hold()
    state.offersGate = offers.gate
    state.hostsGate = hosts.gate
    await page.locator('article', { hasText: '@ana' }).getByRole('button', { name: 'Accept' }).click()
    // The platform's accepted answer alone removes it; no error shows.
    await page.locator('article', { hasText: '@ana’s Möbius' }).waitFor({ state: 'detached', timeout: 3000 })
    assert.equal(await page.locator('.cn-error').count(), 0)
    // Another answer waits for the offers list to catch up.
    assert.equal(await page.locator('article', { hasText: '@bea' }).getByRole('button', { name: 'Accept' }).isDisabled(), true)

    offers.release()
    hosts.release()
    await page.getByRole('region', { name: 'Machines you control' }).getByText('@ana’s Möbius').waitFor()
    assert.equal(await page.locator('article', { hasText: '@bea' }).getByRole('button', { name: 'Accept' }).isDisabled(), false)
    assert.equal(count('POST', '/api/connect/offers/received/co_a/accept'), 1)
  } finally { await browser.close() }
})

test('an accept whose answer was lost says so at once, and its offer waits for the list before another answer', async () => {
  const state = { offers: { sent: [], received: [receivedView('co_z', 'zed')] } }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.path === '/api/connect/offers/received/co_z/accept') return { abort: true }
  }))
  try {
    await page.getByText('@zed offered you control of their Möbius. Accepting adds it to Machines you control.').waitFor()
    const offers = hold()
    state.offersGate = offers.gate
    state.hostsDown = true
    const accept = page.locator('article', { hasText: '@zed' }).getByRole('button', { name: 'Accept' })
    await accept.click()
    await page.getByText('Couldn’t confirm that @zed’s offer was accepted. Check Machines you control before answering it again.').waitFor({ timeout: 3000 })
    assert.equal(await accept.isDisabled(), true)
    assert.equal(await page.locator('article', { hasText: '@zed' }).getByRole('button', { name: 'Decline' }).isDisabled(), true)
    await accept.click({ force: true })
    assert.equal(count('POST', '/api/connect/offers/received/co_z/accept'), 1)

    // Once a later offers read lands, the still-pending offer can be answered.
    offers.release()
    await page.waitForFunction(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Accept')?.disabled === false)
    assert.equal(count('POST', '/api/connect/offers/received/co_z/accept'), 1)
  } finally { await browser.close() }
})
