# BUSTD v1.0 — System Architecture

> **Evidence-First Packaging Compliance Inspection & Decision-Support Platform**  
> See also: [Architectural Decisions (`DECISIONS.md`)](./DECISIONS.md) · [Inspection Flow Architecture (`IFA.md`)](./IFA.md) · [Viva Runbook (`../VIVA_RUNBOOK.md`)](../VIVA_RUNBOOK.md)

---

## 1. High-Level Topology

BUSTD separates **user workflow & statutory persistence** (React + Node.js/Express + MongoDB/JSON) from **CPU-bound computer vision & document intelligence** (Python FastAPI + PaddleOCR + OpenCV + PyMuPDF), with **optional cloud LLM reasoning** (sequential Groq API key rotation) strictly gated behind deterministic rules.

```mermaid
flowchart LR
    U["Inspector Browser"] -->|"HTTP :5173"| C["client (React 18 + Vite / Nginx)"]
    C -->|"/api/* proxy"| S["server (Node.js + Express :5000)"]
    S -->|"REST /v1/ocr, /v1/quality, /v1/documents"| I["intelligence (Python FastAPI :8000)"]
    S -->|"Mongoose / Fallback"| DB[("MongoDB Atlas / Local MongoDB / store.json")]
    S <-->|"Shared Volume: /app/uploads"| I
    S -.->|"Optional Explanations (Sequential Fallback)"| G["Groq API (openai/gpt-oss-20b / 120b)"]
    I -.->|"Optional Ambiguous Field Assist"| G
```

### Core Architectural Invariants
1. **Local-First OCR**: `PaddleOCR` + `OpenCV` run locally on CPU (`PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT=False`). Core scanning works offline even when external LLM APIs are unavailable.
2. **Provider-Independent Contracts**: `server/` and `intelligence/` communicate via versioned JSON schemas in `shared/contracts/ocr_v1.schema.json` and `shared/contracts/inspection_v1.schema.json`.
3. **Abstention Over Guessing**: Missing physical dimensions or low-confidence OCR (< `0.75`) never auto-fail or auto-pass; they route to `not_evaluated` or `review_required`.
4. **Immutable Audit & Provenance**: Every finding links to `assetId`, bounding polygon coordinates, statutory provision (`ruleVersion`), and reviewer disposition history.

---

## 2. Service Breakdown

| Service | Container / Port | Tech Stack | Primary Responsibilities |
| :--- | :--- | :--- | :--- |
| **`client`** | `bustd-client` (`5173:80`) | React 18, Vite, Tailwind CSS, Lucide | 4-step inspection wizard, Evidence Viewer (SVG/HTML polygon overlay + zoom/pan + panel switcher), Rule & Knowledge Library, History & PDF export |
| **`server`** | `bustd-server` (`5000:5000`) | Node.js 20, Express, Multer, PDFKit, Sharp/Image Inspector | Inspection lifecycle API, asset upload & quality verification, OCR adapter (`paddleocr` / `deterministic_mock`), multi-panel reconciliation, Legal Metrology 2011 rule engine, visual PDF generation |
| **`intelligence`** | `bustd-intelligence` (`8000:8000`) | Python 3.11, FastAPI, PaddleOCR, OpenCV, Pillow, PyMuPDF | Real image decoding & preprocessing (EXIF rotation, resize, CLAHE), OCR block extraction with polygons, declaration candidate normalization, statutory PDF chunk indexing |
| **`mongo`** *(optional)* | `bustd-mongo` (`27017`) | MongoDB 7 (or Atlas URI) | Persistent storage for Inspections, ComplianceRules, RegulatoryDocuments, Products; automatic fallback to `server/data/store.json` if `MONGODB_URI` is unset/unreachable |

---

## 3. Repository Directory Structure

