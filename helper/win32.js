// Win32 bindings for the dsh-screen-guide native helper, built on koffi (FFI).
// Only the APIs the helper actually needs are declared here: GDI screen capture,
// layered windows for the highlight ring and the key-hint caption bar, global
// hotkey polling and foreground-window inspection.
//
// Everything is x64 (win32-x64). Handles are declared as uintptr_t so they come
// back to JS as plain numbers.

import koffi from 'koffi'

// ---------- structs ----------

export const POINT = koffi.struct('SSG_POINT', { x: 'int32_t', y: 'int32_t' })
export const SIZE = koffi.struct('SSG_SIZE', { cx: 'int32_t', cy: 'int32_t' })
export const RECT = koffi.struct('SSG_RECT', { left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' })
export const BLENDFUNCTION = koffi.struct('SSG_BLENDFUNCTION', {
  BlendOp: 'uint8_t',
  BlendFlags: 'uint8_t',
  SourceConstantAlpha: 'uint8_t',
  AlphaFormat: 'uint8_t',
})
export const BITMAPINFOHEADER = koffi.struct('SSG_BITMAPINFOHEADER', {
  biSize: 'uint32_t',
  biWidth: 'int32_t',
  biHeight: 'int32_t',
  biPlanes: 'uint16_t',
  biBitCount: 'uint16_t',
  biCompression: 'uint32_t',
  biSizeImage: 'uint32_t',
  biXPelsPerMeter: 'int32_t',
  biYPelsPerMeter: 'int32_t',
  biClrUsed: 'uint32_t',
  biClrImportant: 'uint32_t',
})
export const WNDCLASSEXW = koffi.struct('SSG_WNDCLASSEXW', {
  cbSize: 'uint32_t',
  style: 'uint32_t',
  lpfnWndProc: 'void *',
  cbClsExtra: 'int32_t',
  cbWndExtra: 'int32_t',
  hInstance: 'uintptr_t',
  hIcon: 'uintptr_t',
  hCursor: 'uintptr_t',
  hbrBackground: 'uintptr_t',
  lpszMenuName: 'str16',
  lpszClassName: 'str16',
  hIconSm: 'uintptr_t',
})

export const LASTINPUTINFO = koffi.struct('SSG_LASTINPUTINFO', {
  cbSize: 'uint32_t',
  dwTime: 'uint32_t',
})

export const WNDPROC = koffi.proto('intptr_t __stdcall SSG_WndProc(uintptr_t hwnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)')

// ---------- constants ----------

export const SM = {
  CXSCREEN: 0,
  CYSCREEN: 1,
  XVIRTUALSCREEN: 76,
  YVIRTUALSCREEN: 77,
  CXVIRTUALSCREEN: 78,
  CYVIRTUALSCREEN: 79,
}

export const WS = {
  POPUP: 0x80000000,
  EX_LAYERED: 0x00080000,
  EX_TRANSPARENT: 0x00000020,
  EX_TOPMOST: 0x00000008,
  EX_TOOLWINDOW: 0x00000080,
  EX_NOACTIVATE: 0x08000000,
}

export const SW = { SHOWNOACTIVATE: 4, HIDE: 0 }

export const ULW = { ALPHA: 2 }

export const ROP = {
  SRCCOPY: 0x00cc0020,
  CAPTUREBLT: 0x40000000,
  HALFTONE: 4,
}

export const DIB_RGB_COLORS = 0
export const BI_RGB = 0

export const WM = {
  DESTROY: 0x0002,
  MOUSEMOVE: 0x0200,
  LBUTTONDOWN: 0x0201,
  LBUTTONUP: 0x0202,
  MOUSELEAVE: 0x02a3,
  SETCURSOR: 0x0020,
  ERASEBKGND: 0x0014,
  PAINT: 0x000f,
  NCCREATE: 0x0081,
}

export const PM_REMOVE = 0x0001

// ---------- libraries ----------

const user32 = koffi.load('user32.dll')
const gdi32 = koffi.load('gdi32.dll')
const kernel32 = koffi.load('kernel32.dll')

// ---------- user32 ----------

export const GetDC = user32.func('uintptr_t __stdcall GetDC(uintptr_t hWnd)')
export const ReleaseDC = user32.func('int __stdcall ReleaseDC(uintptr_t hWnd, uintptr_t hDC)')
export const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int nIndex)')
export const GetDpiForSystem = user32.func('uint32_t __stdcall GetDpiForSystem()')
export const GetForegroundWindow = user32.func('uintptr_t __stdcall GetForegroundWindow()')
export const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(uintptr_t hWnd, _Out_ uint16_t *lpString, int nMaxCount)')
export const GetWindowTextLengthW = user32.func('int __stdcall GetWindowTextLengthW(uintptr_t hWnd)')
export const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t hWnd, _Out_ uint32_t *lpdwProcessId)')
export const GetWindowRect = user32.func('int __stdcall GetWindowRect(uintptr_t hWnd, _Out_ SSG_RECT *lpRect)')
export const GetCursorPos = user32.func('int __stdcall GetCursorPos(_Out_ SSG_POINT *lpPoint)')
export const SetCursorPos = user32.func('int __stdcall SetCursorPos(int X, int Y)')
export const mouse_event = user32.func('void __stdcall mouse_event(uint32_t dwFlags, uint32_t dx, uint32_t dy, uint32_t dwData, uintptr_t dwExtraInfo)')
export const GetAsyncKeyState = user32.func('int16_t __stdcall GetAsyncKeyState(int vKey)')
export const GetLastInputInfo = user32.func('int __stdcall GetLastInputInfo(_Inout_ SSG_LASTINPUTINFO *plii)')
export const GetTickCount = kernel32.func('uint32_t __stdcall GetTickCount()')
export const SetProcessDpiAwarenessContext = user32.func('int __stdcall SetProcessDpiAwarenessContext(intptr_t value)')
export const CreateWindowExW = user32.func(
  'uintptr_t __stdcall CreateWindowExW(uint32_t dwExStyle, str16 lpClassName, str16 lpWindowName, uint32_t dwStyle, int X, int Y, int nWidth, int nHeight, uintptr_t hWndParent, uintptr_t hMenu, uintptr_t hInstance, void *lpParam)',
)
export const DestroyWindow = user32.func('int __stdcall DestroyWindow(uintptr_t hWnd)')
export const ShowWindow = user32.func('int __stdcall ShowWindow(uintptr_t hWnd, int nCmdShow)')
export const UpdateLayeredWindow = user32.func(
  'int __stdcall UpdateLayeredWindow(uintptr_t hwnd, uintptr_t hdcDst, _In_ SSG_POINT *pptDst, _In_ SSG_SIZE *psize, uintptr_t hdcSrc, _In_ SSG_POINT *pptSrc, uint32_t crKey, _In_ SSG_BLENDFUNCTION *pblend, uint32_t dwFlags)',
)
export const SetWindowPos = user32.func(
  'int __stdcall SetWindowPos(uintptr_t hWnd, uintptr_t hWndInsertAfter, int X, int Y, int cx, int cy, uint32_t uFlags)',
)
// Keep our own ring and caption out of screen capture. Without this the 33ms
// cursor animation and every caption repaint look like a new interface to the
// change detector (and to the vision model).
export const SetWindowDisplayAffinity = user32.func('int __stdcall SetWindowDisplayAffinity(uintptr_t hWnd, uint32_t dwAffinity)')
export const RegisterClassExW = user32.func('uint16_t __stdcall RegisterClassExW(_In_ SSG_WNDCLASSEXW *lpwcx)')
export const UnregisterClassW = user32.func('int __stdcall UnregisterClassW(uintptr_t lpClassName, uintptr_t hInstance)')
export const DefWindowProcW = user32.func('intptr_t __stdcall DefWindowProcW(uintptr_t hWnd, uint32_t Msg, uintptr_t wParam, intptr_t lParam)')
export const PeekMessageW = user32.func('int __stdcall PeekMessageW(void *lpMsg, uintptr_t hWnd, uint32_t wMsgFilterMin, uint32_t wMsgFilterMax, uint32_t wRemoveMsg)')
export const DrawTextW = user32.func('int __stdcall DrawTextW(uintptr_t hdc, str16 lpchText, int cchText, _Inout_ SSG_RECT *lprc, uint32_t format)')
export const TranslateMessage = user32.func('int __stdcall TranslateMessage(void *lpMsg)')
export const DispatchMessageW = user32.func('intptr_t __stdcall DispatchMessageW(void *lpMsg)')
export const GetModuleHandleW = kernel32.func('uintptr_t __stdcall GetModuleHandleW(uintptr_t lpModuleName)')
export const SystemParametersInfoW = user32.func('int __stdcall SystemParametersInfoW(uint32_t uiAction, uint32_t uiParam, _Out_ SSG_RECT *pvParam, uint32_t fWinIni)')
export const SPI_GETWORKAREA = 0x0030

