from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess
import sys
import time
from typing import Any, Dict, List, Optional

INTELLIGENCE_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = INTELLIGENCE_DIR.parent
SAMPLES_DIR = REPO_ROOT / "samples"
MANIFEST_PATH = SAMPLES_DIR / "manifest.json"
REPORT_PATH = SAMPLES_DIR / "benchmark_report.json"

sys.path.insert(0, str(INTELLIGENCE_DIR))

from extraction.reconciler import reconcile_multi_panel
from vision.ocr_paddle import run_paddle_ocr
from vision.preprocess import load_and_prepare_image
from vision.quality import assess_image_quality


def _valid_box(box: Dict[str, Any]) -> bool:
    return (
        isinstance(box, dict)
        and all(k in box for k in ("x", "y", "w", "h"))
        and 0.0 <= box["x"] <= 100.0
        and 0.0 <= box["y"] <= 100.0
        and 0.0 <= box["w"] <= 100.0
        and 0.0 <= box["h"] <= 100.0
    )


def run_benchmark(case_ids: Optional[List[str]] = None) -> Dict[str, Any]:
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    cases = manifest["cases"]
    if case_ids:
        wanted = set(case_ids)
        cases = [c for c in cases if c["caseId"] in wanted]

    total_assets = 0
    decoded_assets = 0
    total_ocr_blocks = 0
    valid_coord_blocks = 0

    field_checks = 0
    field_hits = 0
    field_breakdown: Dict[str, Dict[str, int]] = {
        "mrp": {"total": 0, "correct": 0},
        "net_quantity": {"total": 0, "correct": 0},
        "manufacturer_pin": {"total": 0, "correct": 0},
        "country_of_origin": {"total": 0, "correct": 0},
        "consumer_care": {"total": 0, "correct": 0},
    }

    node_eval_inputs: List[Dict[str, Any]] = []
    case_records: List[Dict[str, Any]] = []
    start_all = time.perf_counter()

    for idx_case, case in enumerate(cases, start=1):
        print(f"[{idx_case}/{len(cases)}] Running {case['caseId']} ({case['name']})...", flush=True)
        case_assets_for_node = []
        ocr_results = []
        asset_statuses = []

        for asset in case["assets"]:
            total_assets += 1
            abs_path = SAMPLES_DIR / asset["filePath"]
            prepared = load_and_prepare_image(abs_path)
            metrics = assess_image_quality(prepared)
            decoded_assets += 1
            asset_statuses.append(metrics["status"])

            ocr_res = run_paddle_ocr(prepared, panel=asset["panel"], preprocess=True, lang="en")
            blocks = ocr_res.get("blocks") or []
            for blk in blocks:
                total_ocr_blocks += 1
                if len(blk.get("polygon") or []) == 4 and _valid_box(blk.get("box")):
                    valid_coord_blocks += 1

            ocr_results.append(
                {
                    "assetId": asset["assetId"],
                    "panel": asset["panel"],
                    "provider": ocr_res["provider"],
                    "blocks": blocks,
                }
            )
            case_assets_for_node.append(
                {
                    "assetId": asset["assetId"],
                    "panel": asset["panel"],
                    "qualityPrecheck": {
                        "sharpness": metrics["sharpness_score"],
                        "glare": metrics["glare_score"],
                        "contrastRatio": metrics["contrast_ratio_estimate"],
                        "resolutionOk": metrics["resolution_ok"],
                        "status": metrics["status"],
                    },
                }
            )

        reconciled = reconcile_multi_panel(ocr_results, use_llm_fallback=False)
        ef = reconciled["extractedFields"]
        exp = case["expectedFields"]

        # Evaluate extraction precision/recall on cases with clean expected fields
        if isinstance(exp.get("mrp"), (int, float)):
            field_checks += 1
            field_breakdown["mrp"]["total"] += 1
            got_mrp = ef.get("mrp", {}).get("numericValue")
            if got_mrp is not None and abs(float(got_mrp) - float(exp["mrp"])) < 0.01:
                field_hits += 1
                field_breakdown["mrp"]["correct"] += 1

        if isinstance(exp.get("net_quantity"), dict):
            field_checks += 1
            field_breakdown["net_quantity"]["total"] += 1
            got_qty = ef.get("net_quantity", {})
            got_val = got_qty.get("numericValue")
            got_unit = (got_qty.get("unit") or "").lower()
            exp_val = float(exp["net_quantity"]["value"])
            exp_unit = exp["net_quantity"]["unit"].lower()
            if got_val is not None and abs(float(got_val) - exp_val) < 0.01 and got_unit == exp_unit:
                field_hits += 1
                field_breakdown["net_quantity"]["correct"] += 1

        if isinstance(exp.get("manufacturer_pin"), str):
            field_checks += 1
            field_breakdown["manufacturer_pin"]["total"] += 1
            got_pin = (ef.get("manufacturer", {}).get("normalized") or {}).get("pinCode")
            if got_pin == exp["manufacturer_pin"]:
                field_hits += 1
                field_breakdown["manufacturer_pin"]["correct"] += 1

        if isinstance(exp.get("country_of_origin"), str):
            field_checks += 1
            field_breakdown["country_of_origin"]["total"] += 1
            got_coo = ((ef.get("country_of_origin", {}).get("normalized") or {}).get("country") or "").lower()
            if got_coo == exp["country_of_origin"].lower():
                field_hits += 1
                field_breakdown["country_of_origin"]["correct"] += 1

        if exp.get("consumer_care") is True:
            field_checks += 1
            field_breakdown["consumer_care"]["total"] += 1
            care_norm = ef.get("consumer_care", {}).get("normalized") or {}
            if care_norm.get("hasPhone") or care_norm.get("hasEmail"):
                field_hits += 1
                field_breakdown["consumer_care"]["correct"] += 1

        node_eval_inputs.append(
            {
                "caseId": case["caseId"],
                "pdpDimensions": case.get("pdpDimensions"),
                "assets": case_assets_for_node,
                "extractedFields": ef,
            }
        )
        case_records.append(
            {
                "caseId": case["caseId"],
                "name": case["name"],
                "tags": case["tags"],
                "assetQualityStatuses": asset_statuses,
                "extractedKeys": list(ef.keys()),
                "conflictsDetected": reconciled["reconciliationSummary"]["conflictsDetected"],
            }
        )

    # Evaluate deterministic rules via production Node ruleEngine.js
    proc = subprocess.run(
        ["node", "server/eval-rules-cli.js"],
        cwd=str(REPO_ROOT),
        input=json.dumps(node_eval_inputs),
        text=True,
        capture_output=True,
        check=True,
    )
    rule_evals = json.loads(proc.stdout)
    eval_by_id = {r["caseId"]: r for r in rule_evals}

    deterministic_count = 0
    total_findings = 0
    traceable_findings = 0
    rule_checks_total = 0
    rule_checks_matched = 0
    abstention_checks_total = 0
    abstention_checks_passed = 0

    for idx, case in enumerate(cases):
        cid = case["caseId"]
        ev = eval_by_id[cid]
        if ev["deterministic"]:
            deterministic_count += 1

        findings = ev["findings"]
        f_map = {f["ruleId"]: f for f in findings}
        for f in findings:
            total_findings += 1
            if f.get("ruleId") and f.get("statutoryCitation") and f.get("explanation"):
                traceable_findings += 1

        exp_rules = case.get("expectedRuleOutcomes") or {}
        if exp_rules.get("expect_no_false_violation"):
            abstention_checks_total += 1
            bad_violations = [
                f for f in findings if f["status"] == "potential_non_compliance" and f["ruleId"].startswith("LM-")
            ]
            if not bad_violations:
                abstention_checks_passed += 1
        elif exp_rules.get("expect_resolution_warning"):
            abstention_checks_total += 1
            if "low_resolution_warning" in case_records[idx]["assetQualityStatuses"]:
                abstention_checks_passed += 1
        else:
            for rule_id, expected_status in exp_rules.items():
                rule_checks_total += 1
                actual_status = f_map.get(rule_id, {}).get("status")
                if actual_status == expected_status:
                    rule_checks_matched += 1
                if expected_status in ("review_required", "not_evaluated", "not_applicable"):
                    abstention_checks_total += 1
                    if actual_status == expected_status:
                        abstention_checks_passed += 1

        case_records[idx]["ruleMismatches"] = [
            {"ruleId": rid, "expected": exp_s, "actual": f_map.get(rid, {}).get("status")}
            for rid, exp_s in exp_rules.items()
            if rid not in ("expect_no_false_violation", "expect_resolution_warning")
            and f_map.get(rid, {}).get("status") != exp_s
        ]

    duration_sec = round(time.perf_counter() - start_all, 2)
    extraction_accuracy = round((field_hits / max(1, field_checks)) * 100.0, 2)
    report = {
        "schema_version": "1.0",
        "totalPackages": len(cases),
        "totalAssets": total_assets,
        "durationSeconds": duration_sec,
        "metrics": {
            "assetDecodeSuccessPct": round((decoded_assets / max(1, total_assets)) * 100.0, 2),
            "ocrCoordinateValidityPct": round((valid_coord_blocks / max(1, total_ocr_blocks)) * 100.0, 2),
            "declarationExtractionAccuracyPct": extraction_accuracy,
            "ruleDeterminismPct": round((deterministic_count / max(1, len(cases))) * 100.0, 2),
            "findingTraceabilityPct": round((traceable_findings / max(1, total_findings)) * 100.0, 2),
            "ruleOutcomeMatchPct": round((rule_checks_matched / max(1, rule_checks_total)) * 100.0, 2),
            "uncertaintyAbstentionPct": round((abstention_checks_passed / max(1, abstention_checks_total)) * 100.0, 2),
        },
        "fieldBreakdown": {
            k: {
                **v,
                "accuracyPct": round((v["correct"] / max(1, v["total"])) * 100.0, 2),
            }
            for k, v in field_breakdown.items()
        },
        "casesWithMismatches": [c for c in case_records if c.get("ruleMismatches")],
    }

    if not case_ids:
        REPORT_PATH.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cases", nargs="*", default=None)
    args = parser.parse_args()
    summary = run_benchmark(args.cases)
    print(json.dumps({k: v for k, v in summary.items() if k != "casesWithMismatches"}, indent=2))
    if summary["casesWithMismatches"]:
        print("Mismatches:", json.dumps(summary["casesWithMismatches"], indent=2))
