// @ts-check
import { createShop, FIXES, shopConfig } from '../examples/shop.js'
import { audit } from '../src/engine.js'
import { createProvider, direct } from '../src/provider.js'
import { body, CSS } from '../src/report.js'

/** @typedef {import('../examples/shop.js').Fix} Fix */
const ALL = /** @type {Fix[]} */ (Object.keys(FIXES)), PRESETS = { none: [], usual: ['signature', 'timestamp', 'crashes', 'answers'], all: ALL }
const secret = 'whsec_only_for_this_page'
/** @param {string} id */
const find = id => /** @type {HTMLElement} */ (document.getElementById(id))

document.head.append(Object.assign(document.createElement('style'), { textContent: CSS }))
find('fixes').innerHTML = ALL.map(f => `<label><input type="checkbox" name="${f}"><span>${FIXES[f]}</span></label>`).join('')
const boxes = /** @type {HTMLInputElement[]} */ ([...find('fixes').querySelectorAll('input')])
const buttons = /** @type {HTMLButtonElement[]} */ ([...document.querySelectorAll('[data-preset]')])

let run = 0
async function check() {
  const mine = ++run, fixes = /** @type {Fix[]} */ (boxes.filter(b => b.checked).map(b => b.name)), out = find('report')
  for (const b of buttons) b.setAttribute('aria-pressed', String([...PRESETS[/** @type {keyof typeof PRESETS} */ (b.dataset.preset)]].sort().join() === [...fixes].sort().join()))
  out.classList.add('old')
  // The slow provider waits 700 ms, the shop gives up after 150.
  const provider = createProvider({ slow: 700 })
  const shop = createShop({ secret, provider: 'https://provider.test', fixes, patience: 150, fetch: direct(provider.handle) })
  const report = await audit({ ...shopConfig('https://shop.test', secret), limits: { settle: 12, wait: 150, checkout: 400 } }, { fetch: direct(shop), provider })
  if (mine !== run) return
  out.innerHTML = body(report)
  out.classList.remove('old')
}
for (const b of boxes) b.addEventListener('change', check)
for (const b of buttons) b.addEventListener('click', () => {
  const on = /** @type {string[]} */ (PRESETS[/** @type {keyof typeof PRESETS} */ (b.dataset.preset)])
  for (const x of boxes) x.checked = on.includes(x.name)
  void check()
})
buttons[1].click()
