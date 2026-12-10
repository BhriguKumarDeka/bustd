from __future__ import annotations

from pathlib import Path
import sys

from fastapi.testclient import TestClient
import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import app
from documents.indexer import extract_and_chunk_pdf, search_regulatory_chunks


def _create_sample_statutory_pdf(path: Path) -> Path:
    doc = pymupdf.open()
    p1 = doc.new_page()
    p1.insert_text(
        (72, 72),
        "Rule 6(1)(e) Maximum Retail Price\n"
        "Every package shall bear the retail sale price inclusive of all taxes in Indian Rupees.\n"
        "Rule 7 Table-I Minimum Height of Numerals\n"
        "For Principal Display Panel area exceeding 100 sq.cm up to 500 sq.cm, minimum numeral height is 2.5 mm.\n",
    )
    p2 = doc.new_page()
    p2.insert_text(
        (72, 72),
        "Rule 12 Net Quantity Declaration\n"
        "Net quantity shall be expressed in standard SI units such as grams, kilograms, millilitres, or litres.\n",
    )
    doc.save(str(path))
    doc.close()
    return path


def test_pdf_ingestion_and_bm25_retrieval(tmp_path: Path):
    pdf_path = _create_sample_statutory_pdf(tmp_path / "lm_rules_2011_extract.pdf")
    ingested = extract_and_chunk_pdf(str(pdf_path), doc_id="doc_test_1", title="LM Rules 2011 Extract")

    assert ingested["pageCount"] == 2
    assert ingested["chunkCount"] >= 3
    assert any(c["page"] == 1 and "Rule 7" in c["heading"] for c in ingested["chunks"])
    assert any(c["page"] == 2 and "Rule 12" in c["heading"] for c in ingested["chunks"])

    hits = search_regulatory_chunks("minimum numeral height 2.5 mm principal display panel", ingested["chunks"], top_k=2)
    assert len(hits) >= 1
    assert hits[0]["page"] == 1
    assert "Rule 7" in hits[0]["heading"]


def test_knowledge_fastapi_endpoints(tmp_path: Path):
    pdf_path = _create_sample_statutory_pdf(tmp_path / "lm_api_test.pdf")
    client = TestClient(app)

    ingest_resp = client.post(
        "/v1/documents/ingest",
        json={"schema_version": "1.0", "doc_id": "doc_api_1", "title": "LM API Test", "file_path": str(pdf_path)},
    )
    assert ingest_resp.status_code == 200
    doc_payload = ingest_resp.json()
    assert doc_payload["pageCount"] == 2
    assert len(doc_payload["chunks"]) >= 3

    search_resp = client.post(
        "/v1/documents/search",
        json={"query": "standard SI units grams millilitres", "chunks": doc_payload["chunks"], "top_k": 2},
    )
    assert search_resp.status_code == 200
    hits = search_resp.json()["hits"]
    assert len(hits) >= 1
    assert hits[0]["page"] == 2
