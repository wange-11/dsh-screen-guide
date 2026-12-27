// Installed-app shortcut discovery for the live decision prompt.
//
// Windows machines often have look-alike shortcuts on the desktop and in the
// Start Menu (for example WorkBuddy and WorkBuddy AI). The decision model sees only a
// screenshot; this narrow list gives it the exact local names so it can tell
// the user's named app apart. Only *.lnk filenames are read — no process,
// command-line, account, or file-content data.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function shortcutDirs() {
  if (process.platform !== 'win32') return []
  const home = os.homedir()
  const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
  const programData = process.env.ProgramData || 'C:\\ProgramData'
  const publicDir = process.env.PUBLIC || 'C:\\Users\\Public'
  return [
    path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(home, 'Desktop'),
    path.join(publicDir, 'Desktop'),
  ]
}

export function listShortcutNames(dirs = shortcutDirs()) {
  const found = new Map()
  const walk = (dir, depth) => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 2) walk(full, depth + 1)
      } else if (/\.lnk$/i.test(entry.name)) {
        const name = path.basename(entry.name, path.extname(entry.name)).replace(/\s+/g, ' ').trim()
        if (name && !found.has(name.toLowerCase())) found.set(name.toLowerCase(), name)
      }
    }
  }
  for (const dir of dirs || []) walk(dir, 0)
  return [...found.values()].sort((a, b) => a.localeCompare(b))
}

export function relatedInstalledApps(task, app = '', names = listShortcutNames()) {
  const STOP = new Set(['the', 'and', 'for', 'with', 'app', 'apps', 'exe', 'application'])
  const hay = `${task || ''} ${app || ''}`.toLowerCase().replace(/\s+/g, ' ').slice(0, 1200)
  const scored = []
  for (const name of names || []) {
    const label = String(name || '').trim()
    if (!label) continue
    const lower = label.toLowerCase()
    let score = 0
    if (hay.includes(lower)) score = 1000 + lower.length
    const tokens = lower.split(/[^a-z0-9\u4e00-\u9fff]+/u).filter((t) => t.length >= 3 && !STOP.has(t))
    for (const token of tokens) if (hay.includes(token)) score = Math.max(score, 100 + token.length)
    if (score) scored.push({ name: label, score })
  }
  return scored
    .sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name))
    .slice(0, 16)
    .map((x) => x.name)
}
