from __future__ import annotations

from typing import Any, Dict, List

from .llm_assist import disambiguate_ambiguous_blocks
from .normalizer import extract_panel_declarations


_PANEL_PRIORITY = {"back": 3, "side": 2, "additional": 1, "front": 0}


def _candidate_sort_key(cand: Dict[str, Any]) -> tuple:
    # Prefer high confidence (>=0.80), statutory panels (back/side), deterministic over LLM, and non-degraded
    high_conf = 1 if cand.get("confidence", 0.0) >= 0.80 else 0
    panel_rank = _PANEL_PRIORITY.get(cand.get("evidencePanel", "front"), 0)
    source_rank = 1 if cand.get("extractionSource") == "deterministic_regex" else 0
    return (high_conf, panel_rank, source_rank, cand.get("confidence", 0.0))


def _detect_field_conflict(field_key: str, cands: List[Dict[str, Any]]) -> Dict[str, Any]:
    if len(cands) <= 1:
        return {"hasConflict": False, "conflictSummary": ""}

    if field_key == "mrp":
        distinct = {}
        for c in cands:
            val = c.get("numericValue")
            if val is not None:
                distinct.setdefault(round(float(val), 2), []).append(c)
        if len(distinct) > 1:
            parts = [
                f"{group[0].get('evidencePanel', 'panel')} ₹{val:.2f}"
                for val, group in distinct.items()
            ]
            return {
                "hasConflict": True,
                "conflictSummary": f"Cross-panel MRP discrepancy detected: {' vs '.join(parts)}",
            }

    elif field_key == "net_quantity":
        distinct = {}
        for c in cands:
            norm = c.get("normalized") or {}
            bval = norm.get("baseValue")
            bunit = norm.get("baseUnit")
            if bval is not None and bunit:
                distinct.setdefault((round(float(bval), 3), bunit), []).append(c)
        if len(distinct) > 1:
            parts = [
                f"{group[0].get('evidencePanel', 'panel')} {(group[0].get('normalized') or {}).get('normalizedValue') or group[0].get('rawText')}"
                for group in distinct.values()
            ]
            return {
                "hasConflict": True,
                "conflictSummary": f"Cross-panel Net Quantity discrepancy detected: {' vs '.join(parts)}",
            }

    elif field_key == "country_of_origin":
        distinct = {}
        for c in cands:
            country = ((c.get("normalized") or {}).get("country") or "").strip().lower()
            if country:
                distinct.setdefault(country, []).append(c)
        if len(distinct) > 1:
            parts = [
                f"{group[0].get('evidencePanel', 'panel')} {(group[0].get('normalized') or {}).get('country')}"
                for group in distinct.values()
            ]
            return {
                "hasConflict": True,
                "conflictSummary": f"Cross-panel Country of Origin conflict: {' vs '.join(parts)}",
            }

    return {"hasConflict": False, "conflictSummary": ""}


def reconcile_multi_panel(
    ocr_results: List[Dict[str, Any]],
    *,
    use_llm_fallback: bool = True,
) -> Dict[str, Any]:
    """
    Combine declaration candidates across all uploaded panels (front, back, side, additional),
    detect cross-panel contradictions, and optionally disambiguate missing/ambiguous blocks via Groq.
    """
    all_candidates: Dict[str, List[Dict[str, Any]]] = {}

    for panel_res in ocr_results:
        panel_cands = extract_panel_declarations(panel_res)
        for field_key, items in panel_cands.items():
            all_candidates.setdefault(field_key, []).extend(items)

    # Build preliminary map to decide whether Groq assistance is needed
    preliminary_fields: Dict[str, Any] = {}
    for field_key, cands in all_candidates.items():
        if cands:
            preliminary_fields[field_key] = max(cands, key=_candidate_sort_key)

    llm_status: Dict[str, Any] = {"used": False, "provider": "groq", "model": "", "reason": "Not needed"}
    if use_llm_fallback:
        assist = disambiguate_ambiguous_blocks(ocr_results, preliminary_fields)
        llm_status = {
            "used": bool(assist.get("used")),
            "provider": assist.get("provider", "groq"),
            "model": assist.get("model", ""),
            "keySlot": assist.get("keySlot", ""),
            "reason": assist.get("reason", ""),
        }
        for sug in assist.get("suggestions") or []:
            fk = sug["fieldKey"]
            existing = all_candidates.get(fk) or []
            if not existing or all(e.get("confidence", 0) < 0.80 for e in existing):
                all_candidates.setdefault(fk, []).append(sug)
    else:
        llm_status["reason"] = "Disabled by caller"

    extracted_fields: Dict[str, Any] = {}
    conflicts: List[Dict[str, Any]] = []

    for field_key, cands in all_candidates.items():
        if not cands:
            continue
        best = max(cands, key=_candidate_sort_key)
        conflict_info = _detect_field_conflict(field_key, cands)

        status = "detected"
        if conflict_info["hasConflict"]:
            status = "conflicting"
            conflicts.append(
                {
                    "fieldKey": field_key,
                    "summary": conflict_info["conflictSummary"],
                    "panels": [c.get("evidencePanel") for c in cands],
                }
            )
        elif best.get("isDegraded") or best.get("confidence", 0.0) < 0.80:
            status = "uncertain"

        extracted_fields[field_key] = {
            "rawText": best["rawText"],
            "normalized": best["normalized"],
            "numericValue": best.get("numericValue"),
            "unit": best.get("unit"),
            "confidence": best["confidence"],
            "isDegraded": bool(best.get("isDegraded")),
            "evidenceAssetId": best["evidenceAssetId"],
            "evidencePanel": best["evidencePanel"],
            "evidenceBox": best["evidenceBox"],
            "evidencePolygon": best.get("evidencePolygon"),
            "extractionSource": best["extractionSource"],
            "hasConflict": conflict_info["hasConflict"],
            "conflictSummary": conflict_info["conflictSummary"],
            "candidates": [
                {
                    "panel": c.get("evidencePanel"),
                    "assetId": c.get("evidenceAssetId"),
                    "rawText": c.get("rawText"),
                    "numericValue": c.get("numericValue"),
                    "unit": c.get("unit"),
                    "confidence": c.get("confidence"),
                    "box": c.get("evidenceBox"),
                    "extractionSource": c.get("extractionSource"),
                }
                for c in cands
            ],
            "status": status,
        }

    return {
        "schema_version": "1.0",
        "extractedFields": extracted_fields,
        "reconciliationSummary": {
            "panelsAnalyzed": len(ocr_results),
            "fieldsExtracted": list(extracted_fields.keys()),
            "conflictsDetected": len(conflicts),
            "conflicts": conflicts,
        },
        "llmStatus": llm_status,
    }
