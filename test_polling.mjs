import assert from 'node:assert/strict'
import test from 'node:test'
import { bundle, open } from './fixture.mjs'

const script = await bundle(`
  import { useCallback } from 'react'
  import { usePolledList } from './connect-ui.jsx'
  function Lists() {
    const headers = useCallback(() => ({}), [])
    const hosts = usePolledList('/hosts', 'hosts', 'Hosts', headers, { interval: 30 })
    const outbound = usePolledList('/outbound', 'connections', 'Outbound', headers, { interval: 30 })
    const offers = usePolledList('/offers', 'received', 'Offers', headers, { interval: 30 })
    return <div>{hosts.status} {outbound.status} {offers.status}</div>
  }
  createRoot(document.getElementById('root')).render(<Lists />)
`)

test('a slow timed read does not starve its list or pause other lists', async () => {
  let releaseHost
  let hostReads = 0
  const heldHost = new Promise(resolve => { releaseHost = resolve })
  const { browser, page, count } = await open(script, async request => {
    if (request.path === '/hosts') {
      if (++hostReads === 1) await heldHost
      return { body: { hosts: [] } }
    }
    if (request.path === '/outbound') return { body: { connections: [] } }
    if (request.path === '/offers') return { body: { received: [], sent: [] } }
  })
  try {
    await page.waitForTimeout(140)
    assert.equal(count('GET', '/hosts'), 1, 'timer does not replace a slow read')
    assert.ok(count('GET', '/outbound') > 1, 'outbound continues independently')
    assert.ok(count('GET', '/offers') > 1, 'offers continues independently')
    releaseHost()
    await page.waitForFunction(() => document.getElementById('root').textContent === 'ready ready ready')
    await page.waitForTimeout(100)
    assert.ok(count('GET', '/hosts') > 1, 'hosts resumes after its read settles')
  } finally { releaseHost(); await browser.close() }
})
