// @ts-check
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { CHECKS } from '../src/checks.js'
import { LABEL } from '../src/report.js'

/** docs/CHECKS.md is made from the code, so it cannot describe something else. `npm run docs` writes it, a test compares it. */
export function checksPage() {
  const out = ['# What is checked', '', '<!-- Made by "npm run docs" from src/checks.js -->']
  for (const area of new Set(CHECKS.map(c => c.area))) {
    out.push('', `## ${area}`)
    for (const c of CHECKS.filter(x => x.area === area)) out.push('', `### ${c.title}`, '', `\`${c.id}\`, ${LABEL[c.severity].toLowerCase()}`, '', `**Why it matters.** ${c.why}`, '', `**How to fix.** ${c.fix}`)
  }
  return out.join('\n') + '\n'
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) writeFileSync(new URL('CHECKS.md', import.meta.url), checksPage())