// ---------- gdi32 ----------

export const CreateCompatibleDC = gdi32.func('uintptr_t __stdcall CreateCompatibleDC(uintptr_t hdc)')
export const DeleteDC = gdi32.func('int __stdcall DeleteDC(uintptr_t hdc)')
export const CreateDIBSection = gdi32.func(
  'uintptr_t __stdcall CreateDIBSection(uintptr_t hdc, _In_ SSG_BITMAPINFOHEADER *pbmi, uint32_t usage, _Out_ uintptr_t *ppvBits, uintptr_t hSection, uint32_t offset)',
)
export const SelectObject = gdi32.func('uintptr_t __stdcall SelectObject(uintptr_t hdc, uintptr_t h)')
export const DeleteObject = gdi32.func('int __stdcall DeleteObject(uintptr_t ho)')
export const BitBlt = gdi32.func('int __stdcall BitBlt(uintptr_t hdc, int x, int y, int cx, int cy, uintptr_t hdcSrc, int x1, int y1, uint32_t rop)')
export const StretchBlt = gdi32.func(
  'int __stdcall StretchBlt(uintptr_t hdcDest, int xDest, int yDest, int wDest, int hDest, uintptr_t hdcSrc, int xSrc, int ySrc, int wSrc, int hSrc, uint32_t rop)',
)
export const SetStretchBltMode = gdi32.func('int __stdcall SetStretchBltMode(uintptr_t hdc, int mode)')
export const GdiFlush = gdi32.func('int __stdcall GdiFlush()')
export const CreateFontW = gdi32.func(
  'uintptr_t __stdcall CreateFontW(int cHeight, int cWidth, int cEscapement, int cOrientation, int cWeight, uint32_t bItalic, uint32_t bUnderline, uint32_t bStrikeOut, uint32_t iCharSet, uint32_t iOutPrecision, uint32_t iClipPrecision, uint32_t iQuality, uint32_t iPitchAndFamily, str16 pszFaceName)',
)
export const SetTextColor = gdi32.func('uint32_t __stdcall SetTextColor(uintptr_t hdc, uint32_t color)')
export const SetBkColor = gdi32.func('uint32_t __stdcall SetBkColor(uintptr_t hdc, uint32_t color)')
export const SetBkMode = gdi32.func('int __stdcall SetBkMode(uintptr_t hdc, int mode)')

