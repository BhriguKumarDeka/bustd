# BUSTD • Spot the Red Flags

> **Evidence-First Packaging Compliance Inspection & Decision-Support Platform (v1.0)**  
> *Local-First PaddleOCR + OpenCV Vision Intelligence · Legal Metrology (Packaged Commodities) Rules 2011 · Multi-Panel Reconciliation · Visual Evidence PDF Reports*

---

## 1. Overview

**BUSTD** is a packaging compliance inspection platform designed to detect statutory declaration errors, cross-panel conflicts, and SKU master mismatches *before* commercial printing. Instead of forcing binary pass/fail answers or wrapping an LLM around raw text, BUSTD runs an evidence-grounded, multi-stage pipeline:

1. **Real Vision & OCR (`intelligence/`)**: Decodes uploaded packaging photos with OpenCV/Pillow, measures real pixel dimensions, blur, and glare, and extracts text + bounding polygons using local CPU **PaddleOCR**.
2. **Declaration Intelligence & Multi-Panel Reconciliation**: Extracts canonical fields (`mrp`, `net_quantity`, `manufacturer`, `consumer_care`, `country_of_origin`, `date_declaration`) across `front`, `back`, `side`, and `other` panels, merging evidence and flagging cross-panel conflicts.
3. **Versioned 5-State Regulatory Engine**: Evaluates curated **Legal Metrology (Packaged Commodities) Rules, 2011** alongside optional SKU Master and legibility checks using five explicit verdicts:
   - `compliant` · `potential_non_compliance` · `review_required` · `not_evaluated` · `not_applicable`
4. **Interactive Evidence Viewer & Visual PDF Export**: Displays uploaded packaging images with color-coded OCR polygons, finding-to-region navigation, human-in-the-loop review actions, and PDF reports embedding annotated packaging photographs.
5. **Supplementary Statutory Knowledge Base**: Ingests uploaded regulatory PDFs via **PyMuPDF**, indexing searchable, page-cited chunks without silently overwriting deterministic rules.

### Documentation Index
- **[System Architecture (`docs/architecture/ARCHITECTURE.md`)](docs/architecture/ARCHITECTURE.md)** — Service topology, containers, intelligence pipeline, and contracts
- **[Inspection Flow Architecture (`docs/architecture/IFA.md`)](docs/architecture/IFA.md)** — End-to-end lifecycle, state machine, multi-panel reconciliation, and 5-state verdict routing
- **[Architectural Decisions (`docs/architecture/DECISIONS.md`)](docs/architecture/DECISIONS.md)** — Core invariants locked for BUSTD v1.0
- **[Viva & Demo Runbook (`docs/VIVA_RUNBOOK.md`)](docs/VIVA_RUNBOOK.md)** — Live walkthrough and offline fallback guide

---

## 2. Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend (`client/`)** | React 18, Vite, React Router DOM, Tailwind CSS, Lucide React, Nginx (Docker) |
| **Backend (`server/`)** | Node.js 20, Express, Multer, PDFKit, Mongoose (MongoDB Atlas / local MongoDB) + JSON store fallback (`server/data/store.json`) |
| **Vision & Document AI (`intelligence/`)** | Python 3.11, FastAPI, PaddleOCR (CPU), OpenCV, Pillow, PyMuPDF (`fitz`) |
| **Optional LLM Assist** | Sequential Groq API fallback (`GROQ_API_KEY`, `GROQ_API_KEY_2`, `GROQ_API_KEY_3`) for ambiguous field classification & plain-language explanations; **core OCR & rules run 100% offline** |
| **Contracts & Eval** | JSON Schemas (`shared/contracts/`), 32-package evaluation corpus (`samples/`) |

---

## 3. Quick Start

### Option A: Docker Compose (Recommended)
Runs `bustd-client` (`:5173`), `bustd-server` (`:5000`), and `bustd-intelligence` (`:8000`) with persistent volumes for PaddleOCR models, uploads, and local data.

```bash
# 1. Configure environment variables
cp .env.example .env
cp server/.env.example server/.env
# (Optional) Add MONGODB_URI and GROQ_API_KEY* in .env / server/.env

# 2. Build and start the full stack
npm run docker:up
```

