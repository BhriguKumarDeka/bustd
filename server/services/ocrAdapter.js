import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { inspectAssetFile } from './imageInspector.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');

function resolveLocalAssetPath(imageRef) {
  if (!imageRef) throw new Error('Missing imageRef for OCR processing');
  if (imageRef.startsWith('/uploads/')) {
    return path.join(UPLOADS_DIR, path.basename(imageRef));
  }
  return path.resolve(imageRef);
}

/**
 * Primary Local OCR Adapter calling the Python FastAPI + PaddleOCR service.
 */
export class PythonPaddleOcrAdapter {
  constructor(baseUrl = process.env.VISION_SERVICE_URL || 'http://127.0.0.1:8000') {
    this.name = 'paddleocr';
    this.version = '1.0.0';
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async checkHealth(timeoutMs = 2000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/health`, { signal: controller.signal });
      if (!res.ok) return { healthy: false, status: res.status };
      const data = await res.json();
      return { healthy: data?.status === 'ok', ...data };
    } catch (err) {
      return { healthy: false, error: err.message };
    } finally {
      clearTimeout(timer);
    }
  }

  async precheck({ imageRef, assetId, timeoutMs = 15000 }) {
    const filePath = resolveLocalAssetPath(imageRef);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/v1/vision/precheck`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset_id: assetId,
          file_path: filePath,
          auto_rotate: true
        }),
        signal: controller.signal
      });
      if (!res.ok) {
        const msg = await res.text();
        throw new Error(`Python vision precheck HTTP ${res.status}: ${msg}`);
      }
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async recognize({ imageRef, assetId, inspectionId = '', panel = 'back', timeoutMs = 90000 }) {
    const filePath = resolveLocalAssetPath(imageRef);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${this.baseUrl}/v1/vision/ocr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schema_version: '1.0',
          inspection_id: inspectionId,
          asset_id: assetId || 'asset_unknown',
          panel,
          file_path: filePath,
          options: {
            preprocess: true,
            auto_rotate: true,
            lang: 'en'
          }
        }),
        signal: controller.signal
      });

      if (!res.ok) {
        const detail = await res.text();
        throw new Error(`Python OCR service returned HTTP ${res.status}: ${detail}`);
      }

      const payload = await res.json();
      const blocks = (payload.blocks || []).map((blk) => ({
        id: blk.block_id,
        text: blk.text,
        confidence: blk.confidence,
        polygon: blk.polygon,
        box: blk.box,
        blockType: blk.field_candidate ? 'statutory_declaration' : 'text_block',
        fieldKey: blk.field_candidate || null,
        sourcePanel: blk.source_panel || panel
      }));

      return {
        provider: payload.provider || this.name,
        providerVersion: payload.provider_version || this.version,
        status: 'success',
        imageMetrics: payload.image_metrics || null,
        blocks,
        durationMs: payload.duration_ms || 0
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Optional Hosted Google Cloud Vision OCR Adapter.
 * Executes a real Vision REST API request and never silently falls back to mock data.
 */
export class GoogleCloudVisionAdapter {
  constructor(apiKey) {
    this.name = 'google_cloud_vision';
    this.version = 'v1';
    this.apiKey = apiKey;
  }

  async recognize({ imageRef, imageMimeType = '', panel = 'back', timeoutMs = 30000 }) {
    if (!this.apiKey) {
      throw new Error('GOOGLE_VISION_API_KEY is not configured.');
    }

    const filePath = resolveLocalAssetPath(imageRef);
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.svg' || imageMimeType === 'image/svg+xml' || ext === '.pdf' || imageMimeType === 'application/pdf') {
      throw new Error(`Google Cloud Vision REST image annotate does not accept raw ${ext} files directly.`);
    }

    const startTime = Date.now();
    const imgInfo = inspectAssetFile(filePath, imageMimeType);
    const imgWidth = imgInfo.dimensions?.width || 1;
    const imgHeight = imgInfo.dimensions?.height || 1;
    const contentBase64 = fs.readFileSync(filePath).toString('base64');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const endpoint = `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(this.apiKey)}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requests: [
            {
              image: { content: contentBase64 },
              features: [{ type: 'DOCUMENT_TEXT_DETECTION' }]
            }
          ]
        }),
        signal: controller.signal
      });

      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(`Google Cloud Vision HTTP ${res.status}: ${errBody.slice(0, 200)}`);
      }

      const data = await res.json();
      const responseItem = data?.responses?.[0];
      if (responseItem?.error) {
        throw new Error(`Google Vision API error: ${responseItem.error.message}`);
      }

      const pages = responseItem?.fullTextAnnotation?.pages || [];
      const blocks = [];
      let blockIdx = 1;

      for (const page of pages) {
        const pageW = page.width || imgWidth;
        const pageH = page.height || imgHeight;
        for (const blk of page.blocks || []) {
          for (const para of blk.paragraphs || []) {
            const wordsText = (para.words || [])
              .map(w => (w.symbols || []).map(s => s.text || '').join(''))
              .join(' ')
              .trim();
            if (!wordsText) continue;

            const vertices = para.boundingBox?.vertices || [];
            const polygon = [0, 1, 2, 3].map(i => {
              const v = vertices[i] || vertices[0] || {};
              return [Number(v.x || 0), Number(v.y || 0)];
            });
            const xs = polygon.map(p => p[0]);
            const ys = polygon.map(p => p[1]);
            const minX = Math.min(...xs);
            const maxX = Math.max(...xs);
            const minY = Math.min(...ys);
            const maxY = Math.max(...ys);

            blocks.push({
              id: `gcv_blk_${String(blockIdx++).padStart(3, '0')}`,
              text: wordsText,
              confidence: Number(para.confidence ?? blk.confidence ?? 0.9),
              polygon,
              box: {
                x: Number(((minX / pageW) * 100).toFixed(2)),
                y: Number(((minY / pageH) * 100).toFixed(2)),
                w: Number((((maxX - minX) / pageW) * 100).toFixed(2)),
                h: Number((((maxY - minY) / pageH) * 100).toFixed(2))
              },
              blockType: 'text_block',
              fieldKey: null,
              sourcePanel: panel
            });
          }
        }
      }

      return {
        provider: this.name,
        providerVersion: this.version,
        status: 'success',
        imageMetrics: {
          width_px: imgWidth,
          height_px: imgHeight,
          resolution_ok: imgInfo.qualityPrecheck?.resolutionOk ?? true,
          status: imgInfo.qualityPrecheck?.status || 'passed'
        },
        blocks,
        durationMs: Date.now() - startTime
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Explicit Demo Mode Deterministic Fixture Adapter.
 * Never used silently for real uploaded images; invoked only in explicit demo_fixture mode.
 */
export class DeterministicMockAdapter {
  constructor() {
    this.name = 'deterministic_mock_ocr';
    this.version = '1.2.0-spatial';
  }

  async recognize({ productSnapshot, panel = 'back' }) {
    const startTime = Date.now();
    await new Promise(res => setTimeout(res, 150));

    const isPen = productSnapshot?.sku?.toLowerCase().includes('rey') || productSnapshot?.name?.toLowerCase().includes('pen');
    const isPencil = productSnapshot?.sku?.toLowerCase().includes('aps') || productSnapshot?.name?.toLowerCase().includes('pencil');

    let blocks = [];

    if (panel === 'back' || panel === 'side') {
      if (isPen) {
        blocks = [
          {
            id: 'blk_brand_title',
            text: 'REYNOLDS 045 CARBURE BALL PEN',
            confidence: 0.98,
            box: { x: 8, y: 8, w: 84, h: 10 },
            blockType: 'header'
          },
          {
            id: 'blk_mrp',
            text: 'MRP Rs. 60.00 (INCL. OF ALL TAXES)',
            confidence: 0.96,
            box: { x: 10, y: 24, w: 78, h: 9 },
            blockType: 'statutory_declaration',
            fieldKey: 'mrp',
            value: '₹60.00',
            numericValue: 60.00
          },
          {
            id: 'blk_qty',
            text: 'NET QUANTITY: 12 N (PENS)',
            confidence: 0.94,
            box: { x: 10, y: 38, w: 76, h: 9 },
            blockType: 'statutory_declaration',
            fieldKey: 'net_quantity',
            value: '12 N (pens)',
            numericValue: 12,
            unit: 'N'
          },
          {
            id: 'blk_mfr',
            text: 'MFD. BY: REYNOLDS PENS INDIA PVT. LTD., PLOT NO. 12, INDUSTRIAL AREA, SECTOR 5, CHENNAI - 600001, TAMIL NADU, INDIA.',
            confidence: 0.92,
            box: { x: 10, y: 52, w: 82, h: 14 },
            blockType: 'statutory_declaration',
            fieldKey: 'manufacturer',
            value: 'Reynolds Pens India Pvt. Ltd., Plot No. 12, Industrial Area, Sector 5, Chennai - 600001, Tamil Nadu, India.'
          },
          {
            id: 'blk_origin',
            text: 'COUNTRY OF ORIGIN: INDIA',
            confidence: 0.95,
            box: { x: 10, y: 70, w: 55, h: 8 },
            blockType: 'statutory_declaration',
            fieldKey: 'country_of_origin',
            value: 'India'
          },
          {
            id: 'blk_care',
            text: 'FOR CONSUMER COMPLAINTS / FEEDBACK: CONTACT CUSTOMER CARE MGR PH: 1800-209-???? (UNREADABLE SMUDGE) EMAIL: [ILLEGIBLE]',
            confidence: 0.42,
            box: { x: 10, y: 81, w: 80, h: 13 },
            blockType: 'statutory_declaration',
            fieldKey: 'consumer_care',
            value: 'Ph: 1800-209-???? Email: [Illegible smudge]',
            isDegraded: true
          }
        ];
      } else if (isPencil) {
        blocks = [
          {
            id: 'blk_brand_title',
            text: 'APSARA PLATINUM EXTRA DARK PENCILS',
            confidence: 0.97,
            box: { x: 8, y: 8, w: 84, h: 10 },
            blockType: 'header'
          },
          {
            id: 'blk_mrp',
            text: 'MRP Rs. 80.00 (INCL. OF ALL TAXES)',
            confidence: 0.95,
            box: { x: 10, y: 24, w: 78, h: 9 },
            blockType: 'statutory_declaration',
            fieldKey: 'mrp',
            value: '₹80.00',
            numericValue: 80.00
          },
          {
            id: 'blk_qty',
            text: 'NET QTY: 10 PENCILS + 1 ERASER + 1 SHARPENER',
            confidence: 0.92,
            box: { x: 10, y: 38, w: 80, h: 9 },
            blockType: 'statutory_declaration',
            fieldKey: 'net_quantity',
            value: '10 Pencils + 1 Eraser + 1 Sharpener',
            numericValue: 10,
            unit: 'N'
          },
          {
            id: 'blk_mfr',
            text: 'HINDUSTAN PENCILS PVT. LTD., 510 HIMALAYA HOUSE, 79 PALTON ROAD, MUMBAI - 400001, MAHARASHTRA.',
            confidence: 0.91,
            box: { x: 10, y: 52, w: 80, h: 14 },
            blockType: 'statutory_declaration',
            fieldKey: 'manufacturer',
            value: 'Hindustan Pencils Pvt. Ltd., 510 Himalaya House, 79 Palton Road, Mumbai - 400001.'
          },
          {
            id: 'blk_care',
            text: 'CONSUMER CARE: 022-22614505 / FEEDBACK@HINDUSTANPENCILS.COM',
            confidence: 0.89,
            box: { x: 10, y: 72, w: 78, h: 10 },
            blockType: 'statutory_declaration',
            fieldKey: 'consumer_care',
            value: '022-22614505 / feedback@hindustanpencils.com'
          }
        ];
      } else {
        const productMrp = Number(productSnapshot?.mrp) || 99;
        blocks = [
          {
            id: 'blk_brand_title',
            text: (productSnapshot?.brand || 'BUSTD') + ' ' + (productSnapshot?.name || 'PACKAGED COMMODITY'),
            confidence: 0.95,
            box: { x: 10, y: 10, w: 80, h: 10 },
            blockType: 'header'
          },
          {
            id: 'blk_mrp',
            text: `MRP Rs. ${productMrp.toFixed(2)} (INCLUSIVE OF ALL TAXES)`,
            confidence: 0.92,
            box: { x: 10, y: 25, w: 75, h: 9 },
            blockType: 'statutory_declaration',
            fieldKey: 'mrp',
            value: `₹${productMrp.toFixed(2)}`,
            numericValue: productMrp
          },
          {
            id: 'blk_qty',
            text: `NET QUANTITY: ${productSnapshot?.netQuantity || '1 N'}`,
            confidence: 0.90,
            box: { x: 10, y: 40, w: 70, h: 9 },
            blockType: 'statutory_declaration',
            fieldKey: 'net_quantity',
            value: productSnapshot?.netQuantity || '1 N',
            numericValue: productSnapshot?.netQuantityNumeric || 1
          },
          {
            id: 'blk_mfr',
            text: `MFD BY: ${productSnapshot?.manufacturer || 'Authorized Manufacturer'}`,
            confidence: 0.88,
            box: { x: 10, y: 55, w: 80, h: 15 },
            blockType: 'statutory_declaration',
            fieldKey: 'manufacturer',
            value: productSnapshot?.manufacturer
          },
          {
            id: 'blk_origin',
            text: `MADE IN ${productSnapshot?.countryOfOrigin?.toUpperCase() || 'INDIA'}`,
            confidence: 0.94,
            box: { x: 10, y: 73, w: 60, h: 8 },
            blockType: 'statutory_declaration',
            fieldKey: 'country_of_origin',
            value: productSnapshot?.countryOfOrigin || 'India'
          },
          {
            id: 'blk_care',
            text: `CUSTOMER CARE: ${productSnapshot?.consumerCare || 'Email: care@product.com'}`,
            confidence: 0.86,
            box: { x: 10, y: 83, w: 78, h: 10 },
            blockType: 'statutory_declaration',
            fieldKey: 'consumer_care',
            value: productSnapshot?.consumerCare
          }
        ];
      }
    } else {
      blocks = [
        {
          id: 'blk_logo',
          text: productSnapshot?.brand || 'BRAND LOGO',
          confidence: 0.99,
          box: { x: 28, y: 15, w: 44, h: 22 },
          blockType: 'brand_logo',
          fieldKey: 'brand_logo',
          value: productSnapshot?.brand || 'Brand Logo'
        },
        {
          id: 'blk_front_name',
          text: productSnapshot?.name || 'PACKAGED COMMODITY',
          confidence: 0.96,
          box: { x: 15, y: 45, w: 70, h: 15 },
          blockType: 'product_title'
        },
        {
          id: 'blk_front_qty',
          text: `NET: ${productSnapshot?.netQuantity || '10 N'}`,
          confidence: 0.91,
          box: { x: 32, y: 75, w: 36, h: 8 },
          blockType: 'statutory_declaration',
          fieldKey: 'net_quantity'
        }
      ];
    }

    return {
      provider: this.name,
      providerVersion: this.version,
      status: 'success',
      blocks,
      durationMs: Date.now() - startTime
    };
  }
}

export function getOcrAdapter(mode = 'auto') {
  if (mode === 'demo' || mode === 'demo_fixture') {
    return new DeterministicMockAdapter();
  }
  if ((mode === 'cloud_vision' || mode === 'cloud_vision_fallback') && process.env.GOOGLE_VISION_API_KEY) {
    return new GoogleCloudVisionAdapter(process.env.GOOGLE_VISION_API_KEY);
  }
  return new PythonPaddleOcrAdapter(process.env.VISION_SERVICE_URL || 'http://127.0.0.1:8000');
}
