import assert from 'node:assert/strict'
import test from 'node:test'
import { bundle, open } from './fixture.mjs'

const script = await bundle(`
  import App from './index.jsx'
  createRoot(document.getElementById('root')).render(<App appId={42} token="fixture"/>)
`)
const laptop = (extra = {}) => ({ id: 'h1', name: 'Laptop', paired: true, online: true, platform: 'linux', active_commands: [], ...extra })

// Lists answer from the given state; `write` answers everything else.
function machines({ hosts = [laptop()], connections = [], agent_access = false, write = () => undefined } = {}) {
  return request => {
    if (request.method === 'GET' && request.path === '/api/connect/hosts') return { body: { hosts } }
    if (request.method === 'GET' && request.path === '/api/connect/outbound') return { body: { connections, agent_access } }
    if (request.method === 'GET' && request.path.startsWith('/api/connect/browser-access')) return { status: 404 }
    return write(request)
  }
}

const expand = page => page.getByRole('button', { name: 'Show details for Laptop' }).click()

test('the two connection directions are the page structure, with honest outbound status', async () => {
  const connections = [{ id: 'o1', label: 'Studio', target: 'studio.example', online: true, status: 'active', agent: false }]
  const { browser, page } = await open(script, machines({ connections }))
  try {
    await page.getByText('Studio', { exact: true }).waitFor()
    const headings = await page.getByRole('heading', { level: 2 }).allTextContents()
    assert.deepEqual(headings.slice(0, 2), ['Machines you control', 'Can control this Möbius'])
    assert.equal(await page.getByText('Service running').count(), 1)
    assert.equal(await page.getByText('Full access', { exact: true }).count(), 0)
  } finally { await browser.close() }
})

test('full access is offered only where the platform supports it, and toggles in place', async () => {
  const connections = [{ id: 'o1', label: 'Studio', target: 'studio.example', online: true, status: 'active', agent: false }]
  const { browser, page, requests } = await open(script, machines({ connections, agent_access: true, write: () => ({ body: {} }) }))
  try {
    await Promise.all([
      page.waitForRequest(request => request.method() === 'PATCH'),
      page.getByRole('checkbox', { name: 'Full access' }).click(),
    ])
    const patch = requests.find(item => item.method === 'PATCH')
    assert.deepEqual(patch, { method: 'PATCH', path: '/api/connect/outbound/o1', query: '', body: { agent: true } })
    await page.getByRole('button', { name: 'Grant access' }).click()
    assert.equal(await page.getByRole('checkbox', { name: /Full access/ }).count(), 2)
  } finally { await browser.close() }
})

test('revoke ends access here even when the other Möbius cannot be told, and says so', async () => {
  let connections = [{ id: 'o1', label: 'Studio', target: 'studio.example', online: false, status: 'error', agent: true }]
  const { browser, page } = await open(script, request => {
    if (request.method === 'DELETE' && request.path === '/api/connect/outbound/o1') {
      connections = []
      return { body: { ok: true, remote_notified: false } }
    }
    return machines({ connections })(request)
  })
  try {
    await page.getByRole('button', { name: 'Remove access' }).click()
    await page.getByRole('button', { name: 'Confirm remove' }).click()
    await page.getByText(/Studio no longer has access\. Its Möbius couldn’t be reached/).waitFor()
    assert.equal(await page.getByText('Studio', { exact: true }).count(), 0)
    assert.equal(await page.getByRole('alert').count(), 0)
  } finally { await browser.close() }
})

test('the revoke note clears on the next unrelated action', async () => {
  let connections = [
    { id: 'o1', label: 'Studio', target: 'studio.example', online: false, status: 'error', agent: true },
    { id: 'o2', label: 'Lab', target: 'lab.example', online: true, status: 'active', agent: false },
  ]
  const { browser, page } = await open(script, request => {
    if (request.method === 'DELETE') {
      connections = connections.filter(item => item.id !== 'o1')
      return { body: { ok: true, remote_notified: false } }
    }
    if (request.method === 'PATCH') return { body: {} }
    return machines({ connections, agent_access: true })(request)
  })
  try {
    await page.getByRole('button', { name: 'Remove access' }).click()
    await page.getByRole('button', { name: 'Confirm remove' }).click()
    const note = page.getByText(/Studio no longer has access/)
    await note.waitFor()
    await page.getByRole('checkbox', { name: 'Full access' }).click()
    await note.waitFor({ state: 'hidden' })
  } finally { await browser.close() }
})

