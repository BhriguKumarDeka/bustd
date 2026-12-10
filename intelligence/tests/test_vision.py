from __future__ import annotations

from pathlib import Path
import sys

import cv2
import numpy as np
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import app
from vision.preprocess import load_and_prepare_image
from vision.quality import assess_image_quality


def _make_sample_label_image(path: Path, width: int = 1200, height: int = 900) -> Path:
    img = np.full((height, width, 3), 245, dtype=np.uint8)
    lines = [
        ("REYNOLDS SAMPLE PACK", (80, 140), 1.4, 3),
        ("MRP Rs. 50.00 (INCL. OF ALL TAXES)", (80, 280), 1.1, 2),
        ("NET QUANTITY: 150 g", (80, 390), 1.1, 2),
        ("MFD BY: SAMPLE FOODS PVT LTD, CHENNAI - 600001", (80, 500), 0.85, 2),
        ("COUNTRY OF ORIGIN: INDIA", (80, 610), 1.0, 2),
        ("CONSUMER CARE: 1800-123-4567 care@sample.in", (80, 720), 0.9, 2),
    ]
    for text, origin, scale, thickness in lines:
        cv2.putText(img, text, origin, cv2.FONT_HERSHEY_SIMPLEX, scale, (20, 20, 20), thickness, cv2.LINE_AA)
    cv2.imwrite(str(path), img)
    return path


def test_preprocess_downscale_and_quality_metrics(tmp_path: Path):
    large_img = _make_sample_label_image(tmp_path / "large_pack.png", width=2600, height=1800)
    prepared = load_and_prepare_image(large_img)
    assert prepared.orig_width == 2600
    assert prepared.orig_height == 1800
    assert max(prepared.work_width, prepared.work_height) == 2000
    assert prepared.scale_x > 1.0

    metrics = assess_image_quality(prepared)
    assert metrics["width_px"] == 2600
    assert metrics["height_px"] == 1800
    assert metrics["resolution_ok"] is True
    assert metrics["sharpness_laplacian"] > 0
    assert metrics["contrast_ratio_estimate"] > 4.0


def test_precheck_and_health_endpoints(tmp_path: Path):
    img_path = _make_sample_label_image(tmp_path / "precheck.png")
    client = TestClient(app)

    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    precheck = client.post(
        "/v1/vision/precheck",
        json={"asset_id": "asset_test_1", "file_path": str(img_path)},
    )
    assert precheck.status_code == 200
    data = precheck.json()
    assert data["asset_id"] == "asset_test_1"
    assert data["image_metrics"]["width_px"] == 1200
    assert data["image_metrics"]["height_px"] == 900
    assert data["image_metrics"]["resolution_ok"] is True


def test_real_paddleocr_endpoint_extracts_declarations(tmp_path: Path):
    img_path = _make_sample_label_image(tmp_path / "real_ocr_pack.png")
    client = TestClient(app)

    resp = client.post(
        "/v1/vision/ocr",
        json={
            "schema_version": "1.0",
            "inspection_id": "ins_test",
            "asset_id": "asset_ocr_1",
            "panel": "back",
            "file_path": str(img_path),
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["provider"] == "paddleocr"
    assert len(body["blocks"]) >= 3

    joined = " | ".join(b["text"] for b in body["blocks"]).upper()
    assert "MRP" in joined
    assert "NET QUANTITY" in joined
    assert "INDIA" in joined

    for blk in body["blocks"]:
        assert 0.0 <= blk["confidence"] <= 1.0
        assert len(blk["polygon"]) == 4
        box = blk["box"]
        assert 0.0 <= box["x"] <= 100.0
        assert 0.0 <= box["y"] <= 100.0
        assert 0.0 <= box["w"] <= 100.0
        assert 0.0 <= box["h"] <= 100.0


def test_render_asset_png_endpoint(tmp_path: Path):
    img_path = _make_sample_label_image(tmp_path / "render_src.png", width=1600, height=1200)
    client = TestClient(app)
    resp = client.post("/v1/vision/render", json={"file_path": str(img_path), "max_edge": 1000})
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "image/png"
    assert resp.content[:8] == b"\x89PNG\r\n\x1a\n"

