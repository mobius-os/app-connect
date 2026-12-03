import assert from 'node:assert/strict'
import test from 'node:test'
import { bundle, open } from './fixture.mjs'

const script = await bundle(`
  import App from './index.jsx'
  createRoot(document.getElementById('root')).render(<App appId={42} token="fixture"/>)
`)

// Lists answer from `state`; `write` answers everything else.
function server(state, write = () => undefined) {
  return request => {
    if (request.method === 'GET' && request.path === '/api/connect/hosts') return { body: { hosts: state.hosts || [] } }
    if (request.method === 'GET' && request.path === '/api/connect/outbound') return { body: { connections: [], agent_access: true } }
    if (request.method === 'GET' && request.path === '/api/connect/offers') {
      return state.offers ? { body: state.offers } : { status: 404 }
    }
    if (request.method === 'GET' && request.path.startsWith('/api/connect/browser-access')) return { status: 404 }
    return write(request)
  }
}

test('granting by @handle sends an offer, lists it as waiting, and withdraws it', async () => {
  const state = { offers: { sent: [], received: [] } }
  const { browser, page, requests } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers') {
      state.offers.sent = [{ id: 'co_1', handle: 'bob', agent: true, status: 'pending' }]
      return { body: { id: 'co_1', handle: 'bob', agent: true, status: 'pending' } }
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
    await page.getByText('No machines have access.').waitFor()
  } finally { await browser.close() }
})

test('an offer received from @handle can be accepted into Machines you control', async () => {
  const state = { offers: { sent: [], received: [{ id: 'co_2', from_handle: 'ana', agent: true, status: 'pending' }] } }
  const { browser, page, count } = await open(script, server(state, request => {
    if (request.method === 'POST' && request.path === '/api/connect/offers/received/co_2/accept') {
      state.offers.received = []
      state.hosts = [{ id: 'h1', name: '@ana’s Möbius', paired: true, online: true, platform: 'linux', active_commands: [] }]
      return { body: { id: 'co_2', status: 'accepted' } }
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

function stoppedAccess(write) {
  const connections = [{ id: 'o_1', label: 'Laptop', target: 'https://example.com', online: false, status: 'error' }]
  return request => {
    if (request.method === 'GET' && request.path === '/api/connect/outbound') return { body: { connections, agent_access: true } }
    if (request.method === 'GET' && request.path === '/api/connect/hosts') return { body: { hosts: [] } }
    return write(request)
  }
}

test('a stopped access offers Reconnect and restarts it', async () => {
  const { browser, page, count } = await open(script, stoppedAccess(request => {
    if (request.method === 'POST' && request.path === '/api/connect/outbound/o_1/reconnect') return { body: { id: 'o_1', online: true } }
  }))
  try {
    await page.getByText('Stopped', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Reconnect' }).click()
    await page.waitForFunction(() => document.querySelector('.cn-error') === null)
    assert.equal(count('POST', '/api/connect/outbound/o_1/reconnect'), 1)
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
