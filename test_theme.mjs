import assert from 'node:assert/strict'
import test from 'node:test'
import { bundle, open } from './fixture.mjs'

const script = await bundle(`
  import App from './index.jsx'
  createRoot(document.getElementById('root')).render(<App appId={42} token="fixture"/>)
`)
const base = { font: 'system-ui, sans-serif', accent: '#8b6cf7', 'accent-hover': '#7c5ce6', 'accent-fg': '#ffffff' }
// The shipped palettes immediately before mobius#1969, without any text/fill roles.
const light = { bg: '#f0eeeb', surface: '#ffffff', 'surface-2': '#e8e6e2', text: '#1c1b1a', green: '#059669', danger: '#ef4444' }
const dark = { bg: '#0d0d0d', surface: '#171717', 'surface-2': '#212121', text: '#ececec', green: '#10b981', danger: '#f87171' }
const fills = { 'accent-fill': '#7c5ce6', 'accent-fill-hover': '#7053cf', 'danger-fill': '#dc2626' }
const lightRoles = { ...fills, 'accent-text': '#6548d4', 'danger-text': '#b91c1c', 'green-text': '#046c4e', 'warning-text': '#8f5a00' }
const darkRoles = { ...fills, 'accent-text': '#957cf8', 'danger-text': '#f87171', 'green-text': '#10b981', 'warning-text': '#d8922f' }
const custom = { accent: '#00977a', 'accent-text': '#006252', 'accent-fill': '#006f5f', 'accent-fill-hover': '#006455' }
const rgb = hex => hex.slice(1).match(/../g).map(channel => parseInt(channel, 16))
const hosts = [
  { id: 'one', name: 'Sample laptop', paired: true, online: true },
  { id: 'two', name: 'Sample workstation', paired: true, online: true, busy: true },
  { id: 'three', name: 'Sample desktop', paired: false, online: false },
]
const invitation = { grant_id: 'a'.repeat(24), name: 'Sample studio', origin: 'https://studio.example', status: 'invited', unread: true }
const answer = request => {
  if (request.method === 'POST' && request.path === '/api/connect/hosts') {
    return { status: 400, body: { detail: 'Sample error' } }
  }
  return ({
    '/api/connect/hosts': { body: { hosts } },
    '/api/connect/outbound': { body: { connections: [] } },
    '/api/connect/browser-access': { body: { grants: [] } },
    '/api/connect/browser-access/shared': { body: { instances: [invitation] } },
  })[request.path]
}

function colours(locator) {
  return locator.evaluate(element => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')
    const paint = css => { ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1) }
    const pixel = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    const surfaces = []
    for (let node = element; node; node = node.parentElement) surfaces.unshift(getComputedStyle(node).backgroundColor)
    paint('white')
    surfaces.forEach(paint)
    const bg = pixel()
    const { color, filter } = getComputedStyle(element)
    paint(color)
    return { bg, fg: pixel(), filter }
  })
}

async function readable(locator) {
  const { bg, fg, filter } = await colours(locator)
  const luminance = ([r, g, b]) => [r, g, b].map(v => v / 255)
    .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0)
  const levels = [luminance(bg), luminance(fg)].sort((a, b) => b - a)
  const contrast = (levels[0] + 0.05) / (levels[1] + 0.05)
  assert.ok(contrast >= 4.5, `${await locator.innerText()} has only ${contrast.toFixed(2)}:1 contrast`)
  assert.equal(filter, 'none', 'do not alter the foreground with a filter')
  return { bg, fg }
}

for (const [label, palette] of [
  ['pre-role light', light], ['pre-role dark', dark],
  ['current light', { ...light, ...lightRoles }], ['current dark', { ...dark, ...darkRoles }],
  ['current light with custom accent', { ...light, ...lightRoles, ...custom }],
  ['current light with a custom button fill', { ...light, ...lightRoles, 'btn-fill': '#d8e8e4', 'btn-fill-hover': '#c6dcd6' }],
]) {
  test(`status text, the tab badge, and enabled buttons are readable in ${label}`, async () => {
    const { browser, page } = await open(script, answer)
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.addStyleTag({ content: `:root { ${Object.entries({ ...base, ...palette }).map(([key, value]) => `--${key}:${value};`).join('')} }` })
      await readable(page.getByText('Online', { exact: true }))
      await readable(page.getByText('Working', { exact: true }))
      const warning = await readable(page.getByText('Waiting to pair'))
      assert.deepEqual(warning.fg, rgb(palette['warning-text'] || palette.text))
      const badge = await readable(page.getByLabel('1 unread invitations'))
      await page.getByRole('button', { name: 'Add machine' }).click()
      const primary = page.getByRole('button', { name: 'Continue' })
      const resting = await readable(primary)
      assert.deepEqual(resting.bg, rgb(palette['btn-fill'] || palette['surface-2']))
      await primary.hover()
      const hovered = await readable(primary)
      assert.notDeepEqual(hovered.bg, resting.bg)
      if (palette['accent-fill']) {
        assert.deepEqual(badge.bg, rgb(palette['accent-fill']))
      }
      if (palette['btn-fill-hover']) assert.deepEqual(hovered.bg, rgb(palette['btn-fill-hover']))
      await primary.click()
      await readable(page.locator('.cn-error'))
      await page.getByRole('button', { name: 'Show details for Sample laptop' }).click()
      const danger = page.getByRole('button', { name: 'Disconnect machine' })
      const normal = await readable(danger)
      await danger.hover()
      const hover = await readable(danger)
      assert.notDeepEqual(hover.bg, normal.bg)
      assert.deepEqual(hover.fg, normal.fg)
    } finally { await browser.close() }
  })
}