for (const [section, path, answer, act] of [
  ['People with access', '/api/connect/browser-access/a1', { status: 204 }, async page => {
    await page.getByRole('button', { name: 'Revoke', exact: true }).click()
    await page.getByRole('button', { name: 'Confirm revoke' }).click()
  }],
  ['Shared with me', '/api/connect/browser-access/shared/respond', null, page =>
    page.getByRole('button', { name: 'Not now' }).click()],
]) {
  test(`the revoke note also clears on an action in ${section}`, async () => {
    let connections = [{ id: 'o1', label: 'Studio', target: 'studio.example', online: false, status: 'error', agent: true }]
    const invitation = { grant_id: 'i'.repeat(24), name: 'Lab', origin: 'https://lab.example', owner_handle: 'alex', status: 'invited', unread: true,
      open_url: 'https://lab.example/api/connect/browser-access/session/account/start?grant_id=' + 'i'.repeat(24) }
    const acted = []
    const { browser, page } = await open(script, request => {
      if (request.method === 'DELETE' && request.path === '/api/connect/outbound/o1') {
        connections = []
        return { body: { ok: true, remote_notified: false } }
      }
      if (request.path === path && request.method !== 'GET') {
        acted.push(request.path)
        return answer || { body: { instance: { ...invitation, unread: false } } }
      }
      if (request.method === 'GET' && request.path === '/api/connect/browser-access') {
        return { body: { grants: [{ id: 'a1', kind: 'account', recipient_handle: 'friend', status: 'active' }] } }
      }
      if (request.method === 'GET' && request.path === '/api/connect/browser-access/shared') {
        return { body: { instances: [invitation] } }
      }
      return machines({ connections })(request)
    })
    try {
      await page.getByRole('button', { name: 'Remove access' }).click()
      await page.getByRole('button', { name: 'Confirm remove' }).click()
      await page.getByText(/Studio no longer has access/).waitFor()
      await page.getByRole('tab', { name: /Shared Möbius/ }).click()
      await act(page)
      while (!acted.length) await page.waitForTimeout(50)
      await page.getByRole('tab', { name: 'Machines' }).click()
      await page.getByText(/Studio no longer has access/).waitFor({ state: 'detached' })
    } finally { await browser.close() }
  })
}

test('a new machine starts with an editable default name; Enter creates it and shows pairing', async () => {
  const { browser, page, requests } = await open(script, machines({ hosts: [], write: request => request.method === 'POST'
    ? { body: { id: 'h2', name: request.body.name, install_command: 'curl https://fixture.test/pair | sh' } } : undefined }))
  try {
    await page.getByRole('button', { name: 'Add machine' }).click()
    assert.equal(await page.getByPlaceholder('My MacBook').inputValue(), 'My machine')
    await page.getByPlaceholder('My MacBook').press('Enter')
    await page.getByText('curl https://fixture.test/pair | sh').waitFor()
    assert.deepEqual(requests.find(item => item.method === 'POST').body, { name: 'My machine' })
    assert.equal(await page.getByRole('button', { name: 'Make a new command' }).count(), 1)
    await page.getByRole('button', { name: 'Add machine' }).click()
    assert.equal(await page.getByPlaceholder('My MacBook').inputValue(), 'My machine')
  } finally { await browser.close() }
})

test('a pairing command shows its last day, and none from a Möbius that sets no limit', async () => {
  const { browser, page } = await open(script, machines({ hosts: [], write: request => request.method === 'POST'
    ? { body: { id: 'h2', name: 'Desk', install_command: 'curl https://fixture.test/pair | sh',
        ...(request.path.endsWith('/pairing') ? {} : { expires_at: new Date(2026, 11, 30, 13, 20).getTime() / 1000 }) } } : undefined }))
  try {
    await page.getByRole('button', { name: 'Add machine' }).click()
    await page.getByPlaceholder('My MacBook').press('Enter')
    await page.getByText(/it works once, until .*30.*20/).waitFor()
    assert.equal(await page.getByText(/no time limit/).count(), 0)
    await page.getByRole('button', { name: 'Make a new command' }).click()
    await page.getByText(/it works once, with no time limit, until the machine pairs or you remove it\./).waitFor()
  } finally { await browser.close() }
})

