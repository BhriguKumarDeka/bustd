from __future__ import annotations

import asyncio
import os
from pathlib import Path
from typing import Optional

_MODELS_DIR = Path(__file__).resolve().parent / ".models"
_MODELS_DIR.mkdir(parents=True, exist_ok=True)
os.environ.setdefault("PADDLE_PDX_CACHE_HOME", str(_MODELS_DIR))
os.environ.setdefault("PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT", "False")
if any((_MODELS_DIR / "official_models").glob("*")) if (_MODELS_DIR / "official_models").exists() else False:
    os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")

import cv2
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

try:
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parents[1] / ".env")
except Exception:
    pass

from documents.indexer import extract_and_chunk_pdf, search_regulatory_chunks
from extraction.reconciler import reconcile_multi_panel
from vision.ocr_paddle import get_provider_version, is_paddle_loaded, run_paddle_ocr
from vision.preprocess import load_and_prepare_image
from vision.quality import assess_image_quality


app = FastAPI(title="BUSTD Python Vision Intelligence Service", version="1.0.0")

# Serialize OCR inference to protect 16 GB laptop RAM budget
_INFERENCE_SEMAPHORE = asyncio.Semaphore(1)


class OcrOptions(BaseModel):
    preprocess: bool = True
    auto_rotate: bool = True
    lang: str = "en"
    page_index: int = 0


class OcrRequest(BaseModel):
    schema_version: str = "1.0"
    inspection_id: str = ""
    asset_id: str
    panel: str = "back"
    file_path: str
    options: OcrOptions = Field(default_factory=OcrOptions)


class PrecheckRequest(BaseModel):
    asset_id: str
    file_path: str
    auto_rotate: bool = True
    page_index: int = 0


class DeclarationExtractRequest(BaseModel):
    schema_version: str = "1.0"
    ocr_results: list[dict] = Field(default_factory=list)
    use_llm_fallback: bool = True


class DocumentIngestRequest(BaseModel):
    schema_version: str = "1.0"
    doc_id: str
    title: str = ""
    file_path: str
    max_chunk_chars: int = 900


class DocumentSearchRequest(BaseModel):
    query: str
    chunks: list[dict] = Field(default_factory=list)
    top_k: int = 5


class RenderImageRequest(BaseModel):
    file_path: str
    max_edge: int = 1400
    page_index: int = 0


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": "bustd-intelligence",
        "provider": "paddleocr",
        "provider_version": get_provider_version(),
        "paddle_loaded": is_paddle_loaded(),
    }


@app.post("/v1/vision/precheck")
async def vision_precheck(req: PrecheckRequest):
    try:
        prepared = await asyncio.to_thread(
            load_and_prepare_image,
            req.file_path,
            auto_rotate=req.auto_rotate,
            page_index=req.page_index,
        )
        metrics = await asyncio.to_thread(assess_image_quality, prepared)
        return {
            "schema_version": "1.0",
            "asset_id": req.asset_id,
            "image_metrics": metrics,
        }
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Image precheck failed: {exc}") from exc


@app.post("/v1/vision/ocr")
async def vision_ocr(req: OcrRequest):
    async with _INFERENCE_SEMAPHORE:
        try:
            prepared = await asyncio.to_thread(
                load_and_prepare_image,
                req.file_path,
                auto_rotate=req.options.auto_rotate,
                page_index=req.options.page_index,
            )
            metrics = await asyncio.to_thread(assess_image_quality, prepared)
            ocr_result = await asyncio.to_thread(
                run_paddle_ocr,
                prepared,
                panel=req.panel,
                preprocess=req.options.preprocess,
                lang=req.options.lang,
            )
            return {
                "schema_version": "1.0",
                "asset_id": req.asset_id,
                "provider": ocr_result["provider"],
                "provider_version": ocr_result["provider_version"],
                "image_metrics": metrics,
                "blocks": ocr_result["blocks"],
                "duration_ms": ocr_result["duration_ms"],
            }
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"OCR processing failed: {exc}") from exc


@app.post("/v1/declarations/extract")
async def extract_declarations(req: DeclarationExtractRequest):
    try:
        result = await asyncio.to_thread(
            reconcile_multi_panel,
            req.ocr_results,
            use_llm_fallback=req.use_llm_fallback,
        )
        return result
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Declaration extraction failed: {exc}") from exc


@app.post("/v1/documents/ingest")
async def ingest_regulatory_document(req: DocumentIngestRequest):
    try:
        return await asyncio.to_thread(
            extract_and_chunk_pdf,
            req.file_path,
            doc_id=req.doc_id,
            title=req.title,
            max_chunk_chars=req.max_chunk_chars,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Document ingestion failed: {exc}") from exc


@app.post("/v1/documents/search")
async def search_regulatory_documents(req: DocumentSearchRequest):
    try:
        hits = await asyncio.to_thread(
            search_regulatory_chunks,
            req.query,
            req.chunks,
            top_k=req.top_k,
        )
        return {"schema_version": "1.0", "hits": hits}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Document search failed: {exc}") from exc


@app.post("/v1/vision/render")
async def render_asset_png(req: RenderImageRequest):
    try:
        prepared = await asyncio.to_thread(
            load_and_prepare_image,
            req.file_path,
            auto_rotate=True,
            max_edge=req.max_edge,
            page_index=req.page_index,
        )
        ok, encoded = cv2.imencode(".png", prepared.work_bgr)
        if not ok:
            raise ValueError("Failed to encode PNG")
        return Response(
            content=encoded.tobytes(),
            media_type="image/png",
            headers={
                "X-Image-Width": str(prepared.work_width),
                "X-Image-Height": str(prepared.work_height),
            },
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Asset render failed: {exc}") from exc
