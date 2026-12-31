// @ts-check
/** @typedef {import('./engine.js').Report} Report @typedef {import('./engine.js').Finding} Finding */

export const LABEL = { loses: 'Loses money', risk: 'Can lose money', hygiene: 'Worth fixing' }
const HELP = 'https://finchain-solutions.com/en/services/payments/payment-integration-audit/'
const ORDER = { loses: 0, risk: 1, hygiene: 2 }

/** @param {Report} r */
export function headline({ count: c }) {
  /** @param {number} n */
  const ways = n => (n === 1 ? 'one way' : `${n} ways`)
  if (c.loses) return `Found ${ways(c.loses)} to lose money`
  if (c.risk) return `Found ${c.risk === 1 ? 'one risk' : `${c.risk} risks`} for your money`
  if (c.hygiene) return 'No way to lose money found, some things are worth fixing'
  return c.pass ? 'Everything that was checked works' : 'Nothing could be checked'
}
/** @param {Report} r */
export const summary = ({ count: c }) => `${c.pass} passed, ${c.loses + c.risk + c.hygiene} failed, ${c.skip} not checked`
/** @param {Report} r */
export const failures = r => r.findings.filter(f => f.status === 'fail').sort((a, b) => ORDER[a.severity] - ORDER[b.severity])

// ---- terminal ----

/** @param {boolean} color */
export function painter(color) {
  /** @param {number} code */
  const c = code => /** @param {string} s */ s => (color ? `\x1b[${code}m${s}\x1b[0m` : s)
  return { red: c(31), yellow: c(33), green: c(32), dim: c(2), bold: c(1) }
}
/** @param {Finding} f @param {ReturnType<typeof painter>} p */
export function line(f, p) {
  if (f.status === 'pass') return `  ${p.green('✓')} ${f.title}`
  if (f.status === 'skip') return `  ${p.dim('–')} ${p.dim(f.title)}`
  return f.severity === 'hygiene' ? `  ${p.yellow('!')} ${f.title}` : `  ${p.red('✗')} ${p.bold(f.title)}`
}
/** @param {Report} r @param {ReturnType<typeof painter>} p */
export function text(r, p) {
  const out = ['', p.bold(headline(r)), summary(r)]
  for (const f of failures(r)) {
    out.push('', `${(f.severity === 'hygiene' ? p.yellow : p.red)(LABEL[f.severity].toUpperCase())}  ${p.bold(f.title)}  ${p.dim(f.id)}`)
    out.push(...f.evidence.map(e => `  ${e}`), `  ${p.dim('Why it matters:')} ${f.why}`, `  ${p.dim('How to fix:')} ${f.fix}`)
  }
  const skipped = Map.groupBy ? Map.groupBy(r.findings.filter(f => f.status === 'skip'), f => f.evidence[0]) : new Map()
  if (skipped.size) out.push('', p.bold('Not checked'))
  for (const [why, list] of skipped) out.push(`  ${why}: ${list.map((/** @type {Finding} */ f) => f.id).join(', ')}`)
  return out.join('\n')
}

// ---- files ----

/** @param {unknown} s */
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

/** The inside of the HTML report. The live demo uses it too. @param {Report} r */
export function body(r) {
  const failed = failures(r), areas = [...new Set(r.findings.map(f => f.area))]
  /** @param {Finding} f */
  const card = f => `<article class="${f.severity}"><p class="tag">${LABEL[f.severity]}</p><h3>${esc(f.title)}</h3>
<ul>${f.evidence.map(e => `<li>${esc(e)}</li>`).join('')}</ul><dl><dt>Why it matters</dt><dd>${esc(f.why)}</dd><dt>How to fix</dt><dd>${esc(f.fix)}</dd></dl></article>`
  const mark = { pass: '✓', fail: '✗', skip: '–' }, word = { pass: 'passed', fail: 'failed', skip: 'not checked' }
  return `<header class="${r.count.loses ? 'loses' : r.count.risk ? 'risk' : 'fine'}"><h2>${headline(r)}</h2><p>${summary(r)}</p></header>
${areas.map(a => `<section class="area"><h3>${esc(a)}</h3><ul class="list">${r.findings.filter(f => f.area === a).map(f =>
    `<li class="${f.status} ${f.severity}"><b aria-label="${word[f.status]}">${mark[f.status]}</b><span>${esc(f.title)}${f.status === 'skip' ? `<small>${esc(f.evidence[0])}</small>` : ''}</span></li>`).join('')}</ul></section>`).join('')}
${failed.length ? `<section class="details"><h2>What to fix, most expensive first</h2>${failed.map(card).join('')}</section>` : ''}`
}