test('pairing starts on Mac or Linux, and Windows swaps in the PowerShell command, also after replacing it', async () => {
  let made = 0
  const { browser, page } = await open(script, machines({ hosts: [], write: request => {
    if (request.method !== 'POST') return undefined
    made += 1
    return { body: { id: 'h2', name: 'Desk', install_command: `curl https://fixture.test/i/${made} | sh`,
      windows_install_command: `irm https://fixture.test/w/${made} | iex` } }
  } }))
  try {
    await page.getByRole('button', { name: 'Add machine' }).click()
    await page.getByPlaceholder('My MacBook').press('Enter')
    await page.getByText('curl https://fixture.test/i/1 | sh').waitFor()
    const unix = page.getByRole('button', { name: 'Mac or Linux' })
    const windows = page.getByRole('button', { name: 'Windows' })
    assert.equal(await unix.getAttribute('aria-pressed'), 'true')
    assert.equal(await windows.getAttribute('aria-pressed'), 'false')
    await page.getByRole('button', { name: 'Copy command' }).click()
    await page.getByRole('button', { name: 'Copied' }).waitFor()
    await windows.click()
    await page.getByText('irm https://fixture.test/w/1 | iex').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Copied' }).count(), 0)
    await page.getByText(/in PowerShell on the machine/).waitFor()
    assert.equal(await page.getByText('curl https://fixture.test/i/1 | sh').count(), 0)
    assert.equal(await windows.getAttribute('aria-pressed'), 'true')
    await page.getByRole('button', { name: 'Make a new command' }).click()
    await page.getByText('irm https://fixture.test/w/2 | iex').waitFor()
    await unix.click()
    await page.getByText('curl https://fixture.test/i/2 | sh').waitFor()
  } finally { await browser.close() }
})

test('choosing Windows for one machine does not carry over to the next', async () => {
  const waiting = (id, name) => laptop({ id, name, paired: false, online: false })
  const { browser, page } = await open(script, request => {
    const [, id] = request.path.match(/^\/api\/connect\/hosts\/(\w+)\/pairing$/) || []
    if (id) return { body: { id, name: id, install_command: `curl https://fixture.test/i/${id} | sh`,
      windows_install_command: `irm https://fixture.test/w/${id} | iex` } }
    return machines({ hosts: [waiting('desk', 'Desk'), waiting('studio', 'Studio')] })(request)
  })
  const pair = async name => {
    await page.getByRole('button', { name: `Show details for ${name}` }).click()
    await page.getByRole('button', { name: 'Pair machine' }).click()
  }
  try {
    await pair('Desk')
    await page.getByRole('button', { name: 'Windows' }).click()
    await page.getByText('irm https://fixture.test/w/desk | iex').waitFor()
    await pair('Studio')
    await page.getByText('curl https://fixture.test/i/studio | sh').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Mac or Linux' }).getAttribute('aria-pressed'), 'true')
  } finally { await browser.close() }
})

test('a Möbius without a Windows command shows no machine choice', async () => {
  const { browser, page } = await open(script, machines({ hosts: [], write: request => request.method === 'POST'
    ? { body: { id: 'h2', name: 'Desk', install_command: 'curl https://fixture.test/pair | sh' } } : undefined }))
  try {
    await page.getByRole('button', { name: 'Add machine' }).click()
    await page.getByPlaceholder('My MacBook').press('Enter')
    await page.getByText('curl https://fixture.test/pair | sh').waitFor()
    assert.equal(await page.getByRole('group', { name: 'Machine type' }).count(), 0)
  } finally { await browser.close() }
})

