from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple


_UNIT_MAP = {
    "g": ("g", 1.0, True),
    "gm": ("g", 1.0, True),
    "gms": ("g", 1.0, True),
    "gram": ("g", 1.0, True),
    "grams": ("g", 1.0, True),
    "kg": ("kg", 1000.0, True),
    "kgs": ("kg", 1000.0, True),
    "kilogram": ("kg", 1000.0, True),
    "kilograms": ("kg", 1000.0, True),
    "mg": ("mg", 0.001, True),
    "ml": ("ml", 1.0, True),
    "millilitre": ("ml", 1.0, True),
    "milliliter": ("ml", 1.0, True),
    "l": ("l", 1000.0, True),
    "ltr": ("l", 1000.0, True),
    "ltrs": ("l", 1000.0, True),
    "litre": ("l", 1000.0, True),
    "liter": ("l", 1000.0, True),
    "litres": ("l", 1000.0, True),
    "liters": ("l", 1000.0, True),
    "n": ("N", 1.0, True),
    "no": ("N", 1.0, True),
    "nos": ("N", 1.0, True),
    "u": ("N", 1.0, True),
    "unit": ("N", 1.0, True),
    "units": ("N", 1.0, True),
    "pc": ("N", 1.0, True),
    "pcs": ("N", 1.0, True),
    "piece": ("N", 1.0, True),
    "pieces": ("N", 1.0, True),
    "pen": ("N", 1.0, True),
    "pens": ("N", 1.0, True),
    "pencil": ("N", 1.0, True),
    "pencils": ("N", 1.0, True),
    "tab": ("N", 1.0, True),
    "tabs": ("N", 1.0, True),
    "tablet": ("N", 1.0, True),
    "tablets": ("N", 1.0, True),
    "cap": ("N", 1.0, True),
    "caps": ("N", 1.0, True),
    "capsule": ("N", 1.0, True),
    "capsules": ("N", 1.0, True),
    "sachet": ("N", 1.0, True),
    "sachets": ("N", 1.0, True),
    "pack": ("N", 1.0, True),
    "packs": ("N", 1.0, True),
}


def _union_box(boxes: List[Dict[str, float]]) -> Dict[str, float]:
    valid = [b for b in boxes if b and b.get("w", 0) > 0 and b.get("h", 0) > 0]
    if not valid:
        return {"x": 0.0, "y": 0.0, "w": 0.0, "h": 0.0}
    min_x = min(b["x"] for b in valid)
    min_y = min(b["y"] for b in valid)
    max_x = max(b["x"] + b["w"] for b in valid)
    max_y = max(b["y"] + b["h"] for b in valid)
    return {
        "x": round(min_x, 2),
        "y": round(min_y, 2),
        "w": round(max(0.0, max_x - min_x), 2),
        "h": round(max(0.0, max_y - min_y), 2),
    }


def _union_polygon(polygons: List[List[List[float]]]) -> Optional[List[List[float]]]:
    pts = [pt for poly in polygons if poly for pt in poly]
    if not pts:
        return None
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    return [[min_x, min_y], [max_x, min_y], [max_x, max_y], [min_x, max_y]]


def _quick_cue(text: str) -> Optional[str]:
    low = text.lower()
    if re.search(r"\bm\.?\s*r\.?\s*p\.?\b|maximum\s+retail\s+price", low):
        return "mrp"
    if re.search(r"\bnet\s*(?:qty|quantity|wt|weight|vol|volume|content)s?\b", low):
        return "net_quantity"
    if re.search(r"\b(?:mfd|manufactured|packed|mktd|marketed|imported)\s*\.?\s*by\b", low):
        return "manufacturer"
    if re.search(r"country\s+of\s+origin|\bmade\s+in\b|\bproduct\s+of\b", low):
        return "country_of_origin"
    if re.search(r"consumer\s*care|customer\s*care|complaint|helpline|toll\s*free|grievance", low):
        return "consumer_care"
    if re.search(r"\b(?:pkd|mfd|mfg\.?\s*date|best\s*before|use\s*by|exp\.?\s*date)\b", low):
        return "mfg_date"
    return None


