// Layered (per-pixel alpha) topmost windows driven from JS timers.
// No blocking message loop: callers pump with `pumpMessages()` on an interval.

import {
  koffi, WS, SW, ULW, WM, PM_REMOVE, WNDPROC, WNDCLASSEXW,
  GetModuleHandleW, RegisterClassExW, UnregisterClassW,
  CreateWindowExW, DestroyWindow, ShowWindow, UpdateLayeredWindow, DefWindowProcW,
  PeekMessageW, TranslateMessage, DispatchMessageW, CreateCompatibleDC, DeleteDC,
  SelectObject, DeleteObject, GdiFlush, initDpi,
  SetWindowDisplayAffinity,
  writeBytes,
} from './win32.js'
import { createDib } from './capture.js'

export { initDpi }

let classSeq = 0
const msgBuf = koffi.alloc('uint8_t', 128)

/** Dispatch queued window messages for this thread (non-blocking). */
export function pumpMessages() {
  let n = 0
  while (n++ < 128 && PeekMessageW(msgBuf, 0, 0, 0, PM_REMOVE)) {
    TranslateMessage(msgBuf)
    DispatchMessageW(msgBuf)
  }
  return n
}

export class LayeredWindow {
  /**
   * @param {object} opts
   * @param {number} opts.width
   * @param {number} opts.height
   * @param {boolean} [opts.clickThrough=true] WS_EX_TRANSPARENT: mouse passes through
   * @param {(msg:number,wParam:number,lParam:number)=>number|undefined} [opts.onMessage]
   */
  constructor({ width, height, clickThrough = true, onMessage = null }) {
    initDpi()
    this.width = width
    this.height = height
    this.onMessage = onMessage
    this.visible = false
    this.x = 0
    this.y = 0

    this.className = `SSG_Layered_${process.pid}_${++classSeq}`
    this._registry = new Map()
    const wndProc = (hwnd, msg, wParam, lParam) => {
      const self = this._registry.get(hwnd)
      if (self && self.onMessage) {
        const handled = self.onMessage(msg, wParam, lParam)
        if (handled !== undefined) return handled
      }
      return DefWindowProcW(hwnd, msg, wParam, lParam)
    }
    this._wndProcPtr = koffi.register(wndProc, koffi.pointer(WNDPROC))
    this._hInstance = GetModuleHandleW(0)
    const wc = {
      cbSize: koffi.sizeof(WNDCLASSEXW),
      style: 0,
      lpfnWndProc: this._wndProcPtr,
      cbClsExtra: 0,
      cbWndExtra: 0,
      hInstance: this._hInstance,
      hIcon: 0,
      hCursor: 0,
      hbrBackground: 0,
      lpszMenuName: null,
      lpszClassName: this.className,
      hIconSm: 0,
    }
    if (!RegisterClassExW(wc)) throw new Error('RegisterClassExW failed')

    const exStyle = WS.EX_LAYERED | WS.EX_TOPMOST | WS.EX_TOOLWINDOW | WS.EX_NOACTIVATE | (clickThrough ? WS.EX_TRANSPARENT : 0)
    this.hwnd = CreateWindowExW(exStyle, this.className, '', WS.POPUP, 0, 0, width, height, 0, 0, this._hInstance, null)
    if (!this.hwnd) throw new Error('CreateWindowExW failed')
    this._registry.set(this.hwnd, this)
    // WDA_EXCLUDEFROMCAPTURE (Win10 2004+): the overlay stays visible to the
    // user but is absent from GDI captures, so it cannot trigger change
    // detection or confuse the next vision decision. Best effort on old builds.
    try { this.captureExcluded = !!SetWindowDisplayAffinity(this.hwnd, 0x11) }
    catch { this.captureExcluded = false }

    this.memDc = CreateCompatibleDC(0)
    this.dib = createDib(this.memDc, width, height)
    this.prevBmp = SelectObject(this.memDc, this.dib.hbmp)
  }

  /** Push a canvas (premultiplied BGRA) to the screen at (x, y) in virtual-screen coords. */
  present(x, y, canvas) {
    if (canvas) {
      if (canvas.data.byteLength !== this.width * this.height * 4) throw new Error('layered window canvas size mismatch')
      writeBytes(this.dib.bits, canvas.data)
      GdiFlush()
    }
    const ok = UpdateLayeredWindow(
      this.hwnd, 0, { x, y }, { cx: this.width, cy: this.height }, this.memDc, { x: 0, y: 0 },
      0, { BlendOp: 0, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: 1 }, ULW.ALPHA,
    )
    if (!ok) throw new Error('UpdateLayeredWindow failed')
    this.x = x
    this.y = y
    if (!this.visible) {
      ShowWindow(this.hwnd, SW.SHOWNOACTIVATE)
      this.visible = true
    }
  }

  hide() {
    if (!this.visible) return
    ShowWindow(this.hwnd, SW.HIDE)
    this.visible = false
  }

  destroy() {
    try { ShowWindow(this.hwnd, SW.HIDE) } catch {}
    try { this._registry.delete(this.hwnd); DestroyWindow(this.hwnd) } catch {}
    try { SelectObject(this.memDc, this.prevBmp); DeleteObject(this.dib.hbmp); DeleteDC(this.memDc) } catch {}
    try { koffi.unregister(this._wndProcPtr) } catch {}
    try { UnregisterClassW(this.className, this._hInstance) } catch {}
  }
}

/** Decode the signed 16-bit client coordinates packed in a mouse lParam. */
export function mouseXY(lParam) {
  const x = lParam & 0xffff
  const y = (lParam >> 16) & 0xffff
  return { x: x >= 0x8000 ? x - 0x10000 : x, y: y >= 0x8000 ? y - 0x10000 : y }
}

export { WM }