test('rename validates locally and shows the server’s reason in the row', async () => {
  const { browser, page, requests } = await open(script, machines({ write: request => request.method === 'PATCH'
    ? { status: 409, body: { detail: 'Another machine already uses that name.' } } : undefined }))
  try {
    await page.getByRole('button', { name: 'Rename Laptop' }).click()
    const input = page.getByRole('textbox', { name: 'Rename Laptop' })
    await input.fill('  ')
    await input.press('Enter')
    await page.getByText('Enter a machine name.').waitFor()
    assert.equal(requests.filter(item => item.method === 'PATCH').length, 0)
    await input.fill('Desk')
    await page.getByRole('button', { name: 'Save' }).click()
    await page.getByRole('alert').filter({ hasText: 'Another machine already uses that name.' }).waitFor()
    assert.equal(await input.inputValue(), 'Desk')
    await input.press('Escape')
    assert.equal(await input.count(), 0)
  } finally { await browser.close() }
})

test('stop asks in place; Not now never stops the command', async () => {
  const hosts = [laptop({ active_commands: [{ id: 'c1', label: 'make test', state: 'running', started_at: 1 }] })]
  const { browser, page, count } = await open(script, machines({ hosts, write: () => ({ body: {} }) }))
  try {
    await expand(page)
    await page.getByRole('button', { name: 'Stop command', exact: true }).click()
    await page.getByRole('button', { name: 'Not now' }).click()
    assert.equal(count('POST', '/api/connect/hosts/h1/commands/c1/cancel'), 0)
    await page.getByRole('button', { name: 'Stop command', exact: true }).click()
    await page.getByRole('button', { name: 'Stop command and its processes' }).click()
    await page.waitForFunction(() => !document.body.textContent.includes('Stop command and its processes'))
    assert.equal(count('POST', '/api/connect/hosts/h1/commands/c1/cancel'), 1)
  } finally { await browser.close() }
})

test('a failed action shows the server’s reason, or a plain fallback when the connection drops', async () => {
  for (const [reply, message] of [
    [{ status: 409, body: { detail: 'Laptop is running a command.' } }, 'Laptop is running a command.'],
    [{ abort: true }, 'Couldn’t disconnect this machine.'],
  ]) {
    const { browser, page } = await open(script, machines({ write: request => request.method === 'DELETE' ? reply : undefined }))
    try {
      await expand(page)
      await page.getByRole('button', { name: 'Disconnect machine' }).click()
      await page.getByRole('button', { name: 'Confirm disconnect' }).click()
      await page.getByText(message).waitFor()
      assert.equal(await page.getByText('Laptop', { exact: true }).count(), 1)
    } finally { await browser.close() }
  }
})

test('runner updates run the advertised installer with a bounded timeout', async () => {
  const hosts = [laptop({ runner_update_available: true, update_command: 'python3 runner.py --update' })]
  const { browser, page, requests } = await open(script, machines({ hosts, write: request => request.path.endsWith('/exec')
    ? { body: { exit_code: 0, outcome: 'completed' } } : undefined }))
  try {
    await expand(page)
    await page.getByRole('button', { name: 'Update runner' }).click()
    await page.getByRole('button', { name: 'Confirm update' }).click()
    await page.getByText('Installer finished; Connect has not confirmed the updated runner yet.').waitFor()
    assert.deepEqual(requests.find(item => item.path.endsWith('/exec')).body, { cmd: 'python3 runner.py --update', timeout: 180 })
  } finally { await browser.close() }
})

test('a runner supervised by another Möbius explains its update instead of offering one', async () => {
  const hosts = [laptop({ runner_update_available: true, runner_managed: 'mobius', update_command: 'x' })]
  const { browser, page } = await open(script, machines({ hosts }))
  try {
    await expand(page)
    await page.getByText('It installs the current runner the next time it restarts.').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Update runner' }).count(), 0)
  } finally { await browser.close() }
})