def _is_continuation(anchor_cue: str, next_text: str) -> bool:
    other_cue = _quick_cue(next_text)
    if other_cue and other_cue != anchor_cue:
        return False
    low = next_text.lower()
    if anchor_cue == "mrp":
        return bool(re.search(r"incl|inclusive|all\s*tax|₹|rs\.?|inr|\d+(?:\.\d{1,2})?", low))
    if anchor_cue == "manufacturer":
        return bool(re.search(r"\b\d{3}\s?\d{3}\b|pin|india|road|plot|sector|industrial|street|nagar|ltd|llp|pvt|@", low)) or len(next_text.strip()) > 6
    if anchor_cue == "consumer_care":
        return bool(re.search(r"@|\d{4,}|phone|ph|tel|email|mail|toll|care|illegible|\?", low))
    if anchor_cue == "net_quantity":
        return bool(re.search(r"\d+\s*(?:g|kg|ml|l|n|nos|pcs|units?|pens?|pencils?)\b", low))
    return False


def build_grouped_blocks(blocks: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Combine spatially adjacent continuation OCR blocks that belong to the same statutory declaration
    (e.g., 'MRP Rs. 50.00' + '(Incl. of all taxes)' or multi-line manufacturer addresses).
    """
    if not blocks:
        return []

    sorted_blocks = sorted(
        blocks,
        key=lambda b: ((b.get("box") or {}).get("y", 0.0), (b.get("box") or {}).get("x", 0.0)),
    )

    grouped: List[Dict[str, Any]] = []
    consumed = set()

    for idx, blk in enumerate(sorted_blocks):
        if idx in consumed:
            continue
        text = (blk.get("text") or "").strip()
        if not text:
            continue

        cue = _quick_cue(text) or blk.get("fieldKey") or blk.get("field_candidate")
        cluster = [blk]
        consumed.add(idx)

        if cue in {"mrp", "manufacturer", "consumer_care", "net_quantity"}:
            curr_box = blk.get("box") or {}
            curr_bottom = curr_box.get("y", 0.0) + curr_box.get("h", 0.0)
            curr_x = curr_box.get("x", 0.0)
            curr_right = curr_x + curr_box.get("w", 0.0)

            for j in range(idx + 1, min(idx + 5, len(sorted_blocks))):
                if j in consumed:
                    continue
                cand = sorted_blocks[j]
                cand_text = (cand.get("text") or "").strip()
                if not cand_text:
                    continue
                cand_box = cand.get("box") or {}
                v_gap = cand_box.get("y", 0.0) - curr_bottom
                cand_h = max(cand_box.get("h", 3.0), curr_box.get("h", 3.0), 3.0)
                horiz_overlap = not (cand_box.get("x", 0.0) > curr_right + 12.0 or (cand_box.get("x", 0.0) + cand_box.get("w", 0.0)) < curr_x - 12.0)

                if -2.0 <= v_gap <= max(cand_h * 1.8, 7.0) and horiz_overlap and _is_continuation(cue, cand_text):
                    cluster.append(cand)
                    consumed.add(j)
                    curr_bottom = max(curr_bottom, cand_box.get("y", 0.0) + cand_box.get("h", 0.0))
                elif v_gap > max(cand_h * 2.5, 10.0):
                    break

        if len(cluster) == 1:
            grouped.append(blk)
        else:
            merged_text = " ".join((c.get("text") or "").strip() for c in cluster)
            confs = [float(c.get("confidence", 0.0)) for c in cluster]
            merged_conf = round(min(confs), 4) if confs else 0.0
            merged_box = _union_box([c.get("box") or {} for c in cluster])
            merged_poly = _union_polygon([c.get("polygon") for c in cluster if c.get("polygon")])
            grouped.append(
                {
                    "id": "+".join(str(c.get("id") or c.get("block_id") or "") for c in cluster),
                    "text": merged_text,
                    "confidence": merged_conf,
                    "box": merged_box,
                    "polygon": merged_poly,
                    "sourcePanel": blk.get("sourcePanel") or blk.get("source_panel") or "back",
                    "mergedBlockIds": [c.get("id") or c.get("block_id") for c in cluster],
                }
            )

    return grouped


def parse_mrp(text: str) -> Optional[Dict[str, Any]]:
    has_mrp_cue = bool(re.search(r"\bm\.?\s*r\.?\s*p\.?\b|maximum\s+retail\s+price", text, re.I))
    has_currency = bool(re.search(r"(?:₹|rs\.?|inr|re\.?)\s*\d", text, re.I) or re.search(r"\d\s*/-", text))
    has_tax_clause = bool(re.search(r"incl(?:usive)?\.?\s*(?:of\s*)?all\s*tax(?:es)?", text, re.I))

    if not has_mrp_cue and not (has_currency and has_tax_clause):
        return None

    # Prefer numbers preceded by currency or MRP label
    num_match = re.search(
        r"(?:₹|rs\.?|inr|re\.?|m\.?\s*r\.?\s*p\.?\s*[:\-]?\s*(?:₹|rs\.?|inr|re\.?)?)\s*(\d+(?:[.,]\d{1,2})?)",
        text,
        re.I,
    )
    if not num_match:
        num_match = re.search(r"\b(\d+(?:\.\d{1,2})?)\s*/-", text)

    numeric_value = None
    if num_match:
        try:
            numeric_value = round(float(num_match.group(1).replace(",", ".")), 2)
        except ValueError:
            numeric_value = None

    return {
        "numericValue": numeric_value,
        "currency": "INR",
        "hasTaxClause": has_tax_clause,
        "hasCurrency": has_currency or has_mrp_cue,
        "formattedValue": f"₹{numeric_value:.2f}" if numeric_value is not None else text.strip(),
    }


def parse_net_quantity(text: str) -> Optional[Dict[str, Any]]:
    has_qty_cue = bool(
        re.search(r"\bnet\s*(?:qty|quantity|wt|weight|vol|volume|content)s?\b|\bqty\.?\s*:", text, re.I)
    )
    unit_pattern = r"(\d+(?:\.\d+)?)\s*(kg|kgs|kilograms?|g|gm|gms|grams?|mg|ml|millilit(?:re|er)s?|ltrs?|lit(?:re|er)s?|l|nos?|n|units?|u|pcs?|pieces?|pens?|pencils?|tabs?|tablets?|caps?|capsules?|sachets?|packs?)\b"
    matches = re.findall(unit_pattern, text, re.I)

    if not has_qty_cue and not matches:
        return None
    if not matches and has_qty_cue:
        # Cue detected without recognizable unit
        num_only = re.search(r"(\d+(?:\.\d+)?)", text)
        return {
            "numericValue": float(num_only.group(1)) if num_only else None,
            "rawUnit": None,
            "unit": None,
            "baseValue": None,
            "baseUnit": None,
            "isValidSiOrCount": False,
            "isMultipack": "+" in text,
            "normalizedValue": text.strip(),
        }

    num_str, raw_unit = matches[0]
    numeric_val = float(num_str)
    canon_unit, multiplier, is_valid = _UNIT_MAP.get(raw_unit.lower(), (raw_unit, 1.0, False))

    base_unit = None
    base_val = None
    if canon_unit in {"g", "kg", "mg"}:
        base_unit = "g"
        base_val = round(numeric_val * multiplier, 4)
    elif canon_unit in {"ml", "l"}:
        base_unit = "ml"
        base_val = round(numeric_val * multiplier, 4)
    elif canon_unit == "N":
        base_unit = "N"
        base_val = round(numeric_val, 4)

    display_num = int(numeric_val) if numeric_val.is_integer() else numeric_val
    return {
        "numericValue": numeric_val,
        "rawUnit": raw_unit,
        "unit": canon_unit,
        "baseValue": base_val,
        "baseUnit": base_unit,
        "isValidSiOrCount": is_valid,
        "isMultipack": len(matches) > 1 or "+" in text,
        "normalizedValue": f"{display_num} {canon_unit}",
    }


def parse_manufacturer(text: str) -> Optional[Dict[str, Any]]:
    role_match = re.search(r"\b(mfd|manufactured|packed|mktd|marketed|imported)\s*\.?\s*by\b", text, re.I)
    # Handle OCR O->0 homoglyphs inside trailing 6-char Indian PIN codes (e.g., 7O0001 -> 700001)
    pin_match = re.search(r"(?:^|[\s,\-–:/])([1-9][0-9Oo]{2})\s?([0-9Oo]{3})(?=$|[\s,.)])", text)
    has_corp = bool(re.search(r"\b(?:pvt\.?|private|ltd\.?|limited|llp|inc\.?|industries|foods|enterprises|corp)\b", text, re.I))

    if not role_match and not (pin_match and has_corp):
        return None

    pin_code = (
        f"{pin_match.group(1)}{pin_match.group(2)}".replace("O", "0").replace("o", "0")
        if pin_match
        else None
    )
    entity_role = role_match.group(1).lower() if role_match else "unspecified"
    cleaned = re.sub(r"^(?:mfd|manufactured|packed|mktd|marketed|imported)\s*\.?\s*by\s*[:\-]?\s*", "", text.strip(), flags=re.I)

    return {
        "entityRole": entity_role,
        "pinCode": pin_code,
        "hasPinCode": pin_code is not None,
        "hasCorporateName": has_corp or bool(role_match),
        "normalizedValue": cleaned or text.strip(),
    }


def parse_country_of_origin(text: str) -> Optional[Dict[str, Any]]:
    match = re.search(
        r"(?:country\s+of\s+origin|made\s+in|product\s+of|origin)\s*[:\-]?\s*([A-Za-z][A-Za-z\s]{1,40})",
        text,
        re.I,
    )
    if not match:
        return None

    country = re.split(r"[.;,\n|]", match.group(1).strip())[0].strip()
    if not country:
        return None

    # Normalize standard single/multi word country casing
    normalized = " ".join(w.capitalize() for w in country.split())
    return {
        "country": normalized,
        "normalizedValue": normalized,
    }


def parse_consumer_care(text: str) -> Optional[Dict[str, Any]]:
    has_cue = bool(
        re.search(r"consumer\s*care|customer\s*care|complaint|feedback|helpline|toll\s*free|grievance", text, re.I)
    )
    emails = re.findall(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", text)
    phones = re.findall(
        r"(?:(?:\+91|0)[\s\-–]?)?(?:\d{2,5}[\s\-–]\d{3,4}[\s\-–]\d{3,4}|\d{3,5}[\s\-–]?\d{6,8}|\d{10,12})",
        text,
    )

    if not has_cue and not (emails or phones):
        return None

    has_degraded_tokens = bool(re.search(r"\?{2,}|illegible|unreadable|smudge", text, re.I))
    return {
        "phones": phones,
        "emails": emails,
        "hasPhone": len(phones) > 0,
        "hasEmail": len(emails) > 0,
        "hasDegradedMarkers": has_degraded_tokens,
        "normalizedValue": text.strip(),
    }


def parse_mfg_date(text: str) -> Optional[Dict[str, Any]]:
    # Exclude "MFD BY" / "Packed by" entity cues from matching manufacturing date
    if re.search(r"\b(?:mfd|packed)\s*\.?\s*by\b", text, re.I):
        return None
    match = re.search(
        r"\b(pkd|packed\s*on|mfd\.?\s*(?:date)?|mfg\.?\s*date|date\s*of\s*mfg|best\s*before|use\s*by|exp\.?\s*date)\b\s*[:\-]?\s*(.+)$",
        text,
        re.I,
    )
    if not match:
        return None
    date_part = match.group(2).strip()
    if not re.search(r"\d", date_part):
        return None
    return {
        "label": match.group(1).strip(),
        "dateText": date_part,
        "normalizedValue": date_part,
    }


def extract_panel_declarations(panel_result: Dict[str, Any]) -> Dict[str, List[Dict[str, Any]]]:
    """
    Extract all candidate statutory declarations from a single panel's OCR result.
    """
    panel = panel_result.get("panel") or "back"
    asset_id = panel_result.get("assetId") or panel_result.get("asset_id") or ""
    raw_blocks = panel_result.get("blocks") or []
    grouped = build_grouped_blocks(raw_blocks)

    candidates_by_field: Dict[str, List[Dict[str, Any]]] = {}

    def _add(field_key: str, blk: Dict[str, Any], parsed: Dict[str, Any]):
        conf = float(blk.get("confidence", 0.0))
        is_degraded = bool(blk.get("isDegraded")) or bool(parsed.get("hasDegradedMarkers")) or conf < 0.80
        candidates_by_field.setdefault(field_key, []).append(
            {
                "fieldKey": field_key,
                "rawText": (blk.get("text") or "").strip(),
                "normalized": parsed,
                "numericValue": parsed.get("numericValue"),
                "unit": parsed.get("unit"),
                "confidence": round(conf, 4),
                "isDegraded": is_degraded,
                "evidenceAssetId": asset_id,
                "evidencePanel": blk.get("sourcePanel") or panel,
                "evidenceBox": blk.get("box") or {"x": 0, "y": 0, "w": 0, "h": 0},
                "evidencePolygon": blk.get("polygon"),
                "sourceBlockIds": blk.get("mergedBlockIds") or [blk.get("id") or blk.get("block_id")],
                "extractionSource": "deterministic_regex",
            }
        )

    parsers: List[Tuple[str, Any]] = [
        ("mrp", parse_mrp),
        ("net_quantity", parse_net_quantity),
        ("manufacturer", parse_manufacturer),
        ("country_of_origin", parse_country_of_origin),
        ("consumer_care", parse_consumer_care),
        ("mfg_date", parse_mfg_date),
    ]

    for blk in grouped:
        text = (blk.get("text") or "").strip()
        if not text:
            continue

        # Preserve explicit brand logo markers from front panel
        if blk.get("fieldKey") == "brand_logo" or blk.get("blockType") == "brand_logo":
            _add("brand_logo", blk, {"normalizedValue": text})
            continue

        for field_key, fn in parsers:
            parsed = fn(text)
            if parsed is not None:
                _add(field_key, blk, parsed)

    return candidates_by_field
