from __future__ import annotations

import os
from pathlib import Path
import re
import threading
import time
from typing import Any, List, Optional

import numpy as np

from .preprocess import PreparedImage, enhance_for_ocr

_MODELS_DIR = Path(__file__).resolve().parents[1] / ".models"
_MODELS_DIR.mkdir(parents=True, exist_ok=True)
os.environ.setdefault("PADDLE_PDX_CACHE_HOME", str(_MODELS_DIR))
os.environ.setdefault("PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT", "False")
if (_MODELS_DIR / "official_models").exists() and any((_MODELS_DIR / "official_models").iterdir()):
    os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")


_OCR_LOCK = threading.Lock()
_OCR_INSTANCE = None
_OCR_VERSION = "3.x-cpu"


def _guess_field_candidate(text: str) -> Optional[str]:
    lower = text.lower()
    if re.search(r"\bm\.?\s*r\.?\s*p\.?\b|maximum\s+retail\s+price|incl\.?\s*of\s*all\s*tax", lower):
        return "mrp"
    if re.search(r"\bnet\s*(?:qty|quantity|wt|weight|vol|volume)\b", lower):
        return "net_quantity"
    if re.search(r"\b(?:mfd|manufactured|packed|marketed|imported)\s*by\b|\bpin\b|\b\d{6}\b", lower):
        return "manufacturer"
    if re.search(r"country\s+of\s+origin|made\s+in\s+|product\s+of\s+", lower):
        return "country_of_origin"
    if re.search(r"consumer\s*care|customer\s*care|complaint|helpline|toll\s*free|grievance", lower):
        return "consumer_care"
    return None


def get_paddle_ocr(lang: str = "en"):
    global _OCR_INSTANCE, _OCR_VERSION
    if _OCR_INSTANCE is not None:
        return _OCR_INSTANCE

    with _OCR_LOCK:
        if _OCR_INSTANCE is not None:
            return _OCR_INSTANCE

        import paddleocr
        from paddleocr import PaddleOCR

        _OCR_VERSION = getattr(paddleocr, "__version__", "3.x") + "-cpu"
        # Initialize CPU-only English PaddleOCR cleanly across 2.x and 3.x APIs
        try:
            _OCR_INSTANCE = PaddleOCR(
                lang=lang,
                use_doc_orientation_classify=False,
                use_doc_unwarping=False,
                use_textline_orientation=True,
                device="cpu",
                enable_mkldnn=False,
            )
        except TypeError:
            _OCR_INSTANCE = PaddleOCR(use_angle_cls=True, lang=lang, use_gpu=False, enable_mkldnn=False, show_log=False)

    return _OCR_INSTANCE


def is_paddle_loaded() -> bool:
    return _OCR_INSTANCE is not None


def get_provider_version() -> str:
    return _OCR_VERSION


def _extract_raw_detections(ocr_engine: Any, img_bgr: np.ndarray) -> List[tuple]:
    """
    Normalize outputs from PaddleOCR 3.x (.predict) and 2.x (.ocr) into
    [(polygon_4pts, text, confidence), ...].
    """
    if hasattr(ocr_engine, "predict"):
        results = ocr_engine.predict(img_bgr)
        detections: List[tuple] = []
        for res in results or []:
            payload = res.json if hasattr(res, "json") else res
            if isinstance(payload, dict) and "res" in payload:
                payload = payload["res"]
            if isinstance(payload, dict):
                texts = payload.get("rec_texts") or []
                scores = payload.get("rec_scores") or []
                polys = payload.get("dt_polys") or payload.get("rec_polys") or []
                for idx, txt in enumerate(texts):
                    conf = float(scores[idx]) if idx < len(scores) else 0.0
                    poly = polys[idx] if idx < len(polys) else [[0, 0], [0, 0], [0, 0], [0, 0]]
                    detections.append((poly, str(txt), conf))
        return detections

    raw = ocr_engine.ocr(img_bgr, cls=True)
    detections = []
    for page in raw or []:
        if not page:
            continue
        for item in page:
            if not item or len(item) < 2:
                continue
            poly = item[0]
            txt, conf = item[1]
            detections.append((poly, str(txt), float(conf)))
    return detections


def run_paddle_ocr(
    prepared: PreparedImage,
    *,
    panel: str = "back",
    preprocess: bool = True,
    lang: str = "en",
) -> dict:
    start = time.perf_counter()
    engine = get_paddle_ocr(lang=lang)
    work_img = enhance_for_ocr(prepared.work_bgr) if preprocess else prepared.work_bgr

    with _OCR_LOCK:
        raw_detections = _extract_raw_detections(engine, work_img)

    blocks = []
    orig_w = float(prepared.orig_width)
    orig_h = float(prepared.orig_height)

    for idx, (poly, text, confidence) in enumerate(raw_detections, start=1):
        clean_text = text.strip()
        if not clean_text:
            continue

        pts = []
        for pt in list(poly)[:4]:
            px = round(float(pt[0]) * prepared.scale_x, 2)
            py = round(float(pt[1]) * prepared.scale_y, 2)
            pts.append([max(0.0, min(orig_w, px)), max(0.0, min(orig_h, py))])

        while len(pts) < 4:
            pts.append(pts[-1] if pts else [0.0, 0.0])

        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        min_x, max_x = min(xs), max(xs)
        min_y, max_y = min(ys), max(ys)

        box = {
            "x": round((min_x / orig_w) * 100.0, 2) if orig_w > 0 else 0.0,
            "y": round((min_y / orig_h) * 100.0, 2) if orig_h > 0 else 0.0,
            "w": round(((max_x - min_x) / orig_w) * 100.0, 2) if orig_w > 0 else 0.0,
            "h": round(((max_y - min_y) / orig_h) * 100.0, 2) if orig_h > 0 else 0.0,
        }

        blocks.append(
            {
                "block_id": f"blk_{idx:03d}",
                "text": clean_text,
                "confidence": round(max(0.0, min(1.0, float(confidence))), 4),
                "polygon": pts,
                "box": box,
                "field_candidate": _guess_field_candidate(clean_text),
                "source_panel": panel,
            }
        )

    duration_ms = round((time.perf_counter() - start) * 1000.0, 1)
    return {
        "provider": "paddleocr",
        "provider_version": get_provider_version(),
        "blocks": blocks,
        "duration_ms": duration_ms,
    }
