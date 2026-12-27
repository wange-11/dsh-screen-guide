// Local anchor matching: find where on screen a live step's text anchor
// lives, using OCR lines with bounding boxes. Pure functions, no I/O.
//
// OCR noise we must survive: CJK characters split by spaces ("点 击 安 装"),
// full-width punctuation, case differences, and single-character misreads
// ("lnstall Now" vs "Install Now"). Hence: normalise to letters/digits/CJK,
// score by containment + bigram Dice coefficient, and allow sliding windows
// over words inside a line (OCR often merges several UI labels into one line).

const STRIP_RE = /[^\p{L}\p{N}]+/gu

/** Lowercase, NFKC, keep only letters/digits (incl. CJK). */
export function normalizeText(s) {
  return String(s == null ? '' : s).normalize('NFKC').toLowerCase().replace(STRIP_RE, '')
}

/** Multiset of character bigrams (single characters for 1-char strings). */
export function bigrams(s) {
  const m = new Map()
  if (!s) return m
  if (s.length === 1) {
    m.set(s, 1)
    return m
  }
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2)
    m.set(g, (m.get(g) || 0) + 1)
  }
  return m
}

/** Sørensen–Dice coefficient over character bigrams (0..1). */
export function dice(a, b) {
  if (!a || !b) return 0
  if (a === b) return 1
  const ba = bigrams(a)
  const bb = bigrams(b)
  let sizeA = 0
  let sizeB = 0
  for (const v of ba.values()) sizeA += v
  for (const v of bb.values()) sizeB += v
  if (!sizeA || !sizeB) return 0
  let inter = 0
  for (const [g, v] of ba) {
    const w = bb.get(g)
    if (w) inter += Math.min(v, w)
  }
  return (2 * inter) / (sizeA + sizeB)
}

/** Similarity of one normalised anchor against one normalised candidate (0..1). */
export function scoreMatch(anchorNorm, candNorm) {
  if (!anchorNorm || !candNorm) return 0
  if (anchorNorm === candNorm) return 1
  if (candNorm.includes(anchorNorm)) {
    // Anchor sits inside a longer OCR line: strong, slightly less when the line
    // is mostly other text.
    return 0.86 + 0.12 * (anchorNorm.length / candNorm.length)
  }
  if (anchorNorm.includes(candNorm) && candNorm.length >= Math.max(2, anchorNorm.length * 0.5)) {
    return 0.72 + 0.12 * (candNorm.length / anchorNorm.length)
  }
  // Fuzzy: tolerate OCR misreads. Length ratio guards against tiny candidates
  // matching huge anchors by coincidence.
  const la = anchorNorm.length
  const lc = candNorm.length
  const ratio = Math.min(la, lc) / Math.max(la, lc)
  if (ratio < 0.55) return 0
  const d = dice(anchorNorm, candNorm)
  return d >= 0.5 ? d * 0.78 * (0.75 + 0.25 * ratio) : 0
}

