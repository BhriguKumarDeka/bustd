import express from 'express';
import { db } from '../services/dbService.js';
import { evaluateCustomModularRule } from '../services/ruleEngine.js';

const router = express.Router();

const VALID_PILLARS = new Set(['legal_metrology', 'product_master', 'brand_identity', 'visual_legibility']);
const VALID_EVALUATORS = new Set(['keyword_presence', 'regex_match', 'prohibited_phrase', 'field_master_parity', 'numeric_range']);

function sanitizeRuleConfig(raw = {}, validationType = 'keyword_presence', field = 'all_text') {
  const evaluatorType = VALID_EVALUATORS.has(raw.evaluatorType)
    ? raw.evaluatorType
    : VALID_EVALUATORS.has(validationType)
    ? validationType
    : 'keyword_presence';

  const patterns = Array.isArray(raw.patterns)
    ? raw.patterns.map(p => String(p).trim()).filter(Boolean)
    : String(raw.patterns || '')
        .split(',')
        .map(p => p.trim())
        .filter(Boolean);

  return {
    evaluatorType,
    targetField: String(raw.targetField || field || 'all_text').trim(),
    targetPanel: ['all', 'front', 'back', 'side', 'additional'].includes(raw.targetPanel) ? raw.targetPanel : 'all',
    patterns,
    regex: String(raw.regex || '').trim(),
    matchMode: raw.matchMode === 'all' ? 'all' : 'any',
    caseSensitive: Boolean(raw.caseSensitive),
    expectedValue: raw.expectedValue !== undefined && raw.expectedValue !== null ? String(raw.expectedValue).trim() : '',
    minValue: raw.minValue !== undefined && raw.minValue !== '' && raw.minValue !== null ? Number(raw.minValue) : null,
    maxValue: raw.maxValue !== undefined && raw.maxValue !== '' && raw.maxValue !== null ? Number(raw.maxValue) : null,
    missingVerdict: raw.missingVerdict === 'potential_non_compliance' ? 'potential_non_compliance' : 'review_required'
  };
}

