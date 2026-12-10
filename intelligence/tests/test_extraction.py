from __future__ import annotations

from pathlib import Path
import sys

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import app
from extraction.normalizer import (
    build_grouped_blocks,
    parse_consumer_care,
    parse_country_of_origin,
    parse_manufacturer,
    parse_mfg_date,
    parse_mrp,
    parse_net_quantity,
)
from extraction.reconciler import reconcile_multi_panel


def test_deterministic_field_parsers():
    mrp = parse_mrp("Maximum Retail Price Rs. 149.50 (Incl. of all taxes)")
    assert mrp is not None
    assert mrp["numericValue"] == 149.5
    assert mrp["hasTaxClause"] is True
    assert mrp["formattedValue"] == "₹149.50"

    qty_g = parse_net_quantity("Net Wt: 250 gms")
    assert qty_g["numericValue"] == 250.0
    assert qty_g["unit"] == "g"
    assert qty_g["baseValue"] == 250.0
    assert qty_g["isValidSiOrCount"] is True

    qty_pcs = parse_net_quantity("NET QTY: 12 Nos")
    assert qty_pcs["numericValue"] == 12.0
    assert qty_pcs["unit"] == "N"

    mfr = parse_manufacturer("MFD. BY: ACME FOODS PVT. LTD., NOIDA - 201 301")
    assert mfr["pinCode"] == "201301"
    assert mfr["hasPinCode"] is True

    mfr_homoglyph = parse_manufacturer("MFD BY: TATA CONSUMER PRODUCTS LTD, KOLKATA – 7O0001")
    assert mfr_homoglyph["pinCode"] == "700001"
    assert mfr_homoglyph["hasPinCode"] is True

    coo = parse_country_of_origin("Country of Origin: INDIA")
    assert coo["country"] == "India"

    care = parse_consumer_care("Consumer Care: 1800-111-2222, email care@acme.in")
    assert care["hasPhone"] is True
    assert care["hasEmail"] is True

    care_std = parse_consumer_care("CONSUMER CARE: 022-4069-0900 care@nivea.in")
    assert care_std["hasPhone"] is True
    assert care_std["hasEmail"] is True

    assert parse_mfg_date("MFD BY: ACME FOODS PVT LTD, CHENNAI - 600001") is None
    mfg = parse_mfg_date("PKD: 11/2026 BEST BEFORE 12 MONTHS")
    assert mfg is not None
    assert "11/2026" in mfg["dateText"]


def test_multiline_grouping_merges_split_mrp():
    blocks = [
        {"id": "b1", "text": "MRP Rs. 75.00", "confidence": 0.95, "box": {"x": 10, "y": 20, "w": 40, "h": 5}},
        {"id": "b2", "text": "(Incl. of all taxes)", "confidence": 0.91, "box": {"x": 10, "y": 26, "w": 45, "h": 5}},
        {"id": "b3", "text": "NET QTY: 200 g", "confidence": 0.94, "box": {"x": 10, "y": 38, "w": 35, "h": 5}},
    ]
    grouped = build_grouped_blocks(blocks)
    assert len(grouped) == 2
    mrp = parse_mrp(grouped[0]["text"])
    assert mrp["numericValue"] == 75.0
    assert mrp["hasTaxClause"] is True
    assert grouped[0]["confidence"] == 0.91


def test_multi_panel_reconciliation_merges_and_flags_conflicts():
    ocr_results = [
        {
            "assetId": "a_front",
            "panel": "front",
            "blocks": [
                {"id": "f1", "text": "NET QUANTITY: 150 g", "confidence": 0.93, "box": {"x": 20, "y": 75, "w": 40, "h": 8}},
            ],
        },
        {
            "assetId": "a_back",
            "panel": "back",
            "blocks": [
                {"id": "b1", "text": "MRP Rs. 50.00 (Incl. of all taxes)", "confidence": 0.96, "box": {"x": 10, "y": 20, "w": 70, "h": 8}},
                {"id": "b2", "text": "MFD BY: DELTA FOODS LTD, CHENNAI - 600001", "confidence": 0.92, "box": {"x": 10, "y": 40, "w": 75, "h": 10}},
            ],
        },
        {
            "assetId": "a_side",
            "panel": "side",
            "blocks": [
                {"id": "s1", "text": "NET WT: 120 g", "confidence": 0.91, "box": {"x": 10, "y": 30, "w": 45, "h": 8}},
                {"id": "s2", "text": "Country of Origin: India", "confidence": 0.95, "box": {"x": 10, "y": 50, "w": 55, "h": 8}},
                {"id": "s3", "text": "Consumer Care: 1800-200-3000 care@delta.in", "confidence": 0.89, "box": {"x": 10, "y": 70, "w": 75, "h": 8}},
            ],
        },
    ]

    result = reconcile_multi_panel(ocr_results, use_llm_fallback=False)
    fields = result["extractedFields"]
    assert fields["mrp"]["numericValue"] == 50.0
    assert fields["manufacturer"]["normalized"]["pinCode"] == "600001"
    assert fields["country_of_origin"]["normalized"]["country"] == "India"
    assert fields["consumer_care"]["normalized"]["hasEmail"] is True
    assert fields["net_quantity"]["hasConflict"] is True
    assert result["reconciliationSummary"]["conflictsDetected"] == 1


def test_declarations_extract_fastapi_endpoint():
    client = TestClient(app)
    resp = client.post(
        "/v1/declarations/extract",
        json={
            "schema_version": "1.0",
            "use_llm_fallback": False,
            "ocr_results": [
                {
                    "assetId": "a1",
                    "panel": "back",
                    "blocks": [
                        {"id": "1", "text": "MRP Rs. 99.00 (Incl. of all taxes)", "confidence": 0.97, "box": {"x": 10, "y": 15, "w": 70, "h": 8}},
                        {"id": "2", "text": "NET QTY: 1 kg", "confidence": 0.95, "box": {"x": 10, "y": 30, "w": 45, "h": 8}},
                    ],
                }
            ],
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["extractedFields"]["mrp"]["numericValue"] == 99.0
    assert data["extractedFields"]["net_quantity"]["normalized"]["baseValue"] == 1000.0
    assert data["extractedFields"]["net_quantity"]["normalized"]["baseUnit"] == "g"
