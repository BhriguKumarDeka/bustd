# BUSTD v1.0 — Inspection Flow Architecture (IFA)

> **End-to-End Lifecycle, State Machine, Multi-Panel Reconciliation & Verdict Routing**  
> Complements [System Architecture (`ARCHITECTURE.md`)](./ARCHITECTURE.md) and [Architectural Decisions (`DECISIONS.md`)](./DECISIONS.md).

---

## 1. Purpose of the IFA

The **Inspection Flow Architecture (IFA)** defines how a packaging inspection progresses from raw image upload to an auditable, evidence-linked compliance report without forcing premature binary verdicts or hiding OCR uncertainty.

---

## 2. End-to-End Inspection Lifecycle

```mermaid
flowchart TD
    S1["1. Create Inspection Workspace<br/>Optional Package Dimensions & Shape<br/>Optional SKU Product Master"] --> S2["2. Multi-Panel Asset Upload<br/>front / back / side / other<br/>Real Quality Metrics (blur, glare, px)"]
    S2 --> S3["3. Knowledge & Rule Selection<br/>Legal Metrology 2011 Registry<br/>+ Optional Uploaded Statutory PDFs"]
    S3 --> S4["4. Run Intelligent Inspection<br/>OCR Mode: live_paddleocr or offline_demo"]

    S4 --> P1["Stage A: Preprocess & PaddleOCR<br/>Normalize to ocr_v1 polygons"]
    P1 --> P2["Stage B: Declaration Extraction<br/>Regex/Parsers + Optional Groq Assist"]
    P2 --> P3["Stage C: Multi-Panel Reconciliation<br/>Merge panels & detect cross-panel conflicts"]
    P3 --> P4["Stage D: 5-State Rule Evaluation<br/>Statutory + Master + Legibility"]
    P4 --> P5["Stage E: Grounded Explanations<br/>What / Where / Rule / Why / Next Action"]

    P5 --> R1["Evidence Viewer UI<br/>Polygon Overlay + Panel Switcher + Reviewer Actions"]
    R1 --> R2["Finalize Decision & Audit Trail<br/>Approved / Returned for Revision / Escalated"]
    R2 --> R3["Visual PDF Report<br/>Embedded Annotated Package Images + Dispositions"]
```

---

## 3. Inspection State Machine

An inspection record (`server/models/Inspection.js`) transitions through explicit, auditable lifecycle states:

```mermaid
stateDiagram-v2
    [*] --> draft: POST /api/inspections
    draft --> assets_uploaded: POST /api/inspections/:id/assets
    assets_uploaded --> analyzing: POST /api/inspections/:id/analyze
    analyzing --> review_pending: Findings & OCR Evidence Persisted
    review_pending --> review_pending: Confirm / Dismiss (reason required) / Correct Field
    review_pending --> finalized: POST /api/inspections/:id/finalize
    finalized --> [*]
```

| State | Meaning | Allowed Mutations |
| :--- | :--- | :--- |
| `draft` | Inspection workspace created; package metadata optional | Upload/remove assets, update metadata |
| `assets_uploaded` | One or more panel images stored with measured quality metrics | Upload/remove assets, trigger analysis |
| `analyzing` | Sequential OCR -> extraction -> reconciliation -> rule engine running | Read-only status polling |
| `review_pending` | Findings generated; awaiting human-in-the-loop disposition | Confirm, Dismiss (with mandatory justification), Correct extracted value, Finalize |
| `finalized` | Reviewer decision locked (`approved`, `returned_for_revision`, `escalated`) | Read-only + PDF export (`GET /api/inspections/:id/report.pdf`) |

---

## 4. Multi-Panel Reconciliation Flow

Packaging declarations are frequently split across panels (e.g., Net Quantity on `front`, Manufacturer & Consumer Care on `back`, MRP on `side`). BUSTD reconciles all panels before rule evaluation:

1. **Panel Grouping**: OCR blocks from each `assetId` are normalized into candidate declarations (`mrp`, `net_quantity`, `manufacturer`, `consumer_care`, `country_of_origin`, `date_declaration`).
2. **Evidence Aggregation**: All matching candidates for a canonical field are collected with their `assetId`, `panel`, `polygon`, `rawText`, `normalizedValue`, and `confidence`.
3. **Conflict Detection**:
   - If two panels report **conflicting normalized values** (e.g., `MRP ₹50.00` on `front` vs `MRP ₹60.00` on `back`), reconciliation flags `hasConflict: true` and routes the statutory rule to `potential_non_compliance` / `review_required` with links to both panels.
   - If a field is **present on any panel** with high confidence (`>= 0.75`), package-level presence is satisfied even if absent from other panels.
4. **Confidence Gate**:
   - If the best candidate has OCR confidence `< 0.75` or comes from a blurry/glare-degraded asset, the finding routes to `review_required` rather than claiming absence.

---

## 5. Five-State Verdict Contract

Every rule evaluation in `server/services/ruleEngine.js` outputs one of five explicit verdicts:

| Verdict | UI Badge | Trigger Condition |
| :--- | :--- | :--- |
| `compliant` | Green — Verified | Declaration present, format valid, high OCR confidence (`>= 0.75`), no cross-panel conflict |
| `potential_non_compliance` | Red — Potential Issue | Clear statutory or master mismatch (e.g., missing `"incl. of all taxes"`, invalid PIN, MRP ₹60 vs ₹50, cross-panel conflict) |
| `review_required` | Amber — Needs Review | Low OCR confidence (`< 0.75`), degraded image quality, or ambiguous/partial extraction |
| `not_evaluated` | Slate — Not Evaluated | Required physical input unavailable (e.g., `LM-FNT-001` font height when `widthMm`/`heightMm` or calibration is missing) |
| `not_applicable` | Gray — N/A | Rule applicability condition does not match package category or format (e.g., `imported` origin rule on domestic SKU without import indicators) |

---

## 6. Live vs. Offline Operating Modes

- **`live_paddleocr` (Primary)**: Uploaded images are decoded by Python `intelligence` (`PaddleOCR` + `OpenCV`), returning real text and coordinates.
- **`offline_demo` (Explicit Fallback)**: Preloaded fixtures use `DeterministicMockAdapter` and are explicitly labeled `offline_demo` in `processingMetadata.mode`, UI banners, and PDF headers so simulated fixtures are never misrepresented as live OCR.