export const CSS = `:root{color-scheme:light dark;--bg:light-dark(#f4f6f8,#10161d);--paper:light-dark(#fff,#18212b);--ink:light-dark(#17222d,#e6ebf0);--soft:light-dark(#566675,#9babba);--line:light-dark(#dbe2e8,#2b3845);--red:light-dark(#b3261e,#ff9a90);--redbg:light-dark(#fbe9e7,#3b1c1a);--amber:light-dark(#8a5300,#f3bd62);--amberbg:light-dark(#fdf1d8,#352a12);--green:light-dark(#11693f,#76d6a4);--greenbg:light-dark(#e2f3e9,#12352a)}
.report{font:16px/1.5 'Segoe UI',system-ui,-apple-system,sans-serif;color:var(--ink)}.report h2,.report h3,.report p,.report ul,.report dl,.report dd{margin:0;padding:0}
.report header{padding:22px 26px;border-radius:12px;background:var(--greenbg);color:var(--green)}.report header.loses{background:var(--redbg);color:var(--red)}.report header.risk{background:var(--amberbg);color:var(--amber)}.report header h2{font-size:28px;line-height:1.2;letter-spacing:-.01em}.report header p{color:var(--ink);margin-top:6px}
.report .area{margin-top:24px}.report .area h3{font-size:16px;margin-bottom:6px}.report .list{list-style:none;display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:0 28px}.report .list li{display:flex;gap:10px;padding:7px 0;border-top:1px solid var(--line);font-size:15px}.report .list b{width:16px;text-align:center}.report .list small{display:block;color:var(--soft)}
.report .pass b{color:var(--green)}.report .fail{font-weight:600}.report .fail b{color:var(--red)}.report .fail.hygiene b{color:var(--amber)}.report .skip{color:var(--soft)}
.report .details{margin-top:34px}.report .details h2{font-size:21px}.report article{margin-top:14px;padding:18px 22px;border-radius:12px;background:var(--paper);border:1px solid var(--line);break-inside:avoid}.report article h3{font-size:18px}.report .tag{font-size:14px;font-weight:600;color:var(--red)}.report .risk .tag,.report .hygiene .tag{color:var(--amber)}
.report article ul{list-style:none;margin:10px 0 14px;padding:10px 14px;border-radius:8px;background:var(--bg);font:14px/1.6 ui-monospace,Consolas,monospace;overflow-wrap:anywhere}.report dt{font-weight:600;font-size:14px;margin-top:8px}`

/** @param {Report} r */
export const html = r => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment integration report: ${esc(r.target)}</title>
<style>${CSS} body{margin:0;background:var(--bg)}main{max-width:980px;margin:0 auto;padding:32px 20px}.meta{color:var(--soft);margin:0 0 16px}h1{font-size:18px;margin:0}footer{margin-top:36px;color:var(--soft);font-size:15px}a{color:inherit}</style>
<main class="report"><h1>Payment integration report</h1><p class="meta">${esc(r.target)}, ${esc(r.at.slice(0, 16).replace('T', ' '))} UTC</p>${body(r)}
<footer><p>These are automatic checks of a test system. They find common mistakes and do not prove that there are no others.</p><p>Made with <a href="https://github.com/finchain-solutions/payment-integration-audit">payment-integration-audit</a> by FinChain Solutions. <a href="${HELP}">Ask our engineers to look deeper</a></p></footer></main></html>`

/** For the test report of a CI system. @param {Report} r */
export const junit = r => `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="payment-integration-audit" tests="${r.findings.length}" failures="${r.findings.filter(f => f.status === 'fail').length}" skipped="${r.count.skip}">
${r.findings.map(f => `  <testcase classname="${esc(f.area)}" name="${esc(f.title)}" time="${f.ms / 1000}">${
    f.status === 'fail' ? `<failure type="${f.severity}" message="${esc(f.evidence.join('; '))}">${esc(f.fix)}</failure>` : f.status === 'skip' ? `<skipped message="${esc(f.evidence[0])}"/>` : ''}</testcase>`).join('\n')}
</testsuite>
`
