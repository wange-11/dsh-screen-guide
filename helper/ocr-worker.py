"""Windows OCR worker for dsh-screen-guide.

Reads JSON-lines requests on stdin and answers on stdout. Each `ocr` request
points at a raw top-down BGRA file (written by the Node helper) so no image
encoding/decoding is needed: the bytes go straight into a SoftwareBitmap.

Requires (installed into the plugin venv by scripts/setup-ocr.mjs):
  winrt-Windows.Media.Ocr winrt-Windows.Graphics.Imaging
  winrt-Windows.Storage.Streams winrt-Windows.Globalization
"""

import asyncio
import json
import sys
import time

try:
    from winrt.windows.media.ocr import OcrEngine
    from winrt.windows.graphics.imaging import SoftwareBitmap, BitmapPixelFormat, BitmapAlphaMode
    from winrt.windows.storage.streams import DataWriter
    from winrt.windows.globalization import Language
    IMPORT_ERROR = None
except Exception as exc:  # pragma: no cover - reported to the host
    IMPORT_ERROR = repr(exc)


class Worker:
    def __init__(self):
        self.loop = asyncio.new_event_loop()
        self.engine = None
        self.engine_lang = None
        self.max_dim = 10000
        if IMPORT_ERROR is None:
            self.max_dim = int(getattr(OcrEngine, "max_image_dimension", 10000) or 10000)
            self.engine, self.engine_lang = self._make_engine()

    def _make_engine(self):
        try:
            eng = OcrEngine.try_create_from_user_profile_languages()
            if eng is not None:
                lang = getattr(eng, "recognizer_language", None)
                tag = str(lang.language_tag) if lang is not None else "user-profile"
                return eng, tag
        except Exception:
            pass
        try:
            for lang in OcrEngine.available_recognizer_languages:
                eng = OcrEngine.try_create_from_language(lang)
                if eng is not None:
                    return eng, str(lang.language_tag)
        except Exception:
            pass
        return None, None

    def info(self):
        langs = []
        if IMPORT_ERROR is None:
            try:
                langs = [str(l.language_tag) for l in OcrEngine.available_recognizer_languages]
            except Exception:
                langs = []
        return {
            "ok": IMPORT_ERROR is None and self.engine is not None,
            "error": IMPORT_ERROR,
            "engineLanguage": self.engine_lang,
            "languages": langs,
            "maxDim": self.max_dim,
        }

    async def _recognize(self, bitmap):
        return await self.engine.recognize_async(bitmap)

    def ocr(self, path, width, height, crop=None):
        t0 = time.perf_counter()
        need = width * height * 4
        if crop:
            # Read only the cropped region straight from the frame file: no
            # full-frame read, no Node-side copy, no temp file.
            cx, cy, cw, ch = int(crop[0]), int(crop[1]), int(crop[2]), int(crop[3])
            if cw <= 0 or ch <= 0:
                return {"ok": False, "error": f"bad crop: {crop}"}
            out = bytearray(cw * ch * 4)
            row_bytes = cw * 4
            with open(path, "rb") as fh:
                for row in range(ch):
                    fh.seek(((cy + row) * width + cx) * 4)
                    chunk = fh.read(row_bytes)
                    if len(chunk) != row_bytes:
                        return {"ok": False, "error": "frame too small for crop"}
                    out[row * row_bytes:(row + 1) * row_bytes] = chunk
            data = bytes(out)
            width, height = cw, ch
            need = cw * ch * 4
        else:
            with open(path, "rb") as fh:
                data = fh.read()
        if len(data) < need:
            return {"ok": False, "error": f"frame too small: {len(data)} < {need}"}
        if width > self.max_dim or height > self.max_dim:
            return {"ok": False, "error": f"frame too large for OCR engine: {width}x{height}"}
        bitmap = SoftwareBitmap(BitmapPixelFormat.BGRA8, width, height, BitmapAlphaMode.PREMULTIPLIED)
        writer = DataWriter()
        writer.write_bytes(data[:need])
        bitmap.copy_from_buffer(writer.detach_buffer())
        result = self.loop.run_until_complete(self._recognize(bitmap))
        lines = []
        for line in result.lines:
            words = []
            for w in line.words:
                r = w.bounding_rect
                words.append({
                    "text": w.text,
                    "x": round(r.x), "y": round(r.y), "w": round(r.width), "h": round(r.height),
                })
            if words:
                x0 = min(w["x"] for w in words)
                y0 = min(w["y"] for w in words)
                x1 = max(w["x"] + w["w"] for w in words)
                y1 = max(w["y"] + w["h"] for w in words)
            else:
                x0 = y0 = x1 = y1 = 0
            lines.append({"text": line.text, "x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0, "words": words})
        return {
            "ok": True,
            "ms": round((time.perf_counter() - t0) * 1000, 1),
            "width": width,
            "height": height,
            "lines": lines,
        }


def main():
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    out = sys.stdout
    worker = Worker()
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        try:
            req = json.loads(raw)
        except Exception as exc:
            out.write(json.dumps({"ok": False, "error": f"bad request: {exc}"}) + "\n")
            out.flush()
            continue
        rid = req.get("id")
        cmd = req.get("cmd")
        try:
            if cmd == "ping":
                resp = {"ok": True, "pong": True}
            elif cmd == "info":
                resp = worker.info()
            elif cmd == "ocr":
                if IMPORT_ERROR is not None:
                    resp = {"ok": False, "error": f"winrt import failed: {IMPORT_ERROR}"}
                elif worker.engine is None:
                    resp = {"ok": False, "error": "no OCR language available"}
                else:
                    resp = worker.ocr(req["path"], int(req["width"]), int(req["height"]), req.get("crop"))
            elif cmd == "quit":
                resp = {"ok": True, "bye": True}
            else:
                resp = {"ok": False, "error": f"unknown cmd: {cmd}"}
        except Exception as exc:
            resp = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
        resp["id"] = rid
        out.write(json.dumps(resp, ensure_ascii=False) + "\n")
        out.flush()
        if cmd == "quit":
            break


if __name__ == "__main__":
    main()
