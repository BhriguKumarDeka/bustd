from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
from typing import Tuple

import cv2
import numpy as np
from PIL import Image, ImageOps
import pymupdf


MAX_WORKING_EDGE = 2000


@dataclass
class PreparedImage:
    work_bgr: np.ndarray
    orig_width: int
    orig_height: int
    work_width: int
    work_height: int
    scale_x: float
    scale_y: float
    orientation_corrected_deg: int
    source_kind: str


def _pil_to_bgr(pil_img: Image.Image) -> np.ndarray:
    rgb = pil_img.convert("RGB")
    arr = np.array(rgb, dtype=np.uint8)
    return cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)


def load_and_prepare_image(
    file_path: str | Path,
    *,
    auto_rotate: bool = True,
    max_edge: int = MAX_WORKING_EDGE,
    page_index: int = 0,
) -> PreparedImage:
    """
    Decode an uploaded image, PDF, or SVG into an upright BGR image array.
    Preserves original dimensions and coordinate scale factors for downscaled OCR inference.
    """
    path = Path(file_path)
    if not path.exists():
        shared_dir = os.environ.get("SHARED_UPLOADS_DIR")
        if shared_dir:
            candidate = Path(shared_dir) / path.name
            if candidate.exists():
                path = candidate
    if not path.exists():
        raise FileNotFoundError(f"Asset file not found: {path}")

    ext = path.suffix.lower()
    orientation_corrected = 0
    source_kind = "raster"

    if ext in {".pdf", ".svg"}:
        source_kind = "pdf" if ext == ".pdf" else "svg"
        doc = pymupdf.open(str(path))
        try:
            if len(doc) == 0:
                raise ValueError(f"Empty document: {path.name}")
            safe_page = min(max(page_index, 0), len(doc) - 1)
            page = doc[safe_page]
            # 200 DPI gives crisp packaging small print without excessive memory usage
            zoom = 200.0 / 72.0 if ext == ".pdf" else 2.0
            pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
            arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
            bgr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
        finally:
            doc.close()
    else:
        with Image.open(path) as img:
            exif_orientation = img.getexif().get(274, 1) if hasattr(img, "getexif") else 1
            if auto_rotate:
                transposed = ImageOps.exif_transpose(img)
                if exif_orientation == 3:
                    orientation_corrected = 180
                elif exif_orientation == 6:
                    orientation_corrected = 90
                elif exif_orientation == 8:
                    orientation_corrected = 270
            else:
                transposed = img
            bgr = _pil_to_bgr(transposed)

    orig_height, orig_width = bgr.shape[:2]
    max_dim = max(orig_width, orig_height)

    if max_dim > max_edge:
        ratio = max_edge / float(max_dim)
        work_width = max(1, int(round(orig_width * ratio)))
        work_height = max(1, int(round(orig_height * ratio)))
        work_bgr = cv2.resize(bgr, (work_width, work_height), interpolation=cv2.INTER_AREA)
    else:
        work_width = orig_width
        work_height = orig_height
        work_bgr = bgr

    scale_x = orig_width / float(work_width)
    scale_y = orig_height / float(work_height)

    return PreparedImage(
        work_bgr=work_bgr,
        orig_width=orig_width,
        orig_height=orig_height,
        work_width=work_width,
        work_height=work_height,
        scale_x=scale_x,
        scale_y=scale_y,
        orientation_corrected_deg=orientation_corrected,
        source_kind=source_kind,
    )


def enhance_for_ocr(bgr: np.ndarray) -> np.ndarray:
    """
    Lightweight contrast normalization (CLAHE on L-channel) to help low-contrast packaging print.
    Returns a 3-channel BGR image safe for PaddleOCR.
    """
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=1.8, tileGridSize=(8, 8))
    l_enhanced = clahe.apply(l_ch)
    merged = cv2.merge((l_enhanced, a_ch, b_ch))
    return cv2.cvtColor(merged, cv2.COLOR_LAB2BGR)
