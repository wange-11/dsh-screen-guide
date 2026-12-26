// Creates the private Python venv used by the OCR worker and installs the
// Windows OCR bindings (winrt-*). Run once:
//   npm run setup:ocr
// The plugin works without OCR (vision-model fallback), but local anchor
// matching — the part that keeps page transitions under one second — needs it.

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { venvPython, defaultDataDir, WORKER_PATH, resolvePython } from '../helper/ocr-client.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = defaultDataDir()
const venvDir = path.join(dataDir, 'py')
const vpy = venvPython(dataDir)

const PKGS = [
  'winrt-Windows.Media.Ocr',
  'winrt-Windows.Graphics.Imaging',
  'winrt-Windows.Storage.Streams',
  'winrt-Windows.Globalization',
  'winrt-Windows.Foundation',
  'winrt-Windows.Foundation.Collections',
]

const MIRRORS = [
  null,
  'https://pypi.tuna.tsinghua.edu.cn/simple',
  'https://mirrors.aliyun.com/pypi/simple/',
]

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...opts })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('error', (e) => resolve({ code: -1, out, err: String(e?.message || e) }))
    child.on('exit', (code) => resolve({ code, out, err }))
  })
}

async function probe() {
  return new Promise((resolve) => {
    if (!fs.existsSync(vpy)) return resolve({ ok: false, error: 'venv python missing' })
    const child = spawn(vpy, [WORKER_PATH], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let buf = ''
    const timer = setTimeout(() => { try { child.kill() } catch {}; resolve({ ok: false, error: 'probe timeout' }) }, 20000)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (c) => {
      buf += c
      const nl = buf.indexOf('\n')
      if (nl < 0) return
      clearTimeout(timer)
      try {
        const msg = JSON.parse(buf.slice(0, nl))
        resolve(msg)
      } catch (e) {
        resolve({ ok: false, error: 'bad probe output' })
      }
      try { child.stdin.write('{"cmd":"quit"}\n') } catch {}
      setTimeout(() => { try { child.kill() } catch {} }, 200)
    })
    child.stdin.write(JSON.stringify({ id: 1, cmd: 'info' }) + '\n')
  })
}

async function main() {
  console.log('[setup-ocr] data dir:', dataDir)
  const base = resolvePython(process.env.SSG_PYTHON || '', dataDir)
  console.log('[setup-ocr] base python:', base)

  if (!fs.existsSync(vpy)) {
    console.log('[setup-ocr] creating venv at', venvDir)
    fs.mkdirSync(dataDir, { recursive: true })
    let r = await run(base, ['-m', 'venv', venvDir])
    if (r.code !== 0 || !fs.existsSync(vpy)) {
      console.warn('[setup-ocr] venv failed with base python, retrying with PATH python:', r.err.slice(0, 200))
      r = await run('python', ['-m', 'venv', venvDir])
    }
    if (!fs.existsSync(vpy)) {
      console.error('[setup-ocr] could not create venv:', r.err.slice(0, 500))
      process.exit(1)
    }
  }

  let installed = false
  let lastErr = ''
  for (const mirror of MIRRORS) {
    const args = ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', ...PKGS]
    if (mirror) args.push('-i', mirror)
    console.log('[setup-ocr] pip install', mirror ? 'via ' + mirror : '(default index)')
    const r = await run(vpy, args)
    if (r.code === 0) { installed = true; break }
    lastErr = r.err || r.out
    console.warn('[setup-ocr] install failed, trying next mirror')
  }
  if (!installed) {
    console.error('[setup-ocr] pip install failed:', lastErr.slice(0, 600))
    process.exit(1)
  }

  const info = await probe()
  console.log('[setup-ocr] worker info:', JSON.stringify(info))
  if (!info.ok) {
    console.error('[setup-ocr] OCR engine not available:', info.error || 'unknown')
    process.exit(1)
  }
  console.log('[setup-ocr] done. OCR language:', info.engineLanguage)
}

main().catch((err) => { console.error(err); process.exit(1) })
