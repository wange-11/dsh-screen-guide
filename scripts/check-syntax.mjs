// Syntax gate: runs `node --check` on every JS/MJS file we ship, validates
// package.json, and checks that the files referenced by package.json exist.
//   node scripts/check-syntax.mjs

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dirs = ['lib', 'helper', 'client', 'scripts', 'test']
const files = []

function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === 'out' || ent.name.startsWith('.')) continue
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(full)
    else if (/\.(mjs|js)$/.test(ent.name)) files.push(full)
  }
}
for (const d of dirs) {
  const p = path.join(root, d)
  if (fs.existsSync(p)) walk(p)
}

let failed = 0
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' })
  if (r.status !== 0) {
    failed += 1
    console.error('SYNTAX FAIL', path.relative(root, f))
    console.error((r.stderr || r.stdout || '').split('\n').slice(0, 6).join('\n'))
  }
}
console.log(`checked ${files.length} JS files, ${failed} failed`)

// package.json sanity + referenced files exist
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const mustExist = [
  pkg.main,
  pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch,
  'helper/index.js', 'helper/ocr-worker.py', 'client/pill.js',
  'README.md', 'README.zh.md', 'LICENSE', 'CHANGELOG.md',
  'docs/ARCHITECTURE.md', 'docs/LATENCY.md',
]
let missing = 0
for (const rel of mustExist) {
  if (!rel) continue
  if (!fs.existsSync(path.join(root, rel))) {
    missing += 1
    console.error('MISSING', rel)
  }
}
console.log(`package files: ${mustExist.filter(Boolean).length - missing}/${mustExist.filter(Boolean).length} present`)

// Every local .js/.mjs/.py path named by an npm script must exist.
let missingScripts = 0
for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
  for (const m of String(cmd).matchAll(/[^\s"']+\.(?:mjs|js|py)\b/g)) {
    const rel = m[0].replace(/^\.\//, '')
    if (rel.includes('*')) continue
    if (!fs.existsSync(path.join(root, rel))) {
      missingScripts += 1
      console.error('MISSING SCRIPT TARGET', name, rel)
    }
  }
}
console.log(`script targets: ${missingScripts === 0 ? 'all present' : missingScripts + ' missing'}`)
if (failed > 0 || missing > 0 || missingScripts > 0) process.exit(1)
console.log('CHECK_SYNTAX_OK')
