# BUSTD v1.0 — Capstone Viva & Offline Demo Runbook

## 1. Prerequisites Check
- **Python Environment**: `intelligence\.venv` (Python 3.13 + CPU PaddlePaddle 3.3.1 + PaddleOCR 3.8.0 + OpenCV + PyMuPDF + FastAPI)
- **Cached OCR Models**: `intelligence\.models\official_models\` (runs 100% offline with `PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK=True`)
- **Node.js Backend**: `server/` (`npm --prefix server install`)
- **React Frontend**: `client/` (`npm --prefix client install`)

## 2. Starting the Local Stack (3 Terminals)
From `c:\Users\DEXTER\Desktop\bustd`:

1. **Python Vision & Intelligence Service** (use port `18000` if Docker Desktop / Hyper-V reserves `8000` on Windows):
   ```powershell
   npm run dev:vision
   # Or if port 8000 returns WinError 10013:
   intelligence\.venv\Scripts\python.exe -m uvicorn app:app --app-dir intelligence --host 127.0.0.1 --port 18000
   ```
   *(If running on port `18000`, set `VISION_SERVICE_URL=http://127.0.0.1:18000` in `.env` and `server/.env`.)*

2. **Node.js Express Backend**:
   ```powershell
   npm run dev:server
   ```

3. **React + Vite Frontend**:
   ```powershell
   npm run dev:client
   ```
   Open `http://localhost:5173`.

## 3. Offline Viva Fallback Checklist (Zero Internet)
Even with Wi-Fi disabled during your viva:
- **Database**: `dbService.js` falls back cleanly from MongoDB Atlas to `server/data/store.json`.
- **OCR & Extraction**: Local `PaddleOCR` + `OpenCV` + deterministic M2 parsers run offline on CPU (`live_paddleocr` mode).
- **LLM Fallback**: `groqClient.js` and `llm_assist.py` short-circuit cleanly on DNS/network failure; all compliance checks and PDF exports remain operational.
- **Backup Demo Mode**: Preloaded `Load Seeded Demo Dielines` + `Demo Fixture` mode (`processingMode: 'demo_fixture'`) remain explicitly labelled and never masquerade as live OCR.
- **Backup Sample Images**: 32 multi-scenario packaging fixtures are available in `samples/packages/` (`PKG-001` through `PKG-032`).

## 4. Automated Test & Benchmark Commands
- `npm run test:vision` — Python unit & FastAPI integration suite (`vision`, `extraction`, `documents`)
- `npm test` — Node E2E lifecycle, M0 upload/dimensions, M3 5-state abstention, M4 preview & visual PDF checks
- `npm run eval:benchmark` — 32-package real PaddleOCR + Node rule engine benchmark (`samples/benchmark_report.json`)
