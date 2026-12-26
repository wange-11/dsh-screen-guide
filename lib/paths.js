// Data directory, log file and package paths. Everything resolves lazily so
// tests can point SSG_DATA_DIR / DSH_HOME at temporary directories.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const PACKAGE_ROOT = path.resolve(HERE, '..')
export const HELPER_PATH = path.join(PACKAGE_ROOT, 'helper', 'index.js')
export const PILL_PATH = path.join(PACKAGE_ROOT, 'client', 'pill.js')
export const SETUP_SCRIPT = path.join(PACKAGE_ROOT, 'scripts', 'setup-ocr.mjs')

export function dataDir() {
  return process.env.SSG_DATA_DIR || path.join(os.homedir(), '.dsh-screen-guide')
}

export function logFile() {
  return path.join(dataDir(), 'guide.log')
}

export function ensureDataDir() {
  const dir = dataDir()
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
