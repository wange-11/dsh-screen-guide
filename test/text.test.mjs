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

test('findAnchor rejects a word that only appears inside a sentence', () => {
  const sentence = line('我 在 workbuddy 上 开 发 了 一 个 插 件', 782, 238, 324, 23, [
    { text: '我', x: 782, y: 239, w: 21, h: 18 },
    { text: '在', x: 803, y: 238, w: 21, h: 20 },
    { text: 'workbuddy', x: 827, y: 240, w: 108, h: 21 },
    { text: '上', x: 937, y: 239, w: 21, h: 18 },
    { text: '开', x: 959, y: 240, w: 20, h: 18 },
    { text: '发', x: 980, y: 239, w: 20, h: 19 },
    { text: '了', x: 1001, y: 240, w: 19, h: 17 },
    { text: '一', x: 1021, y: 248, w: 21, h: 1 },
    { text: '个', x: 1043, y: 239, w: 20, h: 19 },
    { text: '插', x: 1064, y: 238, w: 20, h: 20 },
    { text: '件', x: 1085, y: 239, w: 21, h: 19 },
  ])
  assert.equal(findAnchor({ text: 'WorkBuddy' }, [sentence], { threshold: 0.6 }), null)
  const button = line('WorkBuddy', 400, 900, 108, 24, [{ text: 'WorkBuddy', x: 400, y: 900, w: 108, h: 24 }])
  const m = findAnchor({ text: 'WorkBuddy' }, [sentence, button], { threshold: 0.6 })
  assert.ok(m)
  assert.equal(m.score, 1)
  assert.equal(m.x, 454)
  assert.equal(m.y, 912)
})

test('findAnchor survives an OCR misread (lnstall -> Install)', () => {
  const m = findAnchor({ text: 'Install Now' }, setupScreen, { threshold: 0.6 })
  assert.ok(m, 'expected fuzzy match')
  assert.ok(m.score >= 0.6 && m.score < 1)
  assert.equal(m.x, 1580)
  assert.equal(m.y, 1120)
})

test('findAnchor ignores a numeric anchor that is only part of a status readout', () => {
  const battery = line('也 》 96 ％', 2345, 1552, 69, 20, [
    { text: '也', x: 2345, y: 1552, w: 27, h: 20 },
    { text: '》', x: 2372, y: 1559, w: 3, h: 10 },
    { text: '96', x: 2381, y: 1557, w: 18, h: 13 },
    { text: '％', x: 2400, y: 1557, w: 14, h: 13 },
  ])
  assert.equal(findAnchor({ text: '96' }, [battery], { threshold: 0.6 }), null)
  const balance = line('96', 500, 1400, 30, 18, [{ text: '96', x: 500, y: 1400, w: 30, h: 18 }])
  const m = findAnchor({ text: '96' }, [battery, balance], { threshold: 0.6 })
  assert.ok(m)
  assert.equal(m.score, 1)
  assert.equal(m.x, 515)
  assert.equal(m.y, 1409)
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

test('findAnchor confines a decision bbox to nearby duplicate labels', () => {
  const topLeft = line('Microsoft Edge', 100, 100, 160, 30, [{ text: 'Microsoft Edge', x: 100, y: 100, w: 160, h: 30 }])
  const taskbar = line('Microsoft Edge', 1100, 1540, 160, 30, [{ text: 'Microsoft Edge', x: 1100, y: 1540, w: 160, h: 30 }])
  const expectedRect = { x: 1100, y: 1540, w: 160, h: 30 }
  const m = findAnchor({ text: 'Microsoft Edge' }, [topLeft, taskbar], { threshold: 0.6, expectedRect })
  assert.ok(m)
  assert.equal(m.x, 1180) // the taskbar copy inside the predicted box
  assert.equal(findAnchor({ text: 'Microsoft Edge' }, [topLeft], { threshold: 0.6, expectedRect }), null)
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