```text
bustd/
├── client/                     # React + Vite frontend & Nginx container
│   ├── src/pages/              # NewInspection, InspectionDetail, InspectionHistory, RuleLibrary
│   └── src/services/api.js     # Unified REST client (uploadAssets, removeAsset, knowledge, PDF)
├── server/                     # Node.js / Express orchestration & compliance engine
│   ├── models/                 # Inspection, ComplianceRule, RegulatoryDocument
│   ├── routes/                 # inspections.js, knowledge.js, system.js
│   ├── services/               # ocrAdapter, imageInspector, reconciliationService, ruleEngine,
│   │                           # knowledgeService, explanationService, groqClient, pdfService, dbService
│   └── test-e2e.js             # End-to-end API, invariant, and visual PDF verification
├── intelligence/               # Python FastAPI vision & document service
│   ├── vision/                 # quality.py, preprocess.py, ocr_paddle.py
│   ├── extraction/             # normalizer.py, reconciler.py, llm_assist.py
│   ├── documents/              # indexer.py (PyMuPDF PDF extraction + chunk search)
│   ├── eval/                   # run_benchmark.py (32-package corpus evaluator)
│   └── tests/                  # pytest suite (test_vision, test_extraction, test_documents)
├── shared/contracts/           # Versioned JSON schemas (ocr_v1, inspection_v1)
├── samples/                    # 32-package synthetic/real-world evaluation corpus + manifest
├── docs/                       # ARCHITECTURE.md, DECISIONS.md, IFA.md, VIVA_RUNBOOK.md
└── docker-compose.yml          # Multi-container orchestration with healthchecks & volumes
```

---

## 4. Intelligence & Compliance Pipeline

1. **Asset Ingestion & Quality Inspection (`server/services/imageInspector.js` + `intelligence/vision/quality.py`)**
   - Decodes actual pixel dimensions (`widthPx`, `heightPx`), blur score (Laplacian variance), glare ratio (clipped highlights), and resolution adequacy.
   - Records `assetId`, `panel` (`front`, `back`, `side`, `top`, `other`), and `source` (`upload`, `demo_fixture`, `camera_capture`).
2. **Vision & OCR (`intelligence/vision/preprocess.py` + `ocr_paddle.py`)**
   - Corrects EXIF orientation, scales working copies while preserving coordinate mapping back to the original image, and runs `PaddleOCR`.
   - Emits normalized `ocr_v1` blocks: `{ text, confidence, polygon: [[x,y]x4], field_candidate }`.
3. **Declaration Extraction & Multi-Panel Reconciliation (`intelligence/extraction/normalizer.py` + `server/services/reconciliationService.js`)**
   - Extracts canonical fields (`mrp`, `net_quantity`, `manufacturer`, `country_of_origin`, `consumer_care`, `mfg_or_expiry_date`) using deterministic regex/parsers first, with optional sequential Groq fallback for ambiguous blocks.
   - Merges evidence across **all uploaded panels** so a declaration on the back or side panel satisfies package-level presence, while conflicting values across panels (e.g., MRP ₹50 on front vs ₹60 on back) trigger explicit conflict flags.
4. **5-State Regulatory Evaluation (`server/services/ruleEngine.js`)**
   - Evaluates the curated **Legal Metrology (Packaged Commodities) Rules, 2011** registry (`LM-MRP-001`, `LM-QTY-001`, `LM-MFR-001`, `LM-CON-001`, `LM-ORG-001`, `LM-FNT-001`, etc.) plus optional product-master and legibility checks.
   - Produces one of five explicit verdicts: `compliant`, `potential_non_compliance`, `review_required`, `not_evaluated`, or `not_applicable`.
5. **Visual Evidence & PDF Reporting (`client/src/pages/InspectionDetail.jsx` + `server/services/pdfService.js`)**
   - Renders color-coded OCR polygons directly over uploaded package images and embeds annotated visual evidence images alongside statutory citations and reviewer audit logs into the downloadable PDF report.

---

## 5. Data Contracts & Persistence

- **Contracts**:
  - [`shared/contracts/ocr_v1.schema.json`](../../shared/contracts/ocr_v1.schema.json): Provider-neutral OCR response (`asset_id`, `provider`, `mode`, `image_dimensions`, `blocks[]`).
  - [`shared/contracts/inspection_v1.schema.json`](../../shared/contracts/inspection_v1.schema.json): Full inspection payload including `packageMetadata` (`shape`, `widthMm`, `heightMm`, `depthMm`, `pdpAreaCm2`, `measurementSource`), `assets[]`, `ocrResults[]`, `reconciledDeclarations`, `findings[]`, and `processingMetadata`.
- **Groq Key Rotation (`server/services/groqClient.js` & `intelligence/extraction/llm_assist.py`)**:
  - Reads `GROQ_API_KEY`, `GROQ_API_KEY_2`, `GROQ_API_KEY_3` and invokes them **sequentially** only on HTTP `429` / `401` / `5xx` fallback—never firing parallel bursts.