// ---------- kernel32 ----------

export const OpenProcess = kernel32.func('uintptr_t __stdcall OpenProcess(uint32_t dwDesiredAccess, int bInheritHandle, uint32_t dwProcessId)')
export const QueryFullProcessImageNameW = kernel32.func('int __stdcall QueryFullProcessImageNameW(uintptr_t hProcess, uint32_t dwFlags, _Out_ uint16_t *lpExeName, _Inout_ uint32_t *lpdwSize)')
export const CloseHandle = kernel32.func('int __stdcall CloseHandle(uintptr_t hObject)')

// ---------- helpers ----------

/** Decode a NUL-terminated UTF-16 string living at `ptr` (max `maxChars` code units). */
export function readWideString(ptr, maxChars = 1024) {
  const units = koffi.decode(ptr, 'uint16_t', maxChars)
  let end = units.length
  for (let i = 0; i < units.length; i++) {
    if (units[i] === 0) { end = i; break }
  }
  return String.fromCharCode.apply(null, units.slice(0, end))
}

// Electron's Node runtime rejects napi_create_external_arraybuffer (koffi.view),
// so copy through kernel32.RtlMoveMemory instead: Buffer/Uint8Array arguments
// are accepted directly as native pointers by koffi.
const RtlMoveMemory = kernel32.func('void __stdcall RtlMoveMemory(void *Destination, void *Source, size_t Length)')

/** Copy `length` bytes out of native memory into a fresh Buffer. */
export function readBytes(ptr, length) {
  const out = Buffer.allocUnsafe(length)
  RtlMoveMemory(out, ptr, length)
  return out
}

/** Copy a Buffer/Uint8Array into native memory at `ptr`. */
export function writeBytes(ptr, bytes) {
  RtlMoveMemory(ptr, bytes, bytes.byteLength)
}

let _dpiReady = false
/** Per-monitor-v2 DPI awareness: call once before any metrics/capture/window call. */
export function initDpi() {
  if (_dpiReady) return
  _dpiReady = true
  try { SetProcessDpiAwarenessContext(-4) } catch { /* already set or unsupported */ }
}

/** Milliseconds since the last user input (mouse or keyboard), system-wide. */
export function idleMs() {
  const info = { cbSize: koffi.sizeof(LASTINPUTINFO), dwTime: 0 }
  if (!GetLastInputInfo(info)) return 0
  return (GetTickCount() - info.dwTime) >>> 0
}

/** Logical-pixel -> physical-pixel factor of the primary display (1 at 100%, 1.5 at 150%). */
export function uiScale() {
  initDpi()
  try {
    const d = GetDpiForSystem()
    if (d > 0) return d / 96
  } catch { /* older Windows */ }
  return 1
}

export { koffi }
