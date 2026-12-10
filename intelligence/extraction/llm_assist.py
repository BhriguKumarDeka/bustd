from __future__ import annotations

import json
import os
import time
from typing import Any, Dict, List

from groq import Groq

from .normalizer import (
    parse_consumer_care,
    parse_country_of_origin,
    parse_manufacturer,
    parse_mrp,
    parse_net_quantity,
)

_KEY_COOLDOWNS: Dict[str, float] = {}

_CORE_FIELDS = ["mrp", "net_quantity", "manufacturer", "country_of_origin", "consumer_care"]


def _get_configured_keys() -> List[Dict[str, str]]:
    keys = []
    for name in ("GROQ_API_KEY", "GROQ_API_KEY_2", "GROQ_API_KEY_3"):
        val = (os.environ.get(name) or "").strip()
        if val and "your_groq" not in val:
            keys.append({"name": name, "value": val})
    return keys


def call_groq_sequential(
    messages: List[Dict[str, str]],
    *,
    model: str | None = None,
    max_tokens: int = 450,
    timeout_sec: float = 15.0,
) -> Dict[str, Any]:
    """
    Call Groq chat completions sequentially across GROQ_API_KEY -> _2 -> _3.
    Never triggers multiple keys concurrently.
    """
    keys = _get_configured_keys()
    if not keys:
        return {"success": False, "skipped": True, "reason": "No GROQ_API_KEY configured"}

    target_model = model or os.environ.get("GROQ_MODEL_FAST") or "openai/gpt-oss-20b"
    now = time.time()
    ordered = [k for k in keys if _KEY_COOLDOWNS.get(k["name"], 0) <= now] + [
        k for k in keys if _KEY_COOLDOWNS.get(k["name"], 0) > now
    ]

    last_err = "Unknown Groq error"
    for entry in ordered:
        try:
            client = Groq(api_key=entry["value"], timeout=timeout_sec)
            kwargs: Dict[str, Any] = {
                "model": target_model,
                "messages": messages,
                "temperature": 0.1,
                "max_tokens": max_tokens,
                "response_format": {"type": "json_object"},
            }
            if target_model.startswith("openai/gpt-oss"):
                kwargs["reasoning_effort"] = "low"

            resp = client.chat.completions.create(**kwargs)
            content = resp.choices[0].message.content if resp.choices else ""
            return {
                "success": True,
                "content": content or "",
                "model": getattr(resp, "model", target_model),
                "key_slot": entry["name"],
            }
        except Exception as exc:
            msg = str(exc)
            last_err = f"{entry['name']}: {msg[:160]}"
            lower = msg.lower()
            if "429" in lower or "rate" in lower:
                _KEY_COOLDOWNS[entry["name"]] = time.time() + 60.0
            elif "401" in lower or "403" in lower or "invalid_api_key" in lower:
                _KEY_COOLDOWNS[entry["name"]] = time.time() + 300.0
            elif "connection" in lower or "dns" in lower or "name resolution" in lower or "getaddrinfo" in lower:
                # Offline machine: fail fast without wasting remaining key slots
                break

    return {"success": False, "skipped": False, "reason": last_err}


def disambiguate_ambiguous_blocks(
    ocr_results: List[Dict[str, Any]],
    detected_fields: Dict[str, Any],
) -> Dict[str, Any]:
    """
    Invoke Groq ONLY when core declarations are still missing or uncertain AND raw OCR text exists.
    Every suggestion must trace strictly to an existing block_id; never invents text or verdicts.
    """
    missing_or_uncertain = [
        f
        for f in _CORE_FIELDS
        if f not in detected_fields or detected_fields[f].get("confidence", 0) < 0.80
    ]
    if not missing_or_uncertain:
        return {"used": False, "reason": "All core declarations resolved deterministically", "suggestions": []}

    block_lookup: Dict[str, Dict[str, Any]] = {}
    prompt_blocks: List[Dict[str, Any]] = []

    for res in ocr_results:
        asset_id = res.get("assetId") or res.get("asset_id") or ""
        panel = res.get("panel") or "back"
        for blk in res.get("blocks") or []:
            bid = str(blk.get("id") or blk.get("block_id") or "")
            text = (blk.get("text") or "").strip()
            if not bid or not text:
                continue
            scoped_id = f"{asset_id}::{bid}"
            block_lookup[scoped_id] = {
                "assetId": asset_id,
                "panel": panel,
                "block": blk,
            }
            prompt_blocks.append(
                {
                    "id": scoped_id,
                    "panel": panel,
                    "text": text,
                    "confidence": round(float(blk.get("confidence", 0.0)), 3),
                }
            )

    if not prompt_blocks:
        return {"used": False, "reason": "No OCR text blocks available", "suggestions": []}

    system_prompt = (
        "You are a packaging OCR field classifier. Classify ONLY existing OCR blocks into Legal Metrology "
        "fields without inventing text or making legal compliance judgments. Allowed field keys: "
        "mrp, net_quantity, manufacturer, country_of_origin, consumer_care, mfg_date. "
        'Return JSON: {"candidates": [{"block_id": "<exact id>", "field_key": "<allowed key>", "confidence": 0.0-1.0}]}'
    )
    user_prompt = json.dumps(
        {
            "missing_or_uncertain_fields": missing_or_uncertain,
            "ocr_blocks": prompt_blocks[:40],
        },
        ensure_ascii=False,
    )

    res = call_groq_sequential(
        [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]
    )
    if not res.get("success"):
        return {
            "used": False,
            "reason": res.get("reason") or "Groq unavailable",
            "suggestions": [],
        }

    try:
        parsed_json = json.loads(res["content"])
        raw_cands = parsed_json.get("candidates") or []
    except Exception:
        return {"used": False, "reason": "Invalid JSON returned by Groq", "suggestions": []}

    parser_map = {
        "mrp": parse_mrp,
        "net_quantity": parse_net_quantity,
        "manufacturer": parse_manufacturer,
        "country_of_origin": parse_country_of_origin,
        "consumer_care": parse_consumer_care,
    }

    verified_suggestions = []
    for cand in raw_cands:
        bid = cand.get("block_id")
        fkey = cand.get("field_key")
        if bid not in block_lookup or fkey not in _CORE_FIELDS:
            continue
        info = block_lookup[bid]
        blk = info["block"]
        text = (blk.get("text") or "").strip()
        ocr_conf = float(blk.get("confidence", 0.0))
        llm_conf = float(cand.get("confidence", ocr_conf))
        capped_conf = round(min(ocr_conf, max(0.0, min(1.0, llm_conf))), 4)

        parsed_detail = parser_map[fkey](text) if fkey in parser_map else None
        if parsed_detail is None:
            parsed_detail = {"normalizedValue": text}

        verified_suggestions.append(
            {
                "fieldKey": fkey,
                "rawText": text,
                "normalized": parsed_detail,
                "numericValue": parsed_detail.get("numericValue"),
                "unit": parsed_detail.get("unit"),
                "confidence": capped_conf,
                "isDegraded": capped_conf < 0.80,
                "evidenceAssetId": info["assetId"],
                "evidencePanel": info["panel"],
                "evidenceBox": blk.get("box") or {"x": 0, "y": 0, "w": 0, "h": 0},
                "evidencePolygon": blk.get("polygon"),
                "sourceBlockIds": [blk.get("id") or blk.get("block_id")],
                "extractionSource": "groq_assisted",
            }
        )

    return {
        "used": True,
        "provider": "groq",
        "model": res.get("model"),
        "keySlot": res.get("key_slot"),
        "suggestions": verified_suggestions,
    }