Optional local MongoDB container profile:
```bash
npm run docker:up:localdb
```

Once healthy, open **[http://localhost:5173](http://localhost:5173)**.

---

### Option B: Local Development (Without Docker)

#### Prerequisites
- **Node.js** v18+ / v20+ and **npm** v9+
- **Python** 3.11+ (with virtual environment in `intelligence/.venv`)

#### Installation
```bash
# Install Node dependencies
npm --prefix server install
npm --prefix client install

# Create Python venv & install vision dependencies (Windows PowerShell)
python -m venv intelligence\.venv
intelligence\.venv\Scripts\python.exe -m pip install -r intelligence\requirements.txt
```

#### Start Services (3 Terminals)
```bash
# Terminal 1 — Python Vision & OCR Service (:8000)
npm run dev:vision

# Terminal 2 — Node.js / Express API (:5000)
npm run dev:server

# Terminal 3 — Vite React Frontend (:5173)
npm run dev:client
```

---

## 4. Environment Variables

Configure `.env` (for Docker Compose) and/or `server/.env` (for local Node server). See [.env.example](.env.example) and [server/.env.example](server/.env.example):

```env
PORT=5000
NODE_ENV=development

# Persistence: MongoDB Atlas or local MongoDB (falls back to server/data/store.json if omitted)
MONGODB_URI=

# Python Intelligence Service
VISION_SERVICE_URL=http://127.0.0.1:8000
OCR_PRIMARY_PROVIDER=paddleocr

# Optional Groq API keys (invoked sequentially only on fallback, never in parallel bursts)
GROQ_API_KEY=
GROQ_API_KEY_2=
GROQ_API_KEY_3=
GROQ_MODEL_FAST=openai/gpt-oss-20b
GROQ_MODEL_REASONING=openai/gpt-oss-120b
```

---

## 5. Inspection Workflow (4 Steps)

1. **Inspection Workspace & Package Info (`/inspections/new`)**: Create an inspection with optional physical dimensions (`widthMm`, `heightMm`, `depthMm`, shape) and optional SKU Product Master selection.
2. **Multi-Panel Image Upload**: Upload `front`, `back`, `side`, or `other` packaging photos (or load demo fixtures). Real pixel dimensions, blur, and glare are measured immediately.
3. **Compliance Knowledge Selection**: Use the built-in Legal Metrology 2011 rules (`LM-MRP-001`, `LM-QTY-001`, `LM-MFR-001`, `LM-CON-001`, `LM-ORG-001`, `LM-FNT-001`) and optionally upload/search supplementary statutory PDFs in **Rule & Knowledge Library** (`/rules`).
4. **Evidence Viewer & Visual PDF Report (`/inspections/:id`)**:
   - Inspect color-coded OCR bounding polygons directly on the uploaded packaging images.
   - Review 5-state findings (`What`, `Where`, `Rule`, `Why`, `Next Action`), confirm or dismiss with mandatory justification, or correct extracted fields.
   - Finalize the screening decision and export the **Visual PDF Report** containing annotated package images and the complete audit trail.

---

## 6. Testing & Evaluation Benchmark

```bash
# Python vision, extraction, and PDF indexing unit/integration tests
npm run test:vision

# Node.js E2E API, 5-state abstention, and visual PDF export tests
npm test

# 32-package / 54-asset corpus benchmark (outputs samples/benchmark_report.json)
npm run eval:benchmark
```

---

## 7. Known Scope & Limitations

- **Statutory Scope**: Curated rules cover Indian **Legal Metrology (Packaged Commodities) Rules, 2011**; FSSAI and pharmaceutical schedules are future extensions.
- **Physical Font Height (`LM-FNT-001`)**: Requires explicit package dimensions / geometric calibration; when unavailable, BUSTD abstains cleanly with `not_evaluated` rather than guessing millimetre heights.
- **Decision-Support Disclaimer**: BUSTD is an evidence-driven pre-production screening tool, not a substitute for formal adjudication by Legal Metrology authorities.
