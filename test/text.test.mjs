import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeText, dice, scoreMatch, findAnchor, buildCandidates, offsetLines } from '../lib/text.js'

const line = (text, x, y, w, h, words) => ({ text, x, y, w, h, words })

const setupScreen = [
  line('安装 Python 3.12', 900, 300, 300, 28, [
    { text: '安装', x: 900, y: 300, w: 56, h: 26 },
    { text: 'Python', x: 960, y: 300, w: 80, h: 26 },
    { text: '3.12', x: 1046, y: 300, w: 54, h: 26 },
  ]),
  line('Add python.exe to PATH', 700, 720, 320, 24, [
    { text: 'Add', x: 700, y: 720, w: 34, h: 20 },
    { text: 'python.exe', x: 740, y: 720, w: 96, h: 20 },
    { text: 'to', x: 842, y: 720, w: 18, h: 20 },
    { text: 'PATH', x: 866, y: 720, w: 46, h: 20 },
  ]),
  line('lnstall Now', 1500, 1100, 160, 40, [
    { text: 'lnstall', x: 1500, y: 1100, w: 90, h: 36 },
    { text: 'Now', x: 1596, y: 1100, w: 60, h: 36 },
  ]),
  line("点 击 ' ' 安 装 \" 开 始", 900, 1260, 300, 28, [
    { text: '点', x: 900, y: 1260, w: 26, h: 26 },
    { text: '击', x: 930, y: 1260, w: 26, h: 26 },
    { text: '安', x: 1020, y: 1260, w: 26, h: 26 },
    { text: '装', x: 1050, y: 1260, w: 26, h: 26 },
    { text: '开', x: 1090, y: 1260, w: 26, h: 26 },
    { text: '始', x: 1120, y: 1260, w: 26, h: 26 },
  ]),
]

test('normalizeText strips spaces, punctuation and case', () => {
  assert.equal(normalizeText('  Add  Python to PATH! '), 'addpythontopath')
  assert.equal(normalizeText('点 击 “安 装”'), '点击安装')
  assert.equal(normalizeText('Install（安装）'), 'install安装')
  assert.equal(normalizeText(''), '')
  assert.equal(normalizeText(null), '')
})

test('dice tolerates OCR single-character misreads', () => {
  const d = dice('lnstallnow', 'installnow')
  assert.ok(d > 0.85, `expected high dice, got ${d}`)
  assert.equal(dice('abc', 'abc'), 1)
  assert.equal(dice('abc', 'xyz'), 0)
})

test('scoreMatch ranks exact > containment > fuzzy > unrelated', () => {
  const exact = scoreMatch('installnow', 'installnow')
  const inside = scoreMatch('installnow', 'installnownext')
  const fuzzy = scoreMatch('lnstallnow', 'installnow')
  const unrelated = scoreMatch('installnow', 'cancelbutton')
  assert.equal(exact, 1)
  assert.ok(inside > 0.85 && inside < 1)
  assert.ok(fuzzy > 0.55 && fuzzy < 0.8, `fuzzy=${fuzzy}`)
  assert.equal(unrelated, 0)
})

test('buildCandidates expands word windows', () => {
  const cands = buildCandidates(setupScreen)
  const norms = cands.map((c) => c.norm)
  assert.ok(norms.includes('addpythonexetopath'))
  assert.ok(norms.includes('pythonexetopath'))
  assert.ok(norms.includes('add'))
  assert.ok(norms.includes('点击安装开始'))
})

test('findAnchor finds a button by its exact text', () => {
  const m = findAnchor({ text: 'Add python.exe to PATH' }, setupScreen, { threshold: 0.6 })
  assert.ok(m)
  assert.equal(m.score, 1)
  assert.equal(m.x, 860) // centre of the line box (700..1020)
  assert.equal(m.y, 732)
})

test('findAnchor survives an OCR misread (lnstall -> Install)', () => {
  const m = findAnchor({ text: 'Install Now' }, setupScreen, { threshold: 0.6 })
  assert.ok(m, 'expected fuzzy match')
  assert.ok(m.score >= 0.6 && m.score < 1)
  assert.equal(m.x, 1580)
  assert.equal(m.y, 1120)
})

test('findAnchor matches spaced CJK OCR output against a natural anchor', () => {
  const m = findAnchor({ text: '点击“安装”开始' }, setupScreen, { threshold: 0.6 })
  assert.ok(m, 'expected CJK match')
  assert.ok(m.score >= 0.9)
  assert.ok(Math.abs(m.x - 1030) < 60)
})

test('findAnchor uses the near hint as a tie-breaker', () => {
  const screen = [
    line('下一步', 400, 900, 80, 30, [{ text: '下一步', x: 400, y: 900, w: 80, h: 30 }]),
    line('下一步', 1800, 300, 80, 30, [{ text: '下一步', x: 1800, y: 300, w: 80, h: 30 }]),
    line('完成安装', 1760, 360, 140, 24, [{ text: '完成安装', x: 1760, y: 360, w: 140, h: 24 }]),
  ]
  const m = findAnchor({ text: '下一步', near: '完成安装' }, screen, { threshold: 0.6 })
  assert.ok(m)
  assert.ok(m.x > 1700, `expected the one near 完成安装, got x=${m.x}`)
  assert.ok(m.nearScore >= 0.9)
})

test('findAnchor returns null when nothing matches', () => {
  const m = findAnchor({ text: 'Advanced Options' }, setupScreen, { threshold: 0.6 })
  assert.equal(m, null)
  assert.equal(findAnchor({ text: '' }, setupScreen), null)
  assert.equal(findAnchor({ text: 'Install' }, []), null)
})

test('offsetLines shifts boxes by a crop origin', () => {
  const shifted = offsetLines([line('x', 10, 20, 30, 40, [{ text: 'x', x: 10, y: 20, w: 30, h: 40 }])], 100, 200)
  assert.equal(shifted[0].x, 110)
  assert.equal(shifted[0].y, 220)
  assert.equal(shifted[0].words[0].x, 110)
})
