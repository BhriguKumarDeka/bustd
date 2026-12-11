import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { db } from '../services/dbService.js';
import {
  getOcrAdapter,
  PythonPaddleOcrAdapter,
  GoogleCloudVisionAdapter,
  DeterministicMockAdapter
} from '../services/ocrAdapter.js';
import { evaluateRules } from '../services/ruleEngine.js';
import { generateInspectionPdf } from '../services/pdfService.js';
import { inspectAssetFile } from '../services/imageInspector.js';
import { reconcileDeclarations } from '../services/reconciliationService.js';
import { retrieveRelevantProvisions } from '../services/knowledgeService.js';
import { enrichFindingsExplanations } from '../services/explanationService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');
const PROTECTED_PRESET_FILES = new Set(['pen_pdp_front.svg', 'pen_info_back.svg']);

function toPositiveNumberOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function normalizePackageMetadata(input = {}, packFormatFallback = 'Tuck-End Carton', product = null) {
  const rawDims = input.dimensions || {};
  const unit = rawDims.unit === 'cm' ? 'cm' : 'mm';
  const width = toPositiveNumberOrNull(rawDims.width);
  const height = toPositiveNumberOrNull(rawDims.height);
  const depth = toPositiveNumberOrNull(rawDims.depth);
  const pdpWidth = toPositiveNumberOrNull(rawDims.pdpWidth);
  const pdpHeight = toPositiveNumberOrNull(rawDims.pdpHeight);

  let pdpAreaSqCm = toPositiveNumberOrNull(rawDims.pdpAreaSqCm);
  if (pdpAreaSqCm === null && pdpWidth !== null && pdpHeight !== null) {
    const rawArea = pdpWidth * pdpHeight;
    pdpAreaSqCm = Number((unit === 'mm' ? rawArea / 100 : rawArea).toFixed(2));
  }

  const hasMeasurement = [width, height, depth, pdpWidth, pdpHeight, pdpAreaSqCm].some(v => v !== null);

  return {
    productName: (input.productName ?? product?.name ?? '').trim(),
    brand: (input.brand ?? product?.brand ?? '').trim(),
    packFormat: input.packFormat || packFormatFallback || 'Tuck-End Carton',
    packageShape: input.packageShape || 'rectangular_carton',
    productCategory: input.productCategory || product?.category || 'general_packaged_commodity',
    material: (input.material || '').trim(),
    orientation: input.orientation || 'portrait',
    dimensions: {
      width,
      height,
      depth,
      unit,
      pdpWidth,
      pdpHeight,
      pdpAreaSqCm,
      measurementSource: hasMeasurement ? (rawDims.measurementSource || 'user_input') : 'unprovided',
      measurementConfidence: hasMeasurement ? (Number(rawDims.measurementConfidence) || 1) : 0
    }
  };
}

const router = express.Router();

// Multer storage configuration
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeName = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, '_');
    cb(null, `${safeName}_${Date.now()}${ext}`);
  }
});

const fileFilter = (req, file, cb) => {
  const allowed = ['.png', '.jpg', '.jpeg', '.webp', '.pdf', '.svg'];
  const ext = path.extname(file.originalname).toLowerCase();
  if (allowed.includes(ext)) {
    cb(null, true);
  } else {
    cb(new Error(`Unsupported file type: ${ext}. Please upload PNG, JPG, JPEG, WEBP, SVG or PDF files.`));
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 25 * 1024 * 1024 } // 25MB cap
});

