import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { db } from '../services/dbService.js';
import { ingestStatutoryPdf, retrieveRelevantProvisions, proposeRulesFromDocument } from '../services/knowledgeService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const KNOWLEDGE_DIR = path.join(__dirname, '..', 'uploads', 'knowledge');

if (!fs.existsSync(KNOWLEDGE_DIR)) {
  fs.mkdirSync(KNOWLEDGE_DIR, { recursive: true });
}

const router = express.Router();

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, KNOWLEDGE_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeName = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, '_');
    cb(null, `${safeName}_${Date.now()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.pdf') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF statutory documents are supported for regulatory knowledge upload.'));
    }
  }
});

// GET /api/knowledge/documents
router.get('/documents', async (req, res) => {
  try {
    const docs = await db.getKnowledgeDocs();
    res.json({ success: true, data: docs, total: docs.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/knowledge/documents/:docId
router.get('/documents/:docId', async (req, res) => {
  try {
    const doc = await db.getKnowledgeDocById(req.params.docId);
    if (!doc) {
      return res.status(404).json({ success: false, error: 'Regulatory document not found' });
    }
    res.json({ success: true, data: doc });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/knowledge/documents
router.post('/documents', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Please upload a PDF file.' });
    }

    const docId = 'doc_' + Math.random().toString(36).substring(2, 9);
    const title = (req.body.title || path.basename(req.file.originalname, '.pdf').replace(/[_-]+/g, ' ')).trim();
    const status = req.body.status === 'proposed_update' ? 'proposed_update' : 'reference_indexed';

    let ingested = null;
    try {
      ingested = await ingestStatutoryPdf({
        docId,
        title,
        filePath: req.file.path
      });
    } catch (err) {
      // Remove orphan file if Python PDF extractor is offline or file invalid
      if (fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      return res.status(503).json({
        success: false,
        error: `Unable to index regulatory PDF (${err.message}). Ensure Python intelligence service is running.`
      });
    }

    const created = await db.createKnowledgeDoc({
      docId,
      title: ingested.title || title,
      originalFilename: req.file.originalname,
      storedPath: `/uploads/knowledge/${req.file.filename}`,
      sizeBytes: req.file.size,
      pageCount: ingested.pageCount || 0,
      chunkCount: ingested.chunkCount || 0,
      status,
      chunks: ingested.chunks || []
    });

    await db.logAuditEvent({
      inspectionId: null,
      actor: { name: 'Regulatory Knowledge Admin', role: 'Compliance Reviewer' },
      action: 'REGULATORY_DOC_INDEXED',
      metadata: { docId, title: created.title, pageCount: created.pageCount, chunkCount: created.chunkCount, status }
    });

    res.status(201).json({ success: true, data: created });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/knowledge/documents/:docId/propose-rules
router.post('/documents/:docId/propose-rules', async (req, res) => {
  try {
    const doc = await db.getKnowledgeDocById(req.params.docId);
    if (!doc) {
      return res.status(404).json({ success: false, error: 'Regulatory document not found' });
    }
    const maxDrafts = Math.min(20, Math.max(1, Number(req.body?.limit || 8)));
    const proposals = proposeRulesFromDocument(doc, maxDrafts);
    res.json({ success: true, data: proposals, total: proposals.length, docTitle: doc.title });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/knowledge/search
router.post('/search', async (req, res) => {
  try {
    const { query, topK = 5 } = req.body || {};
    if (!query || !String(query).trim()) {
      return res.status(400).json({ success: false, error: 'Search query is required.' });
    }
    const hits = await retrieveRelevantProvisions(String(query), Number(topK) || 5);
    res.json({ success: true, data: hits, total: hits.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/knowledge/documents/:docId
router.delete('/documents/:docId', async (req, res) => {
  try {
    const removed = await db.deleteKnowledgeDoc(req.params.docId);
    if (!removed) {
      return res.status(404).json({ success: false, error: 'Regulatory document not found' });
    }
    if (removed.storedPath?.startsWith('/uploads/knowledge/')) {
      const diskPath = path.join(KNOWLEDGE_DIR, path.basename(removed.storedPath));
      if (fs.existsSync(diskPath)) {
        fs.unlinkSync(diskPath);
      }
    }
    await db.logAuditEvent({
      inspectionId: null,
      actor: { name: 'Regulatory Knowledge Admin', role: 'Compliance Reviewer' },
      action: 'REGULATORY_DOC_REMOVED',
      metadata: { docId: req.params.docId, title: removed.title }
    });
    res.json({ success: true, data: { docId: req.params.docId } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
