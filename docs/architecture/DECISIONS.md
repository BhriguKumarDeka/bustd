# BUSTD Architectural Decisions (v1.0)

These five decisions govern all M0–M5 engineering work in this repository:

1. **Images Are First-Class Inspection Assets**
   Every packaging panel or proof has an immutable `assetId`, `panel` role (`front`, `back`, `side`, `additional`), real measured pixel `dimensions`, `sizeBytes`, `mimeType`, and explicit quality precheck provenance (`measurementSource`). Future live camera captures must ingest into this exact same `Asset` contract.

2. **OCR Is Provider-Independent**
   No React UI component or compliance rule depends on raw PaddleOCR or Google Cloud Vision output shapes. All OCR adapters emit the normalized `ocr_v1` JSON contract (`shared/contracts/ocr_v1.schema.json`) containing raw pixel `polygon` coordinates alongside normalized `0..100` percentage `box` coordinates.

3. **Rules Are Versioned & Deterministic**
   Every inspection records rule IDs and versions evaluated, alongside `processingMode` (`live_paddleocr`, `cloud_vision_fallback`, `demo_fixture`). Updating rules or uploading supplementary statutory PDFs never silently mutates historical inspection findings.

4. **Findings Must Have Evidence Provenance & Honest Abstention**
   Every finding links to its source `evidenceAssetId`, bounding box, extracted field, and statutory provision. Missing physical calibration or unmeasured dimensions produce `not_evaluated`; unlinked master rules produce `not_applicable`; low-confidence OCR (<0.80) produces `review_required`.

5. **Measurements Are Explicit & Never Conflated**
   Pixel coordinates (`polygon`), normalized overlay percentages (`box`), and physical package measurements (`packageMetadata.dimensions` in `mm`/`cm`) are stored in separate typed fields with `measurementSource` and `measurementConfidence`.