// GET /api/inspections
router.get('/', async (req, res) => {
  try {
    const { search, status, decision } = req.query;
    const list = await db.getInspections({ search, status, decision });
    res.json({ success: true, data: list, total: list.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/inspections/:id
router.get('/:id', async (req, res) => {
  try {
    const inspection = await db.getInspectionById(req.params.id);
    if (!inspection) {
      return res.status(404).json({ success: false, error: 'Inspection not found' });
    }
    res.json({ success: true, data: inspection });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/inspections
router.post('/', async (req, res) => {
  try {
    const { productId, samplePreset, packFormat, packageMetadata } = req.body;
    let product = null;

    if (productId) {
      product = await db.getProductById(productId);
      if (!product) {
        return res.status(404).json({ success: false, error: `Selected product "${productId}" was not found.` });
      }
    }

    const inspectionMode = product ? 'master_matched' : 'statutory_only';
    const resolvedPackFormat = packageMetadata?.packFormat || packFormat || 'Tuck-End Carton';
    const normalizedPackageMeta = normalizePackageMetadata(packageMetadata, resolvedPackFormat, product);

    let initialAssets = [];
    // Attach seeded pen assets only when explicitly requested via samplePreset (or seeded pen SKU)
    if (samplePreset === 'pen' || product?.sku?.includes('REY')) {
      const frontPath = path.join(UPLOADS_DIR, 'pen_pdp_front.svg');
      const backPath = path.join(UPLOADS_DIR, 'pen_info_back.svg');
      const frontInfo = fs.existsSync(frontPath)
        ? inspectAssetFile(frontPath, 'image/svg+xml')
        : { sizeBytes: 4210, dimensions: { width: 600, height: 900 }, qualityPrecheck: { sharpness: null, glare: null, resolutionOk: true, measurementSource: 'seeded_fixture', status: 'ready_for_ocr' } };
      const backInfo = fs.existsSync(backPath)
        ? inspectAssetFile(backPath, 'image/svg+xml')
        : { sizeBytes: 7850, dimensions: { width: 600, height: 900 }, qualityPrecheck: { sharpness: null, glare: null, resolutionOk: true, status: 'ready_for_ocr', measurementSource: 'seeded_fixture' } };

      initialAssets = [
        {
          assetId: 'asset_' + Math.random().toString(36).substring(2, 8),
          panel: 'front',
          originalFilename: 'reynolds_045_pdp_front.svg',
          storedPath: '/uploads/pen_pdp_front.svg',
          mimeType: 'image/svg+xml',
          ...frontInfo
        },
        {
          assetId: 'asset_' + Math.random().toString(36).substring(2, 8),
          panel: 'back',
          originalFilename: 'reynolds_045_info_back.svg',
          storedPath: '/uploads/pen_info_back.svg',
          mimeType: 'image/svg+xml',
          ...backInfo
        }
      ];
    }

    const inspection = await db.createInspection({
      productId: product ? product.id : null,
      productSnapshot: product || null,
      inspectionMode,
      processingMode: 'demo_fixture',
      packFormat: resolvedPackFormat,
      packageMetadata: normalizedPackageMeta,
      status: initialAssets.length > 0 ? 'uploaded' : 'created',
      assets: initialAssets,
      inspector: {
        name: 'Senior Packaging QA Inspector',
        role: 'Reviewer',
        email: 'qa.lead@bustd.internal'
      }
    });

    await db.logAuditEvent({
      inspectionId: inspection.id,
      actor: inspection.inspector,
      action: 'INSPECTION_CREATED',
      metadata: {
        inspectionNumber: inspection.inspectionNumber,
        inspectionMode,
        productSku: product?.sku || null,
        packFormat: inspection.packFormat
      }
    });

    res.status(201).json({ success: true, data: inspection });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/inspections/:id (Update optional product master or package metadata/dimensions before scan)
router.patch('/:id', async (req, res) => {
  try {
    const existing = await db.getInspectionById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Inspection not found' });
    }

    const updates = {};
    let product = existing.productSnapshot || null;

    if (Object.prototype.hasOwnProperty.call(req.body, 'productId')) {
      if (req.body.productId) {
        product = await db.getProductById(req.body.productId);
        if (!product) {
          return res.status(404).json({ success: false, error: `Selected product "${req.body.productId}" was not found.` });
        }
        updates.productId = product.id;
        updates.productSnapshot = product;
        updates.inspectionMode = 'master_matched';
      } else {
        product = null;
        updates.productId = null;
        updates.productSnapshot = null;
        updates.inspectionMode = 'statutory_only';
      }
    }

    const nextPackFormat = req.body.packageMetadata?.packFormat || req.body.packFormat || existing.packFormat;
    if (req.body.packFormat !== undefined) {
      updates.packFormat = nextPackFormat;
    }
    if (req.body.packageMetadata !== undefined || req.body.packFormat !== undefined) {
      updates.packageMetadata = normalizePackageMetadata(
        { ...(existing.packageMetadata || {}), ...(req.body.packageMetadata || {}) },
        nextPackFormat,
        product
      );
      updates.packFormat = updates.packageMetadata.packFormat;
    }

    const updated = await db.updateInspection(existing.id, updates);
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/inspections/:id/preset (Attach seeded pen dieline assets to active inspection)
router.post('/:id/preset', async (req, res) => {
  try {
    const inspection = await db.getInspectionById(req.params.id);
    if (!inspection) {
      return res.status(404).json({ success: false, error: 'Inspection not found' });
    }

    const sampleAssets = [
      {
        assetId: 'asset_' + Math.random().toString(36).substring(2, 9),
        panel: 'front',
        panelType: 'front',
        originalFilename: 'reynolds_045_pdp_front.svg',
        storedPath: '/uploads/pen_pdp_front.svg',
        mimeType: 'image/svg+xml',
        sizeBytes: 3202,
        dimensions: { width: 600, height: 900 },
        qualityPrecheck: { sharpness: 94, glare: 8, resolutionOk: true, status: 'passed' }
      },
      {
        assetId: 'asset_' + Math.random().toString(36).substring(2, 9),
        panel: 'back',
        panelType: 'back',
        originalFilename: 'reynolds_045_info_back.svg',
        storedPath: '/uploads/pen_info_back.svg',
        mimeType: 'image/svg+xml',
        sizeBytes: 6944,
        dimensions: { width: 600, height: 900 },
        qualityPrecheck: { sharpness: 89, glare: 14, resolutionOk: true, status: 'passed' }
      }
    ];

    const updated = await db.updateInspection(inspection.id, {
      assets: sampleAssets,
      status: 'uploaded',
      packFormat: req.body.packFormat || inspection.packFormat || 'Tuck-End Carton'
    });

    await db.logAuditEvent({
      inspectionId: inspection.id,
      actor: inspection.inspector,
      action: 'PRESET_ASSETS_LOADED',
      metadata: { preset: 'pen_dielines', count: sampleAssets.length }
    });

    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/inspections/:id/assets (Upload packaging images / dielines)
router.post('/:id/assets', upload.array('files', 10), async (req, res) => {
  try {
    const inspection = await db.getInspectionById(req.params.id);
    if (!inspection) {
      return res.status(404).json({ success: false, error: 'Inspection not found' });
    }

    const files = req.files || [];
    if (files.length === 0) {
      return res.status(400).json({ success: false, error: 'No files uploaded.' });
    }

    const requestedPanel = req.body.panel;
    let perFilePanels = null;
    if (req.body.panels) {
      try {
        perFilePanels = Array.isArray(req.body.panels) ? req.body.panels : JSON.parse(req.body.panels);
      } catch {
        perFilePanels = null;
      }
    }

    const pythonVision = new PythonPaddleOcrAdapter();
    const newAssets = await Promise.all(
      files.map(async (file, idx) => {
        let assignedPanel = requestedPanel;
        if (Array.isArray(perFilePanels) && perFilePanels[idx]) {
          assignedPanel = perFilePanels[idx];
        } else if (!assignedPanel || assignedPanel === 'auto') {
          if (idx === 0) assignedPanel = 'front';
          else if (idx === 1) assignedPanel = 'back';
          else assignedPanel = 'side';
        }

        const assetId = 'asset_' + Math.random().toString(36).substring(2, 9);
        const fileInfo = inspectAssetFile(file.path, file.mimetype);
        let dimensions = fileInfo.dimensions;
        let qualityPrecheck = fileInfo.qualityPrecheck;

        // If Python Vision service is online, compute real OpenCV blur/glare/contrast metrics
        try {
          const pre = await pythonVision.precheck({
            imageRef: file.path,
            assetId,
            timeoutMs: 8000
          });
          if (pre?.image_metrics) {
            const m = pre.image_metrics;
            dimensions = {
              width: m.width_px ?? dimensions.width,
              height: m.height_px ?? dimensions.height
            };
            qualityPrecheck = {
              sharpness: m.sharpness_score ?? null,
              glare: m.glare_score ?? null,
              contrastRatio: m.contrast_ratio_estimate ?? null,
              resolutionOk: Boolean(m.resolution_ok),
              measurementSource: 'python_opencv',
              status: m.status || 'passed'
            };
          }
        } catch {
          // Keep Node header metrics cleanly if Python service is offline during upload
        }

        return {
          assetId,
          panel: assignedPanel,
          originalFilename: file.originalname,
          storedPath: `/uploads/${file.filename}`,
          mimeType: file.mimetype,
          sizeBytes: fileInfo.sizeBytes || file.size,
          dimensions,
          qualityPrecheck
        };
      })
    );

    const updatedAssets = [...(inspection.assets || []), ...newAssets];
    const updated = await db.updateInspection(inspection.id, {
      assets: updatedAssets,
      status: 'uploaded'
    });

    await db.logAuditEvent({
      inspectionId: inspection.id,
      actor: inspection.inspector,
      action: 'ASSETS_UPLOADED',
      metadata: { count: newAssets.length, filenames: newAssets.map(a => a.originalFilename) }
    });

    res.status(201).json({ success: true, data: updated, addedAssets: newAssets });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/inspections/:id/assets/:assetId (Remove asset)
router.delete('/:id/assets/:assetId', async (req, res) => {
  try {
    const inspection = await db.getInspectionById(req.params.id);
    if (!inspection) {
      return res.status(404).json({ success: false, error: 'Inspection not found' });
    }

    const targetAsset = (inspection.assets || []).find(a => a.assetId === req.params.assetId);
    const updatedAssets = (inspection.assets || []).filter(a => a.assetId !== req.params.assetId);

    if (targetAsset?.storedPath?.startsWith('/uploads/')) {
      const filename = path.basename(targetAsset.storedPath);
      if (!PROTECTED_PRESET_FILES.has(filename)) {
        const diskPath = path.join(UPLOADS_DIR, filename);
        if (fs.existsSync(diskPath)) {
          fs.unlinkSync(diskPath);
        }
      }
    }

    const updated = await db.updateInspection(inspection.id, {
      assets: updatedAssets,
      status: updatedAssets.length === 0 ? 'created' : inspection.status
    });

    await db.logAuditEvent({
      inspectionId: inspection.id,
      actor: inspection.inspector,
      action: 'ASSET_REMOVED',
      metadata: { assetId: req.params.assetId }
    });

    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/inspections/:id/analyze (Execute real analysis pipeline: OCR -> Mapping -> Rules)
router.post('/:id/analyze', async (req, res) => {
  try {
    const inspection = await db.getInspectionById(req.params.id);
    if (!inspection) {
      return res.status(404).json({ success: false, error: 'Inspection not found' });
    }

    if (!inspection.assets || inspection.assets.length === 0) {
      return res.status(400).json({ success: false, error: 'Cannot run inspection without packaging artwork. Please upload artwork files first.' });
    }

    const requestedMode = req.body?.mode || 'auto'; // 'auto' | 'live' | 'cloud_vision' | 'demo'
    const onlySeededPresets = inspection.assets.every(a =>
      PROTECTED_PRESET_FILES.has(path.basename(a.storedPath || ''))
    );

    let ocrAdapter = null;
    let processingMode = 'live_paddleocr';

    if (requestedMode === 'demo' || (requestedMode === 'auto' && onlySeededPresets)) {
      ocrAdapter = new DeterministicMockAdapter();
      processingMode = 'demo_fixture';
    } else if (requestedMode === 'cloud_vision') {
      if (!process.env.GOOGLE_VISION_API_KEY) {
        return res.status(400).json({
          success: false,
          error: 'Cloud Vision mode requested, but GOOGLE_VISION_API_KEY is not configured.'
        });
      }
      ocrAdapter = new GoogleCloudVisionAdapter(process.env.GOOGLE_VISION_API_KEY);
      processingMode = 'cloud_vision_fallback';
    } else {
      const paddleAdapter = getOcrAdapter('live');
      const health = await paddleAdapter.checkHealth(2000);
      if (health.healthy) {
        ocrAdapter = paddleAdapter;
        processingMode = 'live_paddleocr';
      } else if (requestedMode === 'auto' && process.env.GOOGLE_VISION_API_KEY) {
        ocrAdapter = new GoogleCloudVisionAdapter(process.env.GOOGLE_VISION_API_KEY);
        processingMode = 'cloud_vision_fallback';
        await db.logAuditEvent({
          inspectionId: inspection.id,
          actor: { name: 'OCR Orchestrator', role: 'System' },
          action: 'OCR_FALLBACK_TRIGGERED',
          metadata: { from: 'paddleocr', to: 'google_cloud_vision', reason: health.error || 'Python service offline' }
        });
      } else {
        return res.status(503).json({
          success: false,
          error: `Local Python Vision Service (${paddleAdapter.baseUrl}) is offline. Start the intelligence service or explicitly choose Demo Mode.`,
          code: 'VISION_SERVICE_UNAVAILABLE'
        });
      }
    }

    await db.updateInspection(inspection.id, { status: 'processing' });

    const activeRules = await db.getRules();
    const ocrResults = [];
    const updatedAssets = [...inspection.assets];

    // Sequential per-panel inference to keep peak RAM safe on 16 GB laptops
    for (let i = 0; i < updatedAssets.length; i++) {
      const asset = updatedAssets[i];
      const ocrRes = await ocrAdapter.recognize({
        inspectionId: inspection.id,
        assetId: asset.assetId,
        imageRef: asset.storedPath,
        imageMimeType: asset.mimeType,
        productSnapshot: inspection.productSnapshot,
        panel: asset.panel,
        requestId: `req_${inspection.id}_${asset.assetId}`
      });

      if (ocrRes.imageMetrics) {
        const m = ocrRes.imageMetrics;
        updatedAssets[i] = {
          ...asset,
          dimensions: {
            width: m.width_px ?? asset.dimensions?.width ?? null,
            height: m.height_px ?? asset.dimensions?.height ?? null
          },
          qualityPrecheck: {
            sharpness: m.sharpness_score ?? asset.qualityPrecheck?.sharpness ?? null,
            glare: m.glare_score ?? asset.qualityPrecheck?.glare ?? null,
            contrastRatio: m.contrast_ratio_estimate ?? asset.qualityPrecheck?.contrastRatio ?? null,
            resolutionOk: m.resolution_ok ?? asset.qualityPrecheck?.resolutionOk ?? true,
            measurementSource: ocrRes.provider === 'paddleocr' ? 'python_opencv' : asset.qualityPrecheck?.measurementSource || 'ocr_provider',
            status: m.status || asset.qualityPrecheck?.status || 'passed'
          }
        };
      }

      ocrResults.push({
        assetId: asset.assetId,
        panel: asset.panel,
        provider: ocrRes.provider,
        providerVersion: ocrRes.providerVersion,
        imageMetrics: ocrRes.imageMetrics || null,
        durationMs: ocrRes.durationMs,
        blocks: ocrRes.blocks || []
      });
    }

    // M2: Extract canonical declarations & reconcile across all uploaded panels
    const reconciliation = await reconcileDeclarations({
      ocrResults,
      processingMode,
      useLlmFallback: req.body?.useLlmFallback !== false
    });
    const extractedFields = reconciliation.extractedFields || {};

    const evaluation = evaluateRules({
      productSnapshot: inspection.productSnapshot,
      packageMetadata: inspection.packageMetadata || {},
      inspectionMode: inspection.inspectionMode || (inspection.productSnapshot ? 'master_matched' : 'statutory_only'),
      extractedFields,
      activeRules,
      assets: updatedAssets,
      ocrResults
    });

    // Retrieve relevant clauses from any uploaded supplementary statutory PDFs
    const provisionQuery = [
      inspection.packageMetadata?.productCategory || '',
      ...evaluation.findings
        .filter(f => f.status !== 'not_applicable')
        .map(f => `${f.title} ${f.statutoryCitation || ''}`)
    ]
      .join(' ')
      .slice(0, 600);
    const retrievedProvisions = await retrieveRelevantProvisions(provisionQuery, 4).catch(() => []);

    // Optional Groq explanation enrichment strictly grounded in deterministic findings
    let llmExplanationStatus = { used: false, reason: 'Skipped in demo mode' };
    if (processingMode !== 'demo_fixture' && req.body?.useLlmFallback !== false) {
      llmExplanationStatus = await enrichFindingsExplanations({
        findings: evaluation.findings,
        retrievedProvisions,
        enabled: true
      }).catch(err => ({ used: false, reason: err.message }));
    }

    const updated = await db.updateInspection(inspection.id, {
      status: 'reviewed',
      assets: updatedAssets,
      ocrProvider: ocrAdapter.name,
      processingMode,
      ocrResults,
      extractedFields,
      reconciliationSummary: reconciliation.reconciliationSummary || {},
      llmStatus: {
        extraction: reconciliation.llmStatus || {},
        explanation: llmExplanationStatus
      },
      retrievedProvisions,
      findings: evaluation.findings,
      summary: evaluation.summary
    });

    await db.logAuditEvent({
      inspectionId: inspection.id,
      actor: { name: 'Deterministic Rule Engine', role: 'System' },
      action: 'ANALYSIS_COMPLETED',
      metadata: {
        processingMode,
        ocrProvider: ocrAdapter.name,
        totalRules: evaluation.summary.totalChecks,
        issues: evaluation.summary.potentialIssues,
        reviewRequired: evaluation.summary.reviewRequired
      }
    });

    res.json({
      success: true,
      data: updated,
      fieldComparisons: evaluation.fieldComparisons
    });
  } catch (err) {
    await db.updateInspection(req.params.id, { status: 'uploaded' }).catch(() => {});
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/inspections/:id/findings/:findingId/review (Reviewer actions: confirm, dismiss, defer)
router.patch('/:id/findings/:findingId/review', async (req, res) => {
  try {
    const { action, dismissReason, notes } = req.body;
    const inspection = await db.getInspectionById(req.params.id);
    if (!inspection) {
      return res.status(404).json({ success: false, error: 'Inspection not found' });
    }

    const findingIdx = (inspection.findings || []).findIndex(f => f.findingId === req.params.findingId);
    if (findingIdx === -1) {
      return res.status(404).json({ success: false, error: 'Finding not found' });
    }

    if (!['confirmed', 'dismissed', 'deferred', 'pending'].includes(action)) {
      return res.status(400).json({ success: false, error: 'Invalid action. Must be confirmed, dismissed, deferred, or pending.' });
    }

    // Requirement: Dismissing a finding requires a reason
    if (action === 'dismissed' && (!dismissReason || dismissReason.trim().length === 0)) {
      return res.status(400).json({
        success: false,
        error: 'A specific reviewer reason is strictly required when dismissing a finding.'
      });
    }

    const findings = [...inspection.findings];
    const targetFinding = { ...findings[findingIdx] };

    // Record human disposition separately from machine finding
    targetFinding.reviewDisposition = action;
    targetFinding.dismissReason = action === 'dismissed' ? dismissReason.trim() : '';
    targetFinding.reviewerNotes = notes ? notes.trim() : targetFinding.reviewerNotes || '';
    targetFinding.reviewedAt = new Date().toISOString();
    targetFinding.reviewedBy = inspection.inspector?.name || 'Senior QA Inspector';

    findings[findingIdx] = targetFinding;

    // Recalculate summary disposition counts
    const confirmed = findings.filter(f => f.reviewDisposition === 'confirmed').length;
    const dismissed = findings.filter(f => f.reviewDisposition === 'dismissed').length;
    const deferred = findings.filter(f => f.reviewDisposition === 'deferred').length;
    const pending = findings.filter(f => !f.reviewDisposition || f.reviewDisposition === 'pending').length;

    const summary = {
      ...(inspection.summary || {}),
      dispositionSummary: { confirmed, dismissed, deferred, pending }
    };

    const updated = await db.updateInspection(inspection.id, {
      findings,
      summary
    });

    await db.logAuditEvent({
      inspectionId: inspection.id,
      actor: inspection.inspector,
      action: `FINDING_${action.toUpperCase()}`,
      metadata: {
        findingId: targetFinding.findingId,
        ruleId: targetFinding.ruleId,
        action,
        reason: targetFinding.dismissReason,
        notes: targetFinding.reviewerNotes
      }
    });

    res.json({ success: true, data: updated, updatedFinding: targetFinding });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/inspections/:id/fields/:fieldKey/correct (Field correction)
router.patch('/:id/fields/:fieldKey/correct', async (req, res) => {
  try {
    const { correctedValue, status } = req.body;
    const inspection = await db.getInspectionById(req.params.id);
    if (!inspection) {
      return res.status(404).json({ success: false, error: 'Inspection not found' });
    }

    const fieldKey = req.params.fieldKey;
    const extractedFields = { ...(inspection.extractedFields || {}) };
    const currentField = extractedFields[fieldKey] || { rawText: '' };

    extractedFields[fieldKey] = {
      ...currentField,
      rawText: correctedValue !== undefined ? correctedValue : currentField.rawText,
      status: status || 'corrected',
      reviewerCorrection: {
        originalText: currentField.rawText,
        correctedValue,
        correctedBy: inspection.inspector?.name || 'Senior QA Inspector',
        correctedAt: new Date().toISOString()
      }
    };

    const updated = await db.updateInspection(inspection.id, { extractedFields });

    await db.logAuditEvent({
      inspectionId: inspection.id,
      actor: inspection.inspector,
      action: 'FIELD_CORRECTED',
      metadata: { fieldKey, original: currentField.rawText, corrected: correctedValue }
    });

    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/inspections/:id/finalize (Record final decision)
router.post('/:id/finalize', async (req, res) => {
  try {
    const { decision, notes } = req.body;
    const inspection = await db.getInspectionById(req.params.id);
    if (!inspection) {
      return res.status(404).json({ success: false, error: 'Inspection not found' });
    }

    if (!['approved', 'returned_for_revision', 'approved_with_exceptions'].includes(decision)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid decision. Must be approved, returned_for_revision, or approved_with_exceptions.'
      });
    }

    const updated = await db.updateInspection(inspection.id, {
      status: 'finalized',
      finalDecision: decision,
      finalDecisionNotes: notes || '',
      finalDecisionAt: new Date().toISOString()
    });

    await db.logAuditEvent({
      inspectionId: inspection.id,
      actor: inspection.inspector,
      action: 'INSPECTION_FINALIZED',
      metadata: { decision, notes }
    });

    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/inspections/:id/assets/:assetId/preview (Render PNG preview for PDF/WEBP/image panels)
router.get('/:id/assets/:assetId/preview', async (req, res) => {
  try {
    const inspection = await db.getInspectionById(req.params.id);
    if (!inspection) {
      return res.status(404).json({ success: false, error: 'Inspection not found' });
    }
    const asset = (inspection.assets || []).find(a => a.assetId === req.params.assetId);
    if (!asset) {
      return res.status(404).json({ success: false, error: 'Asset not found' });
    }
    const diskPath = asset.storedPath?.startsWith('/uploads/')
      ? path.join(UPLOADS_DIR, path.basename(asset.storedPath))
      : path.resolve(asset.storedPath || '');

    if (!fs.existsSync(diskPath)) {
      return res.status(404).json({ success: false, error: 'Asset file missing on disk' });
    }

    const ext = path.extname(diskPath).toLowerCase();
    if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.svg' || ext === '.webp') {
      return res.sendFile(diskPath);
    }

    // Rasterize PDF via Python vision service
    const visionUrl = (process.env.VISION_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
    const pyRes = await fetch(`${visionUrl}/v1/vision/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file_path: diskPath, max_edge: 1400 })
    });
    if (!pyRes.ok) {
      return res.status(503).json({ success: false, error: 'Preview render requires Python vision service for PDF files.' });
    }
    const buf = Buffer.from(await pyRes.arrayBuffer());
    res.setHeader('Content-Type', 'image/png');
    res.send(buf);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/inspections/:id/report (Download PDF or get JSON report)
router.get('/:id/report', async (req, res) => {
  try {
    const inspection = await db.getInspectionById(req.params.id);
    if (!inspection) {
      return res.status(404).json({ success: false, error: 'Inspection not found' });
    }

    const format = req.query.format || 'json';

    if (format === 'pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="BUSTD_Inspection_${inspection.inspectionNumber}.pdf"`);

      await db.logAuditEvent({
        inspectionId: inspection.id,
        actor: inspection.inspector,
        action: 'REPORT_DOWNLOADED_PDF',
        metadata: { format: 'pdf', inspectionNumber: inspection.inspectionNumber }
      });

      await generateInspectionPdf(inspection, res);
      return;
    }

    // Default JSON report
    res.json({
      success: true,
      report: {
        inspectionNumber: inspection.inspectionNumber,
        generatedAt: new Date().toISOString(),
        product: inspection.productSnapshot,
        status: inspection.status,
        finalDecision: inspection.finalDecision,
        finalDecisionNotes: inspection.finalDecisionNotes,
        summary: inspection.summary,
        findings: inspection.findings,
        extractedFields: inspection.extractedFields,
        disclaimer: 'This document is an AI-assisted preliminary screening inspection report produced by BUSTD for pre-production packaging QA evaluation. It is NOT an official legal certificate or government enforcement decision.'
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