test('a stale machine list stays readable while remote changes are paused', async () => {
  let reads = 0
  // A busy machine polls every 1.5 seconds, so the failure arrives quickly.
  const hosts = [laptop({ busy: true })]
  const { browser, page } = await open(script, request => {
    if (request.path === '/api/connect/hosts') return ++reads === 1 ? { body: { hosts } } : { status: 503 }
    if (request.path === '/api/connect/outbound') return { body: { connections: [] } }
  })
  try {
    await page.getByText('remote actions are paused until it refreshes', { exact: false }).waitFor({ timeout: 5000 })
    assert.equal(await page.getByText('Laptop', { exact: true }).count(), 1)
    assert.equal(await page.getByRole('button', { name: 'Add machine' }).isDisabled(), true)
    assert.equal(await page.getByRole('button', { name: 'Rename Laptop' }).isDisabled(), true)
  } finally { await browser.close() }
})

test('switching tabs during the first load still finishes loading Machines', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const answer = machines()
  const { browser, page } = await open(script, async request => {
    if (request.method === 'GET' && request.path === '/api/connect/hosts') await gate
    return answer(request)
  })
  try {
    await page.evaluate(() => {
      window.signals = []
      window.mobius.signal = (name, data) => window.signals.push(name)
    })
    await page.getByRole('tab', { name: /Shared Möbius/ }).click()
    release()
    await page.waitForFunction(() => window.signals.includes('app_ready'))
    await page.getByRole('tab', { name: 'Machines' }).click()
    await page.getByText('Laptop', { exact: true }).waitFor()
    assert.equal(await page.getByText('Loading Connect…').count(), 0)
  } finally { await browser.close() }
})

test('hiding Machines pauses output tails and keeps each read position', async () => {
  const hosts = [laptop({ active_commands: [{ id: 'c1', label: 'make test', state: 'running', started_at: 1 }] })]
  const OUTPUT = '/api/connect/hosts/h1/commands/c1/output'
  const { browser, page, requests } = await open(script, machines({ hosts, write: request => request.path === OUTPUT
    ? { body: { chunks: request.query === '?after=0' ? [{ seq: 0, stream: 'stdout', text: 'one\n' }, { seq: 1, stream: 'stdout', text: 'two\n' }] : [], next: 2 } }
    : undefined }))
  const reads = () => requests.filter(item => item.path === OUTPUT).map(item => item.query)
  try {
    await page.waitForFunction(() => document.body.textContent.includes('two'))
    await page.getByRole('tab', { name: /Shared Möbius/ }).click()
    const hidden = reads().length
    await page.waitForTimeout(2000)
    assert.equal(reads().length, hidden, 'no output reads while Machines is hidden')
    await page.getByRole('tab', { name: 'Machines' }).click()
    await page.waitForTimeout(1700)
    const resumed = reads().slice(hidden)
    assert.ok(resumed.length > 0, 'output polling resumes')
    assert.ok(resumed.every(query => query === '?after=2'), `resumed from the kept position: ${resumed}`)
  } finally { await browser.close() }
})

test('a briefly stale machine list pauses output tails without losing positions', async () => {
  const hosts = [laptop({ active_commands: [{ id: 'c1', label: 'make test', state: 'running', started_at: 1 }] })]
  const OUTPUT = '/api/connect/hosts/h1/commands/c1/output'
  let down = false
  const answer = machines({ hosts, write: request => request.path === OUTPUT
    ? { body: { chunks: request.query === '?after=0' ? [{ seq: 0, stream: 'stdout', text: 'one\n' }, { seq: 1, stream: 'stdout', text: 'two\n' }] : [], next: 2 } }
    : undefined })
  const { browser, page, requests } = await open(script, request =>
    down && request.method === 'GET' && request.path === '/api/connect/hosts' ? { status: 503 } : answer(request))
  const reads = () => requests.filter(item => item.path === OUTPUT).map(item => item.query)
  try {
    await page.waitForFunction(() => document.body.textContent.includes('two'))
    down = true
    await page.getByText('Showing the last successful list', { exact: false }).first().waitFor()
    const paused = reads().length
    await page.waitForTimeout(2000)
    assert.equal(reads().length, paused, 'no output reads while the list is stale')
    down = false
    await page.waitForTimeout(7000)
    const resumed = reads().slice(paused)
    assert.ok(resumed.length > 0, 'output polling resumes')
    assert.ok(resumed.every(query => query === '?after=2'), `resumed from the kept position: ${resumed}`)
  } finally { await browser.close() }
})