function unionBox(items) {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const it of items) {
    x0 = Math.min(x0, it.x)
    y0 = Math.min(y0, it.y)
    x1 = Math.max(x1, it.x + it.w)
    y1 = Math.max(y1, it.y + it.h)
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/**
 * Expand OCR lines into match candidates: the whole line plus every window of
 * 1..5 consecutive words. Returns [{ norm, text, rect }].
 */
export function buildCandidates(lines, maxWindow = 5) {
  const out = []
  const seen = new Set()
  const push = (text, rect, lineNorm = '') => {
    const norm = normalizeText(text)
    if (!norm) return
    const key = norm + '|' + Math.round(rect.x) + '|' + Math.round(rect.y)
    if (seen.has(key)) return
    seen.add(key)
    out.push({ norm, text: String(text), rect, lineNorm })
  }
  for (const line of lines || []) {
    const words = Array.isArray(line.words) && line.words.length ? line.words : null
    const lineNorm = normalizeText(line.text || (words ? words.map((w) => w.text).join(' ') : ''))
    if (line.text) {
      const rect = line.w > 0 && line.h > 0
        ? { x: line.x, y: line.y, w: line.w, h: line.h }
        : unionBox(words || [])
      push(line.text, rect, lineNorm)
    }
    if (words) {
      for (let i = 0; i < words.length; i++) {
        for (let n = 1; n <= maxWindow && i + n <= words.length; n++) {
          const win = words.slice(i, i + n)
          const text = win.map((w) => w.text).join(' ')
          const rect = n === 1 ? { x: win[0].x, y: win[0].y, w: win[0].w, h: win[0].h } : unionBox(win)
          push(text, rect, lineNorm)
        }
      }
    }
  }
  return out
}

/**
* Find the best candidate for `anchor` ({ text, near }) among OCR lines.
* Returns { score, x, y, rect, text, nearScore } or null when nothing matches
* above `threshold`.
*/
export function findAnchor(anchor, lines, { threshold = 0.6, nearBonus = 0.07, expectedRect = null } = {}) {
  const anchorNorm = normalizeText(anchor && anchor.text)
  if (!anchorNorm) return null
  const cands = buildCandidates(lines)
  if (!cands.length) return null
  const nearNorm = normalizeText(anchor && anchor.near)

  let best = null
  for (const c of cands) {
    let score = scoreMatch(anchorNorm, c.norm)
    if (score <= 0) continue
    let nearScore = 0
    if (nearNorm) {
      for (const n of cands) {
        if (n === c) continue
        const s = scoreMatch(nearNorm, n.norm)
        if (s > nearScore) nearScore = s
        if (nearScore > 0.95) break
      }
      if (nearScore >= 0.7) score += nearBonus * nearScore
    }
    // A word window inside a longer OCR sentence is weak evidence: a chat title
    // containing "WorkBuddy" is not a clickable control. Require a near-whole-
    // line match; otherwise the vision fallback gets its own look.
    const lineNorm = c.lineNorm || c.norm
    const coverage = lineNorm ? Math.min(1, anchorNorm.length / lineNorm.length) : 1
    if (coverage < 0.85) score *= 0.2 + 0.8 * coverage
    // A very short number ("96") is not a distinctive label: OCR often sees it
    // inside a nearby status readout ("96%"). Only trust a numeric anchor when
    // it is the whole OCR line; otherwise let the vision fallback look for it
    // using the step's position description.
    if (/^\d{1,4}$/.test(anchorNorm) && coverage < 0.95) score *= 0.25
    // The live decision already supplied a target box. A repeated label far
    // outside that box (another "下一步", a title, a different browser tab)
    // is not the control it just chose. Require the candidate centre to sit
    // inside the box with room for OCR-box jitter; no box means no restriction.
    if (expectedRect && expectedRect.w > 0 && expectedRect.h > 0) {
      const pad = Math.max(24, Math.min(expectedRect.w, expectedRect.h) * 0.75)
      const ccx = c.rect.x + c.rect.w / 2
      const ccy = c.rect.y + c.rect.h / 2
      if (ccx < expectedRect.x - pad || ccx > expectedRect.x + expectedRect.w + pad || ccy < expectedRect.y - pad || ccy > expectedRect.y + expectedRect.h + pad) continue
    }
    if (!best || score > best.score) {
      best = {
        score: Math.min(1, score),
        x: Math.round(c.rect.x + c.rect.w / 2),
        y: Math.round(c.rect.y + c.rect.h / 2),
        rect: c.rect,
        text: c.text,
        nearScore,
      }
    }
  }
  if (!best || best.score < threshold) return null
  return best
}

/** Shift OCR lines by (dx, dy) — used when OCR ran on a cropped region. */
export function offsetLines(lines, dx, dy) {
  return (lines || []).map((l) => ({
    ...l,
    x: l.x + dx,
    y: l.y + dy,
    words: (l.words || []).map((w) => ({ ...w, x: w.x + dx, y: w.y + dy })),
  }))
}