// GET /api/rules
router.get('/', async (req, res) => {
  try {
    const rules = await db.getRules();
    res.json({ success: true, data: rules, total: rules.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/rules/test (Dry-run sandbox preview for any modular rule against sample text)
router.post('/test', async (req, res) => {
  try {
    const { rule: rawRule, ruleId, sampleText = '', panel = 'back', confidence = 0.94 } = req.body || {};
    let rule = rawRule;
    if (!rule && ruleId) {
      rule = await db.getRuleById(ruleId);
    }
    if (!rule) {
      return res.status(400).json({ success: false, error: 'Provide either a modular rule draft or existing ruleId.' });
    }

    const lines = String(sampleText || '')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);

    const blocks = lines.map((text, idx) => ({
      text,
      confidence: Number(confidence) || 0.94,
      boundingBox: { x: 10, y: 10 + idx * 12, w: 80, h: 10 }
    }));

    const previewFinding = evaluateCustomModularRule(
      {
        ...rule,
        ruleId: rule.ruleId || 'CUST-PREVIEW',
        name: rule.name || 'Custom Rule Preview',
        ruleConfig: sanitizeRuleConfig(rule.ruleConfig || {}, rule.validationType, rule.field)
      },
      {
        packageMetadata: { productCategory: 'all', packFormat: 'Tuck-End Carton', dimensions: { measurementSource: 'unprovided' } },
        inspectionMode: 'statutory_only',
        assets: [{ assetId: 'asset_sandbox', panel, qualityPrecheck: { status: 'passed' } }],
        ocrResults: [{ assetId: 'asset_sandbox', panel, blocks }]
      }
    );

    res.json({ success: true, data: previewFinding });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/rules/:id
router.get('/:id', async (req, res) => {
  try {
    const rule = await db.getRuleById(req.params.id);
    if (!rule) {
      return res.status(404).json({ success: false, error: 'Rule not found' });
    }
    res.json({ success: true, data: rule });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/rules (Create a new modular customizable compliance rule)
router.post('/', async (req, res) => {
  try {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    const description = String(body.description || '').trim();
    if (!name || !description) {
      return res.status(400).json({ success: false, error: 'Rule name and description are required.' });
    }

    const pillar = VALID_PILLARS.has(body.pillar) ? body.pillar : 'legal_metrology';
    const existingRules = await db.getRules();
    const prefixMap = {
      legal_metrology: 'CUST-LM',
      product_master: 'CUST-MST',
      brand_identity: 'CUST-BR',
      visual_legibility: 'CUST-VIS'
    };

    let ruleId = String(body.ruleId || '').trim().toUpperCase();
    if (!ruleId) {
      const seq = 100 + existingRules.filter(r => r.isCustom).length + 1;
      ruleId = `${prefixMap[pillar] || 'CUST'}-${seq}`;
      while (existingRules.some(r => r.ruleId === ruleId)) {
        ruleId = `${prefixMap[pillar] || 'CUST'}-${Math.floor(200 + Math.random() * 700)}`;
      }
    } else if (existingRules.some(r => r.ruleId === ruleId)) {
      return res.status(409).json({ success: false, error: `Rule ID "${ruleId}" already exists.` });
    }

    const validationType = String(body.validationType || body.ruleConfig?.evaluatorType || 'keyword_presence');
    const field = String(body.field || body.ruleConfig?.targetField || 'custom_declaration').trim();
    const ruleConfig = sanitizeRuleConfig(body.ruleConfig || {}, validationType, field);

    const newRule = await db.createRule({
      ruleId,
      name,
      description,
      pillar,
      field,
      severity: ['critical', 'warning', 'info'].includes(body.severity) ? body.severity : 'warning',
      legalReference: String(body.legalReference || 'Custom Internal / Gazette Addendum').trim(),
      provision: String(body.provision || 'Custom Modular Check').trim(),
      effectiveDate: String(body.effectiveDate || new Date().toISOString().slice(0, 10)),
      sourceDocument: body.sourceDocument || null,
      applicableCategories: Array.isArray(body.applicableCategories) && body.applicableCategories.length
        ? body.applicableCategories
        : ['all'],
      exceptions: Array.isArray(body.exceptions) ? body.exceptions : [],
      minOcrConfidence: Math.min(0.99, Math.max(0.4, Number(body.minOcrConfidence ?? 0.80))),
      requiresPhysicalDimensions: Boolean(body.requiresPhysicalDimensions),
      version: String(body.version || '1.0.0'),
      isCustom: true,
      status: ['enabled', 'disabled', 'draft'].includes(body.status) ? body.status : 'enabled',
      validationType,
      ruleConfig,
      testCasesSummary: String(body.testCasesSummary || `Modular ${ruleConfig.evaluatorType} rule`).trim()
    });

    await db.logAuditEvent({
      inspectionId: null,
      actor: { name: 'Regulatory Rule Admin', role: 'Rule Administrator' },
      action: 'RULE_CREATED',
      metadata: {
        ruleId: newRule.ruleId,
        name: newRule.name,
        evaluatorType: ruleConfig.evaluatorType,
        sourceDocument: newRule.sourceDocument?.title || null
      }
    });

    res.status(201).json({ success: true, data: newRule });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /api/rules/:id (Customize status, thresholds, description, or modular ruleConfig)
router.patch('/:id', async (req, res) => {
  try {
    const body = req.body || {};
    const rule = await db.getRuleById(req.params.id);
    if (!rule) {
      return res.status(404).json({ success: false, error: 'Rule not found' });
    }

    const updates = {};
    if (body.status !== undefined) {
      if (!['enabled', 'disabled', 'draft'].includes(body.status)) {
        return res.status(400).json({ success: false, error: 'Invalid status. Must be enabled, disabled, or draft.' });
      }
      updates.status = body.status;
    }
    if (body.name !== undefined && String(body.name).trim()) updates.name = String(body.name).trim();
    if (body.description !== undefined) updates.description = String(body.description).trim();
    if (body.severity !== undefined && ['critical', 'warning', 'info'].includes(body.severity)) {
      updates.severity = body.severity;
    }
    if (body.pillar !== undefined && VALID_PILLARS.has(body.pillar)) updates.pillar = body.pillar;
    if (body.legalReference !== undefined) updates.legalReference = String(body.legalReference).trim();
    if (body.provision !== undefined) updates.provision = String(body.provision).trim();
    if (body.effectiveDate !== undefined) updates.effectiveDate = String(body.effectiveDate).trim();
    if (body.minOcrConfidence !== undefined) {
      const conf = Number(body.minOcrConfidence);
      if (Number.isFinite(conf)) {
        updates.minOcrConfidence = Math.min(0.99, Math.max(0.4, conf));
      }
    }
    if (body.requiresPhysicalDimensions !== undefined) {
      updates.requiresPhysicalDimensions = Boolean(body.requiresPhysicalDimensions);
    }
    if (Array.isArray(body.applicableCategories)) {
      updates.applicableCategories = body.applicableCategories.length ? body.applicableCategories : ['all'];
    }
    if (Array.isArray(body.exceptions)) {
      updates.exceptions = body.exceptions;
    }
    if (body.validationType !== undefined) {
      updates.validationType = String(body.validationType);
    }
    if (body.ruleConfig !== undefined && body.ruleConfig !== null) {
      updates.ruleConfig = sanitizeRuleConfig(
        body.ruleConfig,
        updates.validationType || rule.validationType,
        body.field || rule.field
      );
    }

    const updated = await db.updateRule(req.params.id, updates);

    await db.logAuditEvent({
      inspectionId: null,
      actor: { name: 'Regulatory Rule Admin', role: 'Rule Administrator' },
      action: body.status !== undefined && Object.keys(updates).length === 1 ? 'RULE_STATUS_CHANGED' : 'RULE_CUSTOMIZED',
      metadata: {
        ruleId: rule.ruleId,
        oldStatus: rule.status,
        newStatus: updates.status || rule.status,
        updatedFields: Object.keys(updates)
      }
    });

    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/rules/:id (Only deletes user-created custom rules; preserves built-in statutory rules)
router.delete('/:id', async (req, res) => {
  try {
    const rule = await db.getRuleById(req.params.id);
    if (!rule) {
      return res.status(404).json({ success: false, error: 'Rule not found' });
    }
    if (!rule.isCustom) {
      return res.status(400).json({
        success: false,
        error: 'Built-in curated Legal Metrology rules cannot be deleted. You can disable or customize thresholds instead.'
      });
    }

    await db.deleteRule(req.params.id);
    await db.logAuditEvent({
      inspectionId: null,
      actor: { name: 'Regulatory Rule Admin', role: 'Rule Administrator' },
      action: 'RULE_DELETED',
      metadata: { ruleId: rule.ruleId, name: rule.name }
    });

    res.json({ success: true, data: { ruleId: rule.ruleId } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
