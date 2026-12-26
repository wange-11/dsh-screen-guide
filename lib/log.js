// Tiny ring-buffer logger. Never records screen content, only events, timings
// and short error strings, capped so the file cannot grow without bound.

import fs from 'node:fs'

export function createLog(file, { maxLines = 400, mirror = null } = {}) {
  function append(obj) {
    try {
      let lines = []
      try {
        lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
      } catch { /* first run */ }
      lines.push(JSON.stringify({ ts: Date.now(), ...obj }))
      if (lines.length > maxLines) lines = lines.slice(-maxLines)
      fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8')
    } catch { /* logging must never break the guide */ }
    if (typeof mirror === 'function') {
      try { mirror(obj) } catch { /* ignore */ }
    }
  }
  return {
    event: (ev, data = {}) => append({ ev, ...data }),
    read: (n = 80) => {
      try {
        return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-n).map((l) => JSON.parse(l))
      } catch {
        return []
      }
    },
  }
}
