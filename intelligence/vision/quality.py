from __future__ import annotations

import cv2
import numpy as np

from .preprocess import PreparedImage


def _relative_luminance(gray_val: float) -> float:
    c = gray_val / 255.0
    return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4


def assess_image_quality(prepared: PreparedImage) -> dict:
    """
    Compute real measurable sharpness, specular glare, resolution, and Otsu luminance contrast.
    """
    bgr = prepared.work_bgr
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)

    # 1. Sharpness via Laplacian variance
    lap_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    sharpness_score = round(min(100.0, (lap_var / 250.0) * 100.0), 1)

    # 2. Glare detection: bright & desaturated specular regions
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    s_ch = hsv[:, :, 1]
    v_ch = hsv[:, :, 2]
    glare_mask = (v_ch >= 248) & (s_ch <= 25)
    glare_ratio = float(np.mean(glare_mask))
    glare_score = round(glare_ratio * 100.0, 1)

    # 3. Otsu foreground/background luminance contrast ratio
    otsu_thresh, _ = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    fg = gray[gray <= otsu_thresh]
    bg = gray[gray > otsu_thresh]
    if fg.size > 0 and bg.size > 0:
        l_fg = _relative_luminance(float(np.mean(fg)))
        l_bg = _relative_luminance(float(np.mean(bg)))
        lighter = max(l_fg, l_bg)
        darker = min(l_fg, l_bg)
        contrast_ratio = round((lighter + 0.05) / (darker + 0.05), 2)
    else:
        contrast_ratio = 1.0

    # 4. Resolution check against original image dimensions
    orig_w = prepared.orig_width
    orig_h = prepared.orig_height
    resolution_ok = bool(min(orig_w, orig_h) >= 480 and (orig_w * orig_h) >= 300_000)

    status = "passed"
    if not resolution_ok:
        status = "low_resolution_warning"
    elif lap_var < 35.0:
        status = "blur_warning"
    elif glare_ratio > 0.22:
        status = "glare_warning"

    return {
        "width_px": orig_w,
        "height_px": orig_h,
        "sharpness_laplacian": round(lap_var, 2),
        "sharpness_score": sharpness_score,
        "glare_ratio": round(glare_ratio, 4),
        "glare_score": glare_score,
        "contrast_ratio_estimate": contrast_ratio,
        "orientation_corrected_deg": prepared.orientation_corrected_deg,
        "resolution_ok": resolution_ok,
        "status": status,
    }
