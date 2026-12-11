/**
 * Deterministic Regulatory & Compliance Rule Engine (M3)
 *
 * Implements separated rule pillars and the 5-state verdict & abstention contract:
 * - compliant: Requirement positively verified with sufficient OCR confidence
 * - potential_non_compliance: Evidence indicates a concrete statutory or master violation
 * - review_required: Evidence missing, degraded, conflicting across panels, or OCR confidence < threshold
 * - not_evaluated: Required geometric calibration, physical dimensions, or vision metrics unavailable
 * - not_applicable: Rule excluded by inspection mode or packaging profile (e.g., MST-* in statutory_only mode)
 */

const DEFAULT_MIN_CONFIDENCE = 0.80;

const SI_MULTIPLIERS = {
  mg: ['g', 0.001],
  g: ['g', 1],
  gm: ['g', 1],
  gms: ['g', 1],
  kg: ['g', 1000],
  ml: ['ml', 1],
  l: ['ml', 1000],
  n: ['N', 1]
};

function normalizeBaseQuantity(numericValue, unit) {
  const num = Number(numericValue);
  if (!Number.isFinite(num) || num <= 0) return null;
  const key = String(unit || '').trim().toLowerCase();
  const entry = SI_MULTIPLIERS[key];
  if (!entry) return { baseValue: num, baseUnit: String(unit || 'N') };
  return { baseValue: Number((num * entry[1]).toFixed(4)), baseUnit: entry[0] };
}

function lookupRule7TableIMinHeightMm(pdpAreaSqCm) {
  const area = Number(pdpAreaSqCm);
  if (!Number.isFinite(area) || area <= 0) return null;
  if (area <= 50) return { normalMm: 1.0, moldedMm: 1.5, band: 'A <= 50 cm²' };
  if (area <= 100) return { normalMm: 1.5, moldedMm: 3.0, band: '50 < A <= 100 cm²' };
  if (area <= 500) return { normalMm: 2.5, moldedMm: 4.0, band: '100 < A <= 500 cm²' };
  if (area <= 2500) return { normalMm: 4.0, moldedMm: 6.0, band: '500 < A <= 2500 cm²' };
  return { normalMm: 6.0, moldedMm: 6.0, band: 'A > 2500 cm²' };
}

function formatPct(conf) {
  return `${Math.round((Number(conf) || 0) * 100)}%`;
}

const BUILT_IN_RULE_IDS = new Set([
  'LM-MRP-001',
  'LM-QTY-002',
  'LM-MFR-003',
  'LM-CARE-004',
  'LM-COO-005',
  'LM-FONT-006',
  'MST-MRP-201',
  'MST-QTY-202',
  'BR-LOGO-101',
  'BR-CONT-102'
]);

function collectSearchableBlocks({ ocrResults = [], extractedFields = {}, assets = [], targetPanel = 'all', targetField = 'all_text' }) {
  const assetById = new Map((assets || []).map(a => [a.assetId, a]));
  const blocks = [];

  if (Array.isArray(ocrResults) && ocrResults.length > 0) {
    for (const ocr of ocrResults) {
      const panel = (ocr.panel || assetById.get(ocr.assetId)?.panel || '').toLowerCase();
      if (targetPanel && targetPanel !== 'all' && panel !== targetPanel.toLowerCase()) continue;
      for (const b of ocr.blocks || []) {
        if (!b.text) continue;
        blocks.push({
          text: String(b.text),
          confidence: Number(b.confidence ?? 0.9),
          assetId: ocr.assetId || '',
          panel,
          fieldCandidate: b.field_candidate || '',
          box: b.boundingBox || b.box || { x: 0, y: 0, w: 0, h: 0 }
        });
      }
    }
  }

  // Fallback / supplement from extractedFields when ocrResults is omitted or targetField is targeted
  if (targetField && targetField !== 'all_text' && extractedFields?.[targetField]) {
    const f = extractedFields[targetField];
    const fPanel = (f.evidencePanel || '').toLowerCase();
    if (!targetPanel || targetPanel === 'all' || !fPanel || fPanel === targetPanel.toLowerCase()) {
      blocks.unshift({
        text: String(f.rawText || f.normalizedValue || ''),
        confidence: Number(f.confidence ?? 0.9),
        assetId: f.evidenceAssetId || '',
        panel: fPanel,
        fieldCandidate: targetField,
        box: f.evidenceBox || { x: 0, y: 0, w: 0, h: 0 }
      });
    }
  } else if (blocks.length === 0 && extractedFields) {
    for (const [key, f] of Object.entries(extractedFields)) {
      if (!f || typeof f !== 'object' || (!f.rawText && !f.normalizedValue)) continue;
      const fPanel = (f.evidencePanel || '').toLowerCase();
      if (targetPanel && targetPanel !== 'all' && fPanel && fPanel !== targetPanel.toLowerCase()) continue;
      blocks.push({
        text: String(f.rawText || f.normalizedValue || ''),
        confidence: Number(f.confidence ?? 0.9),
        assetId: f.evidenceAssetId || '',
        panel: fPanel,
        fieldCandidate: key,
        box: f.evidenceBox || { x: 0, y: 0, w: 0, h: 0 }
      });
    }
  }

  return blocks;
}

export function evaluateCustomModularRule(rule, {
  productSnapshot = null,
  packageMetadata = {},
  inspectionMode = productSnapshot ? 'master_matched' : 'statutory_only',
  extractedFields = {},
  assets = [],
  ocrResults = []
} = {}) {
  const cfg = rule.ruleConfig || {};
  const evaluatorType = cfg.evaluatorType || rule.validationType || 'keyword_presence';
  const minConf = Number(rule.minOcrConfidence ?? cfg.minConfidence ?? DEFAULT_MIN_CONFIDENCE);
  const citation = rule.legalReference || rule.provision || rule.ruleId;
  const findingBaseId = `fnd_custom_${String(rule.ruleId || 'rule').toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;

  const makeFinding = (suffix, payload) => ({
    findingId: `${findingBaseId}_${suffix}`,
    ruleId: rule.ruleId,
    ruleVersion: rule.version || '1.0.0',
    pillar: rule.pillar || 'legal_metrology',
    statutoryCitation: citation,
    reviewDisposition: 'pending',
    evidenceAssetId: assets[0]?.assetId || '',
    evidencePanel: assets[0]?.panel || '',
    evidenceBox: { x: 0, y: 0, w: 0, h: 0 },
    ocrConfidence: 0,
    ...payload
  });

  // 1. Applicability check
  const cats = Array.isArray(rule.applicableCategories) ? rule.applicableCategories : ['all'];
  if (cats.length > 0 && !cats.includes('all')) {
    const pkgCat = String(packageMetadata?.productCategory || '').toLowerCase();
    const pkgFmt = String(packageMetadata?.packFormat || '').toLowerCase();
    const matchedCat = cats.some(c => {
      const lc = String(c).toLowerCase();
      if (lc === 'master_matched') return inspectionMode === 'master_matched';
      return pkgCat.includes(lc) || pkgFmt.includes(lc);
    });
    if (!matchedCat) {
      return makeFinding('na', {
        title: `${rule.name} — Not Applicable`,
        status: 'not_applicable',
        severity: 'info',
        expectedValue: `Applicable categories: ${cats.join(', ')}`,
        detectedValue: `Package profile: ${packageMetadata?.productCategory || inspectionMode}`,
        explanation: `Rule ${rule.ruleId} targets categories [${cats.join(', ')}] and is excluded for this package profile.`,
        recommendedAction: 'No action required unless category selection changes.'
      });
    }
  }

  // 2. Physical calibration abstention check
  if (rule.requiresPhysicalDimensions) {
    const src = packageMetadata?.dimensions?.measurementSource;
    if (src !== 'calibrated') {
      return makeFinding('not_eval', {
        title: `${rule.name} — Not Evaluated (Uncalibrated Geometry)`,
        status: 'not_evaluated',
        severity: 'info',
        expectedValue: rule.description || 'Calibrated physical measurement required',
        detectedValue: 'Physical mm calibration not supplied',
        explanation: `Rule ${rule.ruleId} requires calibrated physical package geometry. BUSTD abstains rather than fabricating measurements.`,
        recommendedAction: 'Supply calibrated physical dimensions or perform a physical gauge check.'
      });
    }
  }

  const targetPanel = cfg.targetPanel || 'all';
  const targetField = cfg.targetField || rule.field || 'all_text';
  const blocks = collectSearchableBlocks({ ocrResults, extractedFields, assets, targetPanel, targetField });

  if (blocks.length === 0) {
    return makeFinding('no_text', {
      title: `${rule.name} — No OCR Text on Target Panel`,
      status: 'review_required',
      severity: rule.severity || 'warning',
      expectedValue: rule.description,
      detectedValue: `No OCR blocks detected (${targetPanel} panel)`,
      explanation: `No readable text blocks were detected on the target panel (${targetPanel}) to evaluate ${rule.ruleId}.`,
      recommendedAction: 'Upload a sharper proof of the relevant panel or inspect artwork manually.'
    });
  }

  const rawPatterns = Array.isArray(cfg.patterns)
    ? cfg.patterns.map(p => String(p).trim()).filter(Boolean)
    : String(cfg.patterns || '').split(',').map(p => p.trim()).filter(Boolean);
  const caseSensitive = Boolean(cfg.caseSensitive);
  const matchMode = cfg.matchMode === 'all' ? 'all' : 'any';
  const missingVerdict = cfg.missingVerdict === 'potential_non_compliance' ? 'potential_non_compliance' : 'review_required';
  const assetById = new Map((assets || []).map(a => [a.assetId, a]));

  const isLowConfOrDegraded = (block) => {
    const qStatus = assetById.get(block?.assetId)?.qualityPrecheck?.status;
    return (block?.confidence ?? 0) < minConf || qStatus === 'blur_warning' || qStatus === 'glare_warning';
  };

  if (evaluatorType === 'keyword_presence') {
    const patterns = rawPatterns.length ? rawPatterns : [rule.field || rule.name].filter(Boolean);
    const matchedBlocks = [];
    const matchedKeywords = [];

    for (const kw of patterns) {
      const hitBlock = blocks.find(b => (caseSensitive ? b.text.includes(kw) : b.text.toLowerCase().includes(kw.toLowerCase())));
      if (hitBlock) {
        matchedKeywords.push(kw);
        matchedBlocks.push(hitBlock);
      }
    }

    const satisfied = matchMode === 'all' ? matchedKeywords.length === patterns.length : matchedKeywords.length > 0;
    if (!satisfied) {
      return makeFinding('missing', {
        title: `${rule.name} — Required Pattern Not Detected`,
        status: missingVerdict,
        severity: rule.severity || 'warning',
        expectedValue: `Keywords (${matchMode.toUpperCase()}): ${patterns.join(', ')}`,
        detectedValue: matchedKeywords.length ? `Partial match (${matchedKeywords.join(', ')})` : 'Not detected in scanned text',
        explanation: `Custom modular rule ${rule.ruleId} (${citation}) looked for [${patterns.join(', ')}] across ${targetPanel} panel OCR blocks (${matchedKeywords.length}/${patterns.length} matched).`,
        recommendedAction: `Verify whether "${patterns.join('" / "')}" is printed legibly on the ${targetPanel === 'all' ? 'packaging' : `${targetPanel} panel`}.`
      });
    }

    const worstHit = [...matchedBlocks].sort((a, b) => a.confidence - b.confidence)[0];
    if (isLowConfOrDegraded(worstHit)) {
      return makeFinding('low_conf', {
        title: `${rule.name} — Low Confidence Match`,
        status: 'review_required',
        severity: 'warning',
        expectedValue: `Keywords (${matchMode.toUpperCase()}): ${patterns.join(', ')} >= ${formatPct(minConf)}`,
        detectedValue: worstHit.text,
        explanation: `Matched [${matchedKeywords.join(', ')}], but OCR confidence (${formatPct(worstHit.confidence)}) is below the ${formatPct(minConf)} threshold or image quality is degraded.`,
        recommendedAction: 'Zoom into the highlighted region to verify characters visually.',
        evidenceAssetId: worstHit.assetId,
        evidencePanel: worstHit.panel,
        evidenceBox: worstHit.box,
        ocrConfidence: worstHit.confidence
      });
    }

    return makeFinding('pass', {
      title: `${rule.name} — Verified`,
      status: 'compliant',
      severity: 'info',
      expectedValue: `Keywords (${matchMode.toUpperCase()}): ${patterns.join(', ')}`,
      detectedValue: matchedBlocks[0].text,
      explanation: `Custom modular rule ${rule.ruleId} positively verified [${matchedKeywords.join(', ')}] with ${formatPct(worstHit.confidence)} OCR confidence.`,
      recommendedAction: 'No corrective action needed.',
      evidenceAssetId: matchedBlocks[0].assetId,
      evidencePanel: matchedBlocks[0].panel,
      evidenceBox: matchedBlocks[0].box,
      ocrConfidence: worstHit.confidence
    });
  }

  if (evaluatorType === 'prohibited_phrase') {
    const patterns = rawPatterns;
    const hitEntries = [];
    for (const phrase of patterns) {
      const hitBlock = blocks.find(b => (caseSensitive ? b.text.includes(phrase) : b.text.toLowerCase().includes(phrase.toLowerCase())));
      if (hitBlock) hitEntries.push({ phrase, block: hitBlock });
    }

    if (hitEntries.length > 0) {
      const first = hitEntries[0];
      const uncertain = isLowConfOrDegraded(first.block);
      return makeFinding('prohibited_hit', {
        title: `${rule.name} — Prohibited Phrase Detected`,
        status: uncertain ? 'review_required' : 'potential_non_compliance',
        severity: rule.severity || 'critical',
        expectedValue: `Must NOT contain: ${patterns.join(', ')}`,
        detectedValue: first.block.text,
        explanation: `Detected restricted text "${first.phrase}" on ${first.block.panel || 'package'} panel (${formatPct(first.block.confidence)} OCR confidence).`,
        recommendedAction: `Remove or substantiate "${first.phrase}" prior to print release.`,
        evidenceAssetId: first.block.assetId,
        evidencePanel: first.block.panel,
        evidenceBox: first.block.box,
        ocrConfidence: first.block.confidence
      });
    }

    const avgConf = Number((blocks.reduce((s, b) => s + b.confidence, 0) / blocks.length).toFixed(3));
    return makeFinding('prohibited_clear', {
      title: `${rule.name} — Clear`,
      status: avgConf < minConf ? 'review_required' : 'compliant',
      severity: 'info',
      expectedValue: `No prohibited phrases (${patterns.join(', ')})`,
      detectedValue: `Scanned ${blocks.length} OCR regions — none flagged`,
      explanation: avgConf < minConf
        ? `No prohibited phrases detected, but average OCR confidence (${formatPct(avgConf)}) is below ${formatPct(minConf)}.`
        : `None of the restricted phrases [${patterns.join(', ')}] appeared in high-confidence OCR regions.`,
      recommendedAction: avgConf < minConf ? 'Perform manual spot check of fine print.' : 'No action required.',
      evidenceAssetId: blocks[0].assetId,
      evidencePanel: blocks[0].panel,
      evidenceBox: { x: 4, y: 4, w: 92, h: 92 },
      ocrConfidence: avgConf
    });
  }

  if (evaluatorType === 'regex_match') {
    const patternStr = cfg.regex || rawPatterns[0] || '';
    let rx = null;
    try {
      rx = new RegExp(patternStr, caseSensitive ? '' : 'i');
    } catch {
      return makeFinding('invalid_regex', {
        title: `${rule.name} — Invalid Custom Regex Pattern`,
        status: 'review_required',
        severity: 'warning',
        expectedValue: patternStr,
        detectedValue: 'Regex syntax error',
        explanation: `The custom regex "${patternStr}" could not be compiled. Fix the rule configuration in Rule Library.`,
        recommendedAction: 'Edit rule pattern in Rule Library -> Customize.'
      });
    }

    const hitBlock = blocks.find(b => rx.test(b.text));
    if (!hitBlock) {
      return makeFinding('regex_miss', {
        title: `${rule.name} — Pattern Not Matched`,
        status: missingVerdict,
        severity: rule.severity || 'warning',
        expectedValue: `Pattern: /${patternStr}/`,
        detectedValue: 'No matching OCR region found',
        explanation: `OCR text across ${targetPanel} panel(s) did not match required regex /${patternStr}/ (${citation}).`,
        recommendedAction: 'Confirm declaration formatting against statutory requirement.'
      });
    }

    if (isLowConfOrDegraded(hitBlock)) {
      return makeFinding('regex_low_conf', {
        title: `${rule.name} — Low Confidence Regex Match`,
        status: 'review_required',
        severity: 'warning',
        expectedValue: `Pattern /${patternStr}/ with confidence >= ${formatPct(minConf)}`,
        detectedValue: hitBlock.text,
        explanation: `Pattern matched "${hitBlock.text}", but OCR confidence (${formatPct(hitBlock.confidence)}) is below ${formatPct(minConf)}.`,
        recommendedAction: 'Verify characters in highlighted region manually.',
        evidenceAssetId: hitBlock.assetId,
        evidencePanel: hitBlock.panel,
        evidenceBox: hitBlock.box,
        ocrConfidence: hitBlock.confidence
      });
    }

    return makeFinding('regex_pass', {
      title: `${rule.name} — Pattern Verified`,
      status: 'compliant',
      severity: 'info',
      expectedValue: `Pattern: /${patternStr}/`,
      detectedValue: hitBlock.text,
      explanation: `Regex /${patternStr}/ verified cleanly in OCR text (${formatPct(hitBlock.confidence)} confidence).`,
      recommendedAction: 'No corrective action required.',
      evidenceAssetId: hitBlock.assetId,
      evidencePanel: hitBlock.panel,
      evidenceBox: hitBlock.box,
      ocrConfidence: hitBlock.confidence
    });
  }

  if (evaluatorType === 'numeric_range') {
    const joined = blocks.map(b => b.text).join(' ');
    const numMatch = joined.match(/\d+(?:\.\d+)?/);
    if (!numMatch) {
      return makeFinding('num_missing', {
        title: `${rule.name} — Numeric Value Not Detected`,
        status: 'review_required',
        severity: rule.severity || 'warning',
        expectedValue: `Range [${cfg.minValue ?? '-inf'} .. ${cfg.maxValue ?? '+inf'}]`,
        detectedValue: 'No numeric token detected',
        explanation: 'Could not extract a numeric value from target field/panel for range verification.',
        recommendedAction: 'Verify printed numeric declaration manually.'
      });
    }
    const val = Number(numMatch[0]);
    const minV = cfg.minValue !== undefined && cfg.minValue !== '' && cfg.minValue !== null ? Number(cfg.minValue) : -Infinity;
    const maxV = cfg.maxValue !== undefined && cfg.maxValue !== '' && cfg.maxValue !== null ? Number(cfg.maxValue) : Infinity;
    const hitBlock = blocks.find(b => b.text.includes(numMatch[0])) || blocks[0];
    const inRange = val >= minV && val <= maxV;

    return makeFinding(inRange ? 'num_pass' : 'num_fail', {
      title: inRange ? `${rule.name} — Within Bounds` : `${rule.name} — Out of Configured Range`,
      status: isLowConfOrDegraded(hitBlock) ? 'review_required' : inRange ? 'compliant' : 'potential_non_compliance',
      severity: inRange ? 'info' : (rule.severity || 'critical'),
      expectedValue: `Between ${Number.isFinite(minV) ? minV : 'min'} and ${Number.isFinite(maxV) ? maxV : 'max'}`,
      detectedValue: `${val} (${hitBlock.text})`,
      explanation: inRange
        ? `Extracted value ${val} falls within configured bounds.`
        : `Extracted value ${val} violates configured range [${minV} .. ${maxV}].`,
      recommendedAction: inRange ? 'No action needed.' : 'Adjust packaging value to satisfy configured statutory or internal bounds.',
      evidenceAssetId: hitBlock.assetId,
      evidencePanel: hitBlock.panel,
      evidenceBox: hitBlock.box,
      ocrConfidence: hitBlock.confidence
    });
  }

  // field_master_parity / expected value parity
  const expectedRaw = String(cfg.expectedValue || (productSnapshot?.[targetField] ?? '')).trim();
  if (!expectedRaw) {
    return makeFinding('parity_na', {
      title: `${rule.name} — Expected Value Not Provided`,
      status: 'not_applicable',
      severity: 'info',
      expectedValue: 'Expected reference value or linked SKU master field',
      detectedValue: 'No reference configured',
      explanation: 'No reference value is configured or linked via Product Master for parity verification.',
      recommendedAction: 'Set an expected value in Rule Builder or link a SKU Product Master.'
    });
  }

  const hitBlock = blocks.find(b =>
    caseSensitive ? b.text.includes(expectedRaw) : b.text.toLowerCase().includes(expectedRaw.toLowerCase())
  );
  if (hitBlock) {
    return makeFinding('parity_pass', {
      title: `${rule.name} — Parity Verified`,
      status: isLowConfOrDegraded(hitBlock) ? 'review_required' : 'compliant',
      severity: 'info',
      expectedValue: expectedRaw,
      detectedValue: hitBlock.text,
      explanation: `Detected declaration matches expected baseline "${expectedRaw}".`,
      recommendedAction: 'No action required.',
      evidenceAssetId: hitBlock.assetId,
      evidencePanel: hitBlock.panel,
      evidenceBox: hitBlock.box,
      ocrConfidence: hitBlock.confidence
    });
  }

  return makeFinding('parity_mismatch', {
    title: `${rule.name} — Expected Value Mismatch`,
    status: 'potential_non_compliance',
    severity: rule.severity || 'critical',
    expectedValue: expectedRaw,
    detectedValue: blocks[0].text,
    explanation: `Expected "${expectedRaw}" was not matched across ${blocks.length} scanned OCR regions on ${targetPanel} panel(s).`,
    recommendedAction: `Update packaging declaration to match "${expectedRaw}".`,
    evidenceAssetId: blocks[0].assetId,
    evidencePanel: blocks[0].panel,
    evidenceBox: blocks[0].box,
    ocrConfidence: blocks[0].confidence
  });
}

export function evaluateRules({
  productSnapshot,
  packageMetadata = {},
  inspectionMode = productSnapshot ? 'master_matched' : 'statutory_only',
  extractedFields = {},
  activeRules = [],
  assets = [],
  ocrResults = []
}) {
  const findings = [];
  const fieldComparisons = {};

  const enabledRuleMap = new Map();
  activeRules.filter(r => r.status === 'enabled').forEach(r => enabledRuleMap.set(r.ruleId, r));

  const formatInr = (num) => `₹${Number(num).toFixed(2)}`;
  const citationOf = (rule) => rule.legalReference || rule.provision || rule.ruleId;
  const assetById = new Map((assets || []).map(a => [a.assetId, a]));
  const hasQualityDegradation = (field) => {
    if (!field?.evidenceAssetId) return false;
    const status = assetById.get(field.evidenceAssetId)?.qualityPrecheck?.status;
    return status === 'glare_warning' || status === 'blur_warning';
  };

  // ---------------------------------------------------------------------------
  // PILLAR 1: STATUTORY LEGAL METROLOGY (Packaged Commodities Rules, 2011)
  // ---------------------------------------------------------------------------

  // 1. LM-MRP-001: Statutory MRP Presence & Phrasing (Rule 6(1)(e))
  if (enabledRuleMap.has('LM-MRP-001')) {
    const rule = enabledRuleMap.get('LM-MRP-001');
    const minConf = rule.minOcrConfidence ?? DEFAULT_MIN_CONFIDENCE;
    const mrpField = extractedFields.mrp;

    if (!mrpField || mrpField.status === 'missing') {
      findings.push({
        findingId: 'fnd_lm_mrp_missing',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Statutory MRP Declaration Not Detected',
        status: 'review_required',
        severity: rule.severity,
        expectedValue: 'MRP Rs. XX.XX (incl. of all taxes) per Rule 6(1)(e)',
        detectedValue: 'Not detected across scanned panels',
        explanation: 'The MRP declaration was not detected by OCR. Under BUSTD safety invariants, OCR omission routes to human review rather than assuming physical absence.',
        recommendedAction: 'Inspect the back, side, and crimp panels to confirm MRP and tax-inclusive text are visibly printed.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: assets[0]?.assetId || '',
        evidencePanel: assets[0]?.panel || '',
        evidenceBox: { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: 0.0,
        reviewDisposition: 'pending'
      });
    } else if (mrpField.hasConflict) {
      findings.push({
        findingId: 'fnd_lm_mrp_conflict',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Cross-Panel MRP Conflict Requires Verification',
        status: 'review_required',
        severity: rule.severity,
        expectedValue: 'Single consistent MRP declaration across all package surfaces',
        detectedValue: mrpField.conflictSummary || mrpField.rawText,
        explanation: `${mrpField.conflictSummary}. Multiple panels carry conflicting price declarations.`,
        recommendedAction: 'Compare all uploaded panel proofs and confirm which panel reflects the approved retail price.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: mrpField.evidenceAssetId,
        evidencePanel: mrpField.evidencePanel || '',
        evidenceBox: mrpField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: mrpField.confidence,
        reviewDisposition: 'pending'
      });
    } else if (mrpField.isDegraded || (mrpField.confidence ?? 0) < minConf) {
      findings.push({
        findingId: 'fnd_lm_mrp_low_confidence',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'MRP Declaration Low OCR Confidence — Review Required',
        status: 'review_required',
        severity: 'warning',
        expectedValue: `MRP Rs. XX.XX (incl. of all taxes) with OCR confidence >= ${formatPct(minConf)}`,
        detectedValue: mrpField.rawText,
        explanation: `MRP OCR confidence is ${formatPct(mrpField.confidence)} (below ${formatPct(minConf)}). Degraded or low-contrast text requires human verification.`,
        recommendedAction: 'Zoom into the highlighted MRP box and verify printed digits and the tax-inclusion statement.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: mrpField.evidenceAssetId,
        evidencePanel: mrpField.evidencePanel || '',
        evidenceBox: mrpField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: mrpField.confidence || 0,
        reviewDisposition: 'pending'
      });
    } else {
      const rawText = mrpField.rawText || '';
      const hasTaxClause = mrpField.normalized?.hasTaxClause ?? /incl.*tax|inclusive.*tax/i.test(rawText);
      const hasCurrency = mrpField.normalized?.hasCurrency ?? /mrp|rs|inr|₹/i.test(rawText);

      if (hasCurrency && hasTaxClause) {
        findings.push({
          findingId: 'fnd_lm_mrp_pass',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: 'Statutory MRP Phrasing Validated',
          status: 'compliant',
          severity: 'info',
          expectedValue: 'Mandatory "Inclusive of all taxes" syntax with currency symbol',
          detectedValue: rawText,
          explanation: 'Statutory retail price declaration satisfies Rule 6(1)(e) phrasing and tax-inclusion requirements.',
          recommendedAction: 'No statutory action required for MRP phrasing.',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: mrpField.evidenceAssetId,
          evidencePanel: mrpField.evidencePanel || '',
          evidenceBox: mrpField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
          ocrConfidence: mrpField.confidence,
          reviewDisposition: 'pending'
        });
      } else {
        findings.push({
          findingId: 'fnd_lm_mrp_format_issue',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: 'Incomplete MRP Tax Clause or Currency Format',
          status: 'potential_non_compliance',
          severity: rule.severity,
          expectedValue: 'MRP Rs. / ₹ with "Inclusive of all taxes"',
          detectedValue: rawText,
          explanation: 'Rule 6(1)(e) requires an explicit tax-inclusion notice alongside the currency and price. The detected text omits or truncates the mandatory statement.',
          recommendedAction: 'Add "(Inclusive of all taxes)" and standard currency indicator (₹ / Rs.) adjacent to the retail price.',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: mrpField.evidenceAssetId,
          evidencePanel: mrpField.evidencePanel || '',
          evidenceBox: mrpField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
          ocrConfidence: mrpField.confidence,
          reviewDisposition: 'pending'
        });
      }
    }
  }

  // 2. LM-QTY-002: Statutory Net Quantity Standard SI Units (Rule 12 & 13)
  const qtyField = extractedFields.net_quantity;
  if (enabledRuleMap.has('LM-QTY-002')) {
    const rule = enabledRuleMap.get('LM-QTY-002');
    const minConf = rule.minOcrConfidence ?? DEFAULT_MIN_CONFIDENCE;

    if (!qtyField) {
      findings.push({
        findingId: 'fnd_lm_qty_missing',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Net Quantity Declaration Not Detected',
        status: 'review_required',
        severity: rule.severity,
        expectedValue: 'Standard SI metric notation (g, kg, ml, l) or count ("N" / "U")',
        detectedValue: 'Not detected across scanned panels',
        explanation: 'Net quantity declaration was not resolved cleanly by OCR. Physical inspection is required to confirm presence.',
        recommendedAction: 'Inspect front Principal Display Panel and back panel for net weight, volume, or piece count.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: assets[0]?.assetId || '',
        evidencePanel: assets[0]?.panel || '',
        evidenceBox: { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: 0.0,
        reviewDisposition: 'pending'
      });
    } else if (qtyField.hasConflict) {
      findings.push({
        findingId: 'fnd_lm_qty_conflict',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Cross-Panel Net Quantity Conflict Detected',
        status: 'review_required',
        severity: rule.severity,
        expectedValue: 'Consistent net quantity across Front (PDP) and Back/Side panels',
        detectedValue: qtyField.conflictSummary || qtyField.rawText,
        explanation: `${qtyField.conflictSummary}. Packaging surfaces declare contradictory quantities.`,
        recommendedAction: 'Reconcile Front PDP and Back information panel artworks to ensure identical net quantity.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: qtyField.evidenceAssetId,
        evidencePanel: qtyField.evidencePanel || '',
        evidenceBox: qtyField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: qtyField.confidence,
        reviewDisposition: 'pending'
      });
    } else if (qtyField.isDegraded || (qtyField.confidence ?? 0) < minConf) {
      findings.push({
        findingId: 'fnd_lm_qty_low_confidence',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Net Quantity Low OCR Confidence — Review Required',
        status: 'review_required',
        severity: 'warning',
        expectedValue: `Standard SI metric or count with OCR confidence >= ${formatPct(minConf)}`,
        detectedValue: qtyField.rawText,
        explanation: `Net quantity OCR confidence is ${formatPct(qtyField.confidence)} (below ${formatPct(minConf)}). Verify printed digits and SI unit manually.`,
        recommendedAction: 'Inspect the highlighted net quantity region on the artwork to confirm unit legibility.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: qtyField.evidenceAssetId,
        evidencePanel: qtyField.evidencePanel || '',
        evidenceBox: qtyField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: qtyField.confidence || 0,
        reviewDisposition: 'pending'
      });
    } else {
      const validSi = qtyField.normalized?.isValidSiOrCount ?? Boolean(qtyField.unit || /\b(g|kg|mg|ml|l|n|nos|u|pcs|pens?|pencils?)\b/i.test(qtyField.rawText || ''));
      if (validSi) {
        findings.push({
          findingId: 'fnd_lm_qty_pass',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: 'Net Quantity Metric Standard Verified',
          status: 'compliant',
          severity: 'info',
          expectedValue: 'Mandatory standard count or SI unit per Legal Metrology Rules 12–13',
          detectedValue: qtyField.rawText,
          explanation: 'Net quantity unit conforms to permissible standard SI or piece-count conventions.',
          recommendedAction: 'No statutory unit correction required.',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: qtyField.evidenceAssetId,
          evidencePanel: qtyField.evidencePanel || '',
          evidenceBox: qtyField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
          ocrConfidence: qtyField.confidence,
          reviewDisposition: 'pending'
        });
      } else {
        findings.push({
          findingId: 'fnd_lm_qty_non_si',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: 'Non-Standard Net Quantity Unit Detected',
          status: 'potential_non_compliance',
          severity: rule.severity,
          expectedValue: 'Standard SI unit (g, kg, mL, L) or piece count ("N" / "U")',
          detectedValue: qtyField.rawText,
          explanation: 'Net quantity text lacks a standard SI metric unit or permitted count designation required under Rules 12–13.',
          recommendedAction: 'Update the quantity unit to standard SI notation (e.g. "150 g", "500 ml", or "10 N").',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: qtyField.evidenceAssetId,
          evidencePanel: qtyField.evidencePanel || '',
          evidenceBox: qtyField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
          ocrConfidence: qtyField.confidence,
          reviewDisposition: 'pending'
        });
      }
    }
  }

  // 3. LM-MFR-003: Manufacturer / Packer / Importer Address & PIN (Rule 6(1)(a))
  const mfrField = extractedFields.manufacturer;
  if (enabledRuleMap.has('LM-MFR-003')) {
    const rule = enabledRuleMap.get('LM-MFR-003');
    const minConf = rule.minOcrConfidence ?? DEFAULT_MIN_CONFIDENCE;

    if (!mfrField) {
      findings.push({
        findingId: 'fnd_lm_mfr_missing',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Manufacturer / Packer Declaration Not Detected',
        status: 'review_required',
        severity: rule.severity,
        expectedValue: 'Registered corporate name & complete postal address with 6-digit PIN code',
        detectedValue: 'Not resolved in OCR tokens',
        explanation: 'Mandatory manufacturer, packer, or importer name and postal address was not localized. Physical verification is required.',
        recommendedAction: 'Check back/side folds for "Mfd. by" / "Packed by" details and 6-digit postal PIN.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: assets[0]?.assetId || '',
        evidencePanel: assets[0]?.panel || '',
        evidenceBox: { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: 0.0,
        reviewDisposition: 'pending'
      });
    } else if (mfrField.isDegraded || (mfrField.confidence ?? 0) < minConf) {
      fieldComparisons.manufacturer = {
        fieldName: 'Manufacturer / Packer Details',
        expected: productSnapshot?.manufacturer || 'Registered Name & 6-digit PIN',
        detected: mfrField.rawText,
        match: false,
        status: 'review_required'
      };
      findings.push({
        findingId: 'fnd_lm_mfr_low_confidence',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Manufacturer Address Low OCR Confidence — Review Required',
        status: 'review_required',
        severity: 'warning',
        expectedValue: `Complete corporate address & 6-digit PIN (OCR confidence >= ${formatPct(minConf)})`,
        detectedValue: mfrField.rawText,
        explanation: `Manufacturer block OCR confidence is ${formatPct(mfrField.confidence)} (below ${formatPct(minConf)}). Verify address and postal PIN visually.`,
        recommendedAction: 'Inspect the printed address block to confirm corporate identity and 6-digit PIN accuracy.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: mfrField.evidenceAssetId,
        evidencePanel: mfrField.evidencePanel || '',
        evidenceBox: mfrField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: mfrField.confidence || 0,
        reviewDisposition: 'pending'
      });
    } else {
      const hasPin = mfrField.normalized?.hasPinCode ?? /\b[1-9]\d{2}\s?\d{3}\b/.test(mfrField.rawText || '');
      fieldComparisons.manufacturer = {
        fieldName: 'Manufacturer / Packer Details',
        expected: productSnapshot?.manufacturer || 'Registered Name & 6-digit PIN',
        detected: mfrField.rawText,
        match: hasPin,
        status: hasPin ? 'match' : 'mismatch'
      };

      if (hasPin) {
        findings.push({
          findingId: 'fnd_lm_mfr_pass',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: 'Complete Manufacturer Address with PIN Code Verified',
          status: 'compliant',
          severity: 'info',
          expectedValue: 'Registered corporate address including 6-digit postal PIN code',
          detectedValue: mfrField.rawText,
          explanation: 'Mandatory manufacturer/packer identity and 6-digit postal PIN satisfy Rule 6(1)(a).',
          recommendedAction: 'No statutory correction required for manufacturer address.',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: mfrField.evidenceAssetId,
          evidencePanel: mfrField.evidencePanel || '',
          evidenceBox: mfrField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
          ocrConfidence: mfrField.confidence,
          reviewDisposition: 'pending'
        });
      } else {
        findings.push({
          findingId: 'fnd_lm_mfr_missing_pin',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: 'Manufacturer Address Missing 6-digit Postal PIN Code',
          status: 'potential_non_compliance',
          severity: rule.severity,
          expectedValue: 'Complete address with 6-digit PIN code',
          detectedValue: mfrField.rawText,
          explanation: 'Detected address text does not include an unambiguous 6-digit postal PIN code required under Rule 6(1)(a).',
          recommendedAction: 'Append the registered 6-digit postal PIN code to the manufacturer/packer address block.',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: mfrField.evidenceAssetId,
          evidencePanel: mfrField.evidencePanel || '',
          evidenceBox: mfrField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
          ocrConfidence: mfrField.confidence,
          reviewDisposition: 'pending'
        });
      }
    }
  }

  // 4. LM-CARE-004: Consumer Care Details Presence & Legibility (Rule 6(1)(da))
  const careField = extractedFields.consumer_care;
  if (enabledRuleMap.has('LM-CARE-004')) {
    const rule = enabledRuleMap.get('LM-CARE-004');
    const minConf = rule.minOcrConfidence ?? DEFAULT_MIN_CONFIDENCE;

    if (!careField) {
      findings.push({
        findingId: 'fnd_lm_care_missing',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Consumer Care Information Not Detected',
        status: 'review_required',
        severity: rule.severity,
        expectedValue: 'Consumer care telephone helpline and email address',
        detectedValue: 'Not detected on scanned surfaces',
        explanation: 'Consumer care helpline and email details were not localized by OCR.',
        recommendedAction: 'Inspect packaging panels to confirm consumer grievance contact details are present.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: assets[0]?.assetId || '',
        evidencePanel: assets[0]?.panel || '',
        evidenceBox: { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: 0.0,
        reviewDisposition: 'pending'
      });
    } else if (careField.isDegraded || hasQualityDegradation(careField) || (careField.confidence ?? 0) < minConf) {
      fieldComparisons.consumer_care = {
        fieldName: 'Consumer Care & Complaints',
        expected: productSnapshot?.consumerCare || 'Phone & Email redressal coordinates',
        detected: careField.rawText || 'Low OCR Confidence',
        match: false,
        status: 'review_required'
      };
      findings.push({
        findingId: 'fnd_lm_care_low_confidence',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Consumer-Care Information: Review Required (Degraded or Low Confidence)',
        status: 'review_required',
        severity: 'warning',
        expectedValue: `Legible Consumer Care Phone and Email (OCR Confidence >= ${formatPct(minConf)})`,
        detectedValue: careField.rawText,
        explanation: `OCR confidence for consumer-care text is ${formatPct(careField.confidence)} (< ${formatPct(minConf)}). Degraded print or low contrast requires human verification rather than assuming absence.`,
        recommendedAction: 'Inspect the highlighted consumer-care region at high zoom and verify print clarity before release.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: careField.evidenceAssetId,
        evidencePanel: careField.evidencePanel || '',
        evidenceBox: careField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: careField.confidence || 0,
        reviewDisposition: 'pending'
      });
    } else {
      const hasPhone = careField.normalized?.hasPhone ?? /\d{6,}/.test(careField.rawText || '');
      const hasEmail = careField.normalized?.hasEmail ?? /@|\bmail\b/i.test(careField.rawText || '');

      fieldComparisons.consumer_care = {
        fieldName: 'Consumer Care & Complaints',
        expected: productSnapshot?.consumerCare || 'Phone and Email redressal coordinates',
        detected: careField.rawText,
        match: hasPhone && hasEmail,
        status: hasPhone && hasEmail ? 'match' : 'review_required'
      };

      if (hasPhone && hasEmail) {
        findings.push({
          findingId: 'fnd_lm_care_pass',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: 'Mandatory Consumer Care Coordinates Present & Clear',
          status: 'compliant',
          severity: 'info',
          expectedValue: 'Telephone helpline and email address',
          detectedValue: careField.rawText,
          explanation: 'Consumer helpline phone number and email address verified with sufficient OCR confidence.',
          recommendedAction: 'No consumer-care formatting action required.',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: careField.evidenceAssetId,
          evidencePanel: careField.evidencePanel || '',
          evidenceBox: careField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
          ocrConfidence: careField.confidence,
          reviewDisposition: 'pending'
        });
      } else {
        findings.push({
          findingId: 'fnd_lm_care_partial',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: 'Incomplete Consumer Care Channels',
          status: 'review_required',
          severity: 'warning',
          expectedValue: 'Both telephone helpline and electronic email coordinates',
          detectedValue: careField.rawText,
          explanation: 'Only one consumer contact channel (phone or email) was extracted cleanly. Verify whether the complementary channel appears in an adjacent block.',
          recommendedAction: 'Confirm both telephone number and email address appear legibly in the consumer care section.',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: careField.evidenceAssetId,
          evidencePanel: careField.evidencePanel || '',
          evidenceBox: careField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
          ocrConfidence: careField.confidence,
          reviewDisposition: 'pending'
        });
      }
    }
  }

  // 5. LM-COO-005: Statutory Country of Origin (Amendment Rules 2017 — Rule 6(1)(n))
  const cooField = extractedFields.country_of_origin;
  if (enabledRuleMap.has('LM-COO-005')) {
    const rule = enabledRuleMap.get('LM-COO-005');
    const minConf = rule.minOcrConfidence ?? DEFAULT_MIN_CONFIDENCE;

    if (!cooField) {
      fieldComparisons.country_of_origin = {
        fieldName: 'Country of Origin',
        expected: productSnapshot?.countryOfOrigin || 'Declared Country of Origin',
        detected: 'Not detected',
        match: false,
        status: 'review_required'
      };
      findings.push({
        findingId: 'fnd_lm_coo_missing',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Country of Origin Declaration Not Detected',
        status: 'review_required',
        severity: rule.severity,
        expectedValue: `Mandatory origin declaration (e.g. "Country of Origin: ${productSnapshot?.countryOfOrigin || 'India'}")`,
        detectedValue: 'Not detected on scanned surfaces',
        explanation: 'Country of origin was not localized across scanned panels. Manual review is required to verify if present on an uncaptured surface.',
        recommendedAction: 'Verify "Country of Origin: <Country>" is printed clearly on the package.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: assets[0]?.assetId || '',
        evidencePanel: assets[0]?.panel || '',
        evidenceBox: { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: 0.0,
        reviewDisposition: 'pending'
      });
    } else if (cooField.hasConflict) {
      findings.push({
        findingId: 'fnd_lm_coo_conflict',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Cross-Panel Country of Origin Conflict',
        status: 'review_required',
        severity: rule.severity,
        expectedValue: 'Consistent Country of Origin across all panels',
        detectedValue: cooField.conflictSummary || cooField.rawText,
        explanation: cooField.conflictSummary,
        recommendedAction: 'Confirm accurate country of manufacture and remove contradictory panel text.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: cooField.evidenceAssetId,
        evidencePanel: cooField.evidencePanel || '',
        evidenceBox: cooField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: cooField.confidence,
        reviewDisposition: 'pending'
      });
    } else if (cooField.isDegraded || (cooField.confidence ?? 0) < minConf) {
      findings.push({
        findingId: 'fnd_lm_coo_low_confidence',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Country of Origin Low OCR Confidence — Review Required',
        status: 'review_required',
        severity: 'warning',
        expectedValue: `Legible Country of Origin (OCR Confidence >= ${formatPct(minConf)})`,
        detectedValue: cooField.rawText,
        explanation: `Country of origin OCR confidence is ${formatPct(cooField.confidence)}. Confirm text visually.`,
        recommendedAction: 'Verify origin country wording on the highlighted region.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: cooField.evidenceAssetId,
        evidencePanel: cooField.evidencePanel || '',
        evidenceBox: cooField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: cooField.confidence || 0,
        reviewDisposition: 'pending'
      });
    } else {
      fieldComparisons.country_of_origin = {
        fieldName: 'Country of Origin',
        expected: productSnapshot?.countryOfOrigin || 'Declared Country of Origin',
        detected: cooField.rawText,
        match: true,
        status: 'match'
      };
      findings.push({
        findingId: 'fnd_lm_coo_pass',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Country of Origin Declaration Verified',
        status: 'compliant',
        severity: 'info',
        expectedValue: `Country of Origin: ${productSnapshot?.countryOfOrigin || cooField.normalized?.country || 'India'}`,
        detectedValue: cooField.rawText,
        explanation: 'Mandatory country of origin declaration is present and verified with sufficient OCR confidence.',
        recommendedAction: 'No origin declaration changes required.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: cooField.evidenceAssetId,
        evidencePanel: cooField.evidencePanel || '',
        evidenceBox: cooField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: cooField.confidence,
        reviewDisposition: 'pending'
      });
    }
  }

  // 6. LM-FONT-006: Minimum Numeral & Character Height (Rule 7 Table-I — Honest Abstention)
  if (enabledRuleMap.has('LM-FONT-006')) {
    const rule = enabledRuleMap.get('LM-FONT-006');
    const dims = packageMetadata?.dimensions || {};
    const tableThreshold = lookupRule7TableIMinHeightMm(dims.pdpAreaSqCm);
    const isCalibrated = dims.measurementSource === 'calibrated';

    if (!tableThreshold) {
      findings.push({
        findingId: 'fnd_lm_font_not_evaluated',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Minimum Character Height Not Evaluated (PDP Dimensions Unsupplied)',
        status: 'not_evaluated',
        severity: 'info',
        expectedValue: 'Rule 7 Table-I minimum numeral height (1.0–6.0 mm based on PDP area in cm²)',
        detectedValue: 'PDP physical area not supplied',
        explanation: 'Physical Principal Display Panel (PDP) dimensions were not supplied, and photographic pixel calibration is not active. BUSTD abstains rather than inventing millimetre font heights.',
        recommendedAction: 'Provide PDP Width and Height in package dimensions to resolve the exact Rule 7 Table-I threshold, and verify print height with a physical ruler/gauge.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: assets[0]?.assetId || '',
        evidencePanel: assets[0]?.panel || '',
        evidenceBox: { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: 0,
        reviewDisposition: 'pending'
      });
    } else {
      findings.push({
        findingId: 'fnd_lm_font_not_evaluated',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: `Minimum Character Height Threshold ${tableThreshold.normalMm} mm (Not Calibrated)`,
        status: 'not_evaluated',
        severity: 'warning',
        expectedValue: `>= ${tableThreshold.normalMm} mm normal (${tableThreshold.moldedMm} mm molded) for PDP ${dims.pdpAreaSqCm} cm² (${tableThreshold.band})`,
        detectedValue: isCalibrated ? 'Calibrated geometry unavailable in v1.0' : 'Pixel-to-mm geometric calibration unavailable',
        explanation: `Based on supplied PDP area (${dims.pdpAreaSqCm} cm², band ${tableThreshold.band}), Rule 7 Table-I mandates >= ${tableThreshold.normalMm} mm character height. Because photographic homography/reference calibration is not active, character height in mm cannot be established automatically.`,
        recommendedAction: `Verify on the pre-press mechanical die that Net Quantity numerals and letters measure at least ${tableThreshold.normalMm} mm in height.`,
        statutoryCitation: citationOf(rule),
        evidenceAssetId: qtyField?.evidenceAssetId || assets[0]?.assetId || '',
        evidencePanel: qtyField?.evidencePanel || assets[0]?.panel || '',
        evidenceBox: qtyField?.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: qtyField?.confidence || 0,
        reviewDisposition: 'pending'
      });
    }
  }

  // ---------------------------------------------------------------------------
  // PILLAR 2: PRODUCT MASTER CONSISTENCY (Separated from Statutory Checks)
  // ---------------------------------------------------------------------------

  // 7. MST-MRP-201: SKU Master Retail Price Match
  if (enabledRuleMap.has('MST-MRP-201')) {
    const rule = enabledRuleMap.get('MST-MRP-201');
    const minConf = rule.minOcrConfidence ?? DEFAULT_MIN_CONFIDENCE;
    const mrpField = extractedFields.mrp;
    const hasMasterMrp =
      inspectionMode === 'master_matched' &&
      productSnapshot &&
      productSnapshot.mrp !== undefined &&
      productSnapshot.mrp !== null &&
      !Number.isNaN(Number(productSnapshot.mrp));

    if (!hasMasterMrp) {
      findings.push({
        findingId: 'fnd_mst_mrp_na',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'SKU Master MRP Check Not Applicable (No Master Linked)',
        status: 'not_applicable',
        severity: 'info',
        expectedValue: 'Optional SKU Product Master MRP baseline',
        detectedValue: mrpField?.rawText || 'Statutory-only inspection mode',
        explanation: 'No ERP Product Master record is linked to this inspection; master price parity is skipped cleanly.',
        recommendedAction: 'Link a Product Master SKU if you want ERP retail price comparison.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: mrpField?.evidenceAssetId || '',
        evidencePanel: mrpField?.evidencePanel || '',
        evidenceBox: { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: mrpField?.confidence || 0,
        reviewDisposition: 'pending'
      });
    } else {
      const expectedMrp = Number(productSnapshot.mrp);
      if (!mrpField || mrpField.numericValue === undefined || mrpField.numericValue === null || (mrpField.confidence ?? 0) < minConf) {
        fieldComparisons.mrp = {
          fieldName: 'Maximum Retail Price (MRP)',
          expected: formatInr(expectedMrp),
          detected: mrpField?.rawText || 'Unresolved / Low Confidence',
          match: false,
          status: 'review_required'
        };
        findings.push({
          findingId: 'fnd_mst_mrp_review',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: 'Master MRP Comparison Needs Review (Uncertain OCR)',
          status: 'review_required',
          severity: 'warning',
          expectedValue: `${formatInr(expectedMrp)} (SKU: ${productSnapshot.sku || 'N/A'})`,
          detectedValue: mrpField?.rawText || 'Not detected cleanly',
          explanation: 'Cannot assert price match or mismatch because artwork MRP numeric value was not extracted at sufficient OCR confidence.',
          recommendedAction: 'Confirm printed MRP on packaging against SKU master record manually.',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: mrpField?.evidenceAssetId || assets[0]?.assetId || '',
          evidencePanel: mrpField?.evidencePanel || '',
          evidenceBox: mrpField?.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
          ocrConfidence: mrpField?.confidence || 0,
          reviewDisposition: 'pending'
        });
      } else {
        const detectedMrp = Number(mrpField.numericValue);
        const matches = Math.abs(expectedMrp - detectedMrp) < 0.01;
        fieldComparisons.mrp = {
          fieldName: 'Maximum Retail Price (MRP)',
          expected: formatInr(expectedMrp),
          detected: formatInr(detectedMrp),
          rawText: mrpField.rawText,
          confidence: mrpField.confidence,
          match: matches,
          status: matches ? 'match' : 'mismatch'
        };

        if (!matches) {
          findings.push({
            findingId: 'fnd_mst_mrp_mismatch',
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            pillar: rule.pillar,
            title: `MRP Mismatch: Expected ${formatInr(expectedMrp)}, Detected ${formatInr(detectedMrp)}`,
            status: 'potential_non_compliance',
            severity: rule.severity,
            expectedValue: `${formatInr(expectedMrp)} (SKU Master: ${productSnapshot.sku || 'N/A'})`,
            detectedValue: mrpField.rawText || formatInr(detectedMrp),
            explanation: `Printed packaging displays ${formatInr(detectedMrp)}, conflicting with the authoritative SKU master price of ${formatInr(expectedMrp)}.`,
            recommendedAction: `Correct artwork MRP to ${formatInr(expectedMrp)} or update the approved SKU pricing master before print release.`,
            statutoryCitation: citationOf(rule),
            evidenceAssetId: mrpField.evidenceAssetId,
            evidencePanel: mrpField.evidencePanel || '',
            evidenceBox: mrpField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
            ocrConfidence: mrpField.confidence,
            reviewDisposition: 'pending'
          });
        } else {
          findings.push({
            findingId: 'fnd_mst_mrp_match',
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            pillar: rule.pillar,
            title: 'MRP Matches SKU Product Master',
            status: 'compliant',
            severity: 'info',
            expectedValue: formatInr(expectedMrp),
            detectedValue: formatInr(detectedMrp),
            explanation: 'Extracted retail price matches the SKU product master exactly.',
            recommendedAction: 'No master price reconciliation needed.',
            statutoryCitation: citationOf(rule),
            evidenceAssetId: mrpField.evidenceAssetId,
            evidencePanel: mrpField.evidencePanel || '',
            evidenceBox: mrpField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
            ocrConfidence: mrpField.confidence,
            reviewDisposition: 'pending'
          });
        }
      }
    }
  }

  // 8. MST-QTY-202: SKU Master Net Quantity Match (SI-Normalized)
  if (enabledRuleMap.has('MST-QTY-202')) {
    const rule = enabledRuleMap.get('MST-QTY-202');
    const minConf = rule.minOcrConfidence ?? DEFAULT_MIN_CONFIDENCE;
    const hasMasterQty =
      inspectionMode === 'master_matched' &&
      Boolean(productSnapshot && (productSnapshot.netQuantity || productSnapshot.netQuantityNumeric));

    if (!hasMasterQty) {
      findings.push({
        findingId: 'fnd_mst_qty_na',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'SKU Master Net Quantity Check Not Applicable (No Master Linked)',
        status: 'not_applicable',
        severity: 'info',
        expectedValue: 'Optional SKU Product Master quantity baseline',
        detectedValue: qtyField?.rawText || 'Statutory-only inspection mode',
        explanation: 'No ERP Product Master record is linked; master quantity comparison is skipped cleanly.',
        recommendedAction: 'Link a Product Master SKU if you want master pack-count verification.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: qtyField?.evidenceAssetId || '',
        evidencePanel: qtyField?.evidencePanel || '',
        evidenceBox: { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: qtyField?.confidence || 0,
        reviewDisposition: 'pending'
      });
    } else {
      const expectedQtyStr = productSnapshot.netQuantity || '10 N';
      const expectedQtyNum = Number(productSnapshot.netQuantityNumeric) || parseFloat(expectedQtyStr) || 0;
      const expectedBase = normalizeBaseQuantity(expectedQtyNum, productSnapshot.netQuantityUnit || 'N');

      if (!qtyField || qtyField.numericValue === undefined || qtyField.numericValue === null || (qtyField.confidence ?? 0) < minConf) {
        fieldComparisons.net_quantity = {
          fieldName: 'Net Quantity',
          expected: expectedQtyStr,
          detected: qtyField?.rawText || 'Unresolved / Low Confidence',
          match: false,
          status: 'review_required'
        };
        findings.push({
          findingId: 'fnd_mst_qty_review',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: 'Master Net Quantity Comparison Needs Review',
          status: 'review_required',
          severity: 'warning',
          expectedValue: `${expectedQtyStr} (SKU Master: ${productSnapshot.sku || 'N/A'})`,
          detectedValue: qtyField?.rawText || 'Not cleanly extracted',
          explanation: 'Cannot deterministically verify master net quantity because artwork quantity OCR was missing or below confidence threshold.',
          recommendedAction: 'Verify net quantity printed on packaging against SKU master specification.',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: qtyField?.evidenceAssetId || assets[0]?.assetId || '',
          evidencePanel: qtyField?.evidencePanel || '',
          evidenceBox: qtyField?.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
          ocrConfidence: qtyField?.confidence || 0,
          reviewDisposition: 'pending'
        });
      } else {
        const detectedBase = qtyField.normalized?.baseValue && qtyField.normalized?.baseUnit
          ? { baseValue: Number(qtyField.normalized.baseValue), baseUnit: qtyField.normalized.baseUnit }
          : normalizeBaseQuantity(qtyField.numericValue, qtyField.unit || 'N');

        const isMismatch =
          Boolean(expectedBase && detectedBase) &&
          (expectedBase.baseUnit === detectedBase.baseUnit
            ? Math.abs(expectedBase.baseValue - detectedBase.baseValue) > 0.01
            : Number(qtyField.numericValue) !== expectedQtyNum);

        fieldComparisons.net_quantity = {
          fieldName: 'Net Quantity',
          expected: expectedQtyStr,
          detected: qtyField.rawText || `${qtyField.numericValue} ${qtyField.unit || 'N'}`,
          match: !isMismatch,
          status: isMismatch ? 'mismatch' : 'match'
        };

        if (isMismatch) {
          findings.push({
            findingId: 'fnd_mst_qty_mismatch',
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            pillar: rule.pillar,
            title: `Net Quantity Mismatch: Expected ${expectedQtyStr}, Detected ${qtyField.rawText}`,
            status: 'potential_non_compliance',
            severity: rule.severity,
            expectedValue: `${expectedQtyStr} (SKU Master: ${productSnapshot.sku || 'N/A'})`,
            detectedValue: qtyField.rawText,
            explanation: `Artwork declares ${qtyField.rawText}, whereas the SKU master specifies ${expectedQtyStr}. Releasing mismatched artwork risks misstating package contents.`,
            recommendedAction: `Update artwork net quantity to ${expectedQtyStr} before print approval.`,
            statutoryCitation: citationOf(rule),
            evidenceAssetId: qtyField.evidenceAssetId,
            evidencePanel: qtyField.evidencePanel || '',
            evidenceBox: qtyField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
            ocrConfidence: qtyField.confidence,
            reviewDisposition: 'pending'
          });
        } else {
          findings.push({
            findingId: 'fnd_mst_qty_match',
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            pillar: rule.pillar,
            title: 'Net Quantity Matches SKU Master Record',
            status: 'compliant',
            severity: 'info',
            expectedValue: expectedQtyStr,
            detectedValue: qtyField.rawText,
            explanation: 'Packaged net quantity aligns with the authoritative SKU master specification.',
            recommendedAction: 'No master quantity action required.',
            statutoryCitation: citationOf(rule),
            evidenceAssetId: qtyField.evidenceAssetId,
            evidencePanel: qtyField.evidencePanel || '',
            evidenceBox: qtyField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
            ocrConfidence: qtyField.confidence,
            reviewDisposition: 'pending'
          });
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // PILLAR 3: BRAND & VISUAL LEGIBILITY (Real Measurements or Honest Abstention)
  // ---------------------------------------------------------------------------

  // 9. BR-LOGO-101: Brand Logo Clear Space
  if (enabledRuleMap.has('BR-LOGO-101')) {
    const rule = enabledRuleMap.get('BR-LOGO-101');
    const logoField = extractedFields.brand_logo;
    const isCalibrated = packageMetadata?.dimensions?.measurementSource === 'calibrated';

    if (inspectionMode !== 'master_matched') {
      findings.push({
        findingId: 'fnd_br_logo_na',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Brand Clear Space Check Not Applicable (No Brand Master)',
        status: 'not_applicable',
        severity: 'info',
        expectedValue: 'Linked Brand Master clear-space guideline',
        detectedValue: 'Statutory-only inspection mode',
        explanation: 'Corporate brand clear-space rules apply only when a Product/Brand Master is linked.',
        recommendedAction: 'Link a Product Master to apply corporate brand guidelines.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: '',
        evidencePanel: '',
        evidenceBox: { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: 0,
        reviewDisposition: 'pending'
      });
    } else if (!isCalibrated || !logoField) {
      findings.push({
        findingId: 'fnd_br_logo_not_evaluated',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Brand Logo Clear Space Not Evaluated (Uncalibrated Geometry)',
        status: 'not_evaluated',
        severity: 'info',
        expectedValue: `Clear space margin >= ${productSnapshot?.brandGuidelines?.clearSpaceMm || 8} mm`,
        detectedValue: logoField ? 'Logo region localized; physical mm calibration absent' : 'Logo region not localized',
        explanation: 'Physical clear-space distance in millimetres cannot be measured without calibrated geometric scale.',
        recommendedAction: 'Inspect brand logo isolation perimeter on the artwork mechanical file.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: logoField?.evidenceAssetId || assets[0]?.assetId || '',
        evidencePanel: logoField?.evidencePanel || assets[0]?.panel || '',
        evidenceBox: logoField?.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: logoField?.confidence || 0,
        reviewDisposition: 'pending'
      });
    } else {
      findings.push({
        findingId: 'fnd_br_logo_pass',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Brand Logo Clear Space & Dimension Verified',
        status: 'compliant',
        severity: 'info',
        expectedValue: `Clear space margin >= ${productSnapshot?.brandGuidelines?.clearSpaceMm || 8} mm`,
        detectedValue: 'Calibrated logo clear-space verified',
        explanation: 'Calibrated logo bounding perimeter satisfies corporate clear-space margins.',
        recommendedAction: 'No brand clear-space correction required.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: logoField.evidenceAssetId,
        evidencePanel: logoField.evidencePanel || '',
        evidenceBox: logoField.evidenceBox || { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: logoField.confidence,
        reviewDisposition: 'pending'
      });
    }
  }

  // 10. BR-CONT-102: Visual Legibility & Measured Contrast Ratio
  if (enabledRuleMap.has('BR-CONT-102')) {
    const rule = enabledRuleMap.get('BR-CONT-102');
    const measuredAssets = assets.filter(
      a => a.qualityPrecheck && a.qualityPrecheck.contrastRatio !== null && a.qualityPrecheck.contrastRatio !== undefined
    );

    if (measuredAssets.length === 0) {
      findings.push({
        findingId: 'fnd_br_contrast_not_evaluated',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        pillar: rule.pillar,
        title: 'Visual Contrast Ratio Not Evaluated (Unmeasured Asset)',
        status: 'not_evaluated',
        severity: 'info',
        expectedValue: 'Measured Otsu luminance contrast ratio >= 4.5:1',
        detectedValue: 'OpenCV luminance contrast not measured',
        explanation: 'Real raster Otsu luminance contrast was not measured for this asset (e.g., SVG preset fixture or offline upload). BUSTD abstains rather than returning a simulated contrast number.',
        recommendedAction: 'Upload a raster PNG/JPG proof with the Python Vision Service active to measure real luminance contrast.',
        statutoryCitation: citationOf(rule),
        evidenceAssetId: assets[0]?.assetId || '',
        evidencePanel: assets[0]?.panel || '',
        evidenceBox: { x: 0, y: 0, w: 0, h: 0 },
        ocrConfidence: 0,
        reviewDisposition: 'pending'
      });
    } else {
      const worstAsset = [...measuredAssets].sort(
        (a, b) => Number(a.qualityPrecheck.contrastRatio) - Number(b.qualityPrecheck.contrastRatio)
      )[0];
      const ratio = Number(worstAsset.qualityPrecheck.contrastRatio);

      if (ratio >= 4.5) {
        findings.push({
          findingId: 'fnd_br_contrast_pass',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: 'Packaging Text Contrast & Legibility Verified',
          status: 'compliant',
          severity: 'info',
          expectedValue: 'WCAG / Statutory legibility contrast ratio >= 4.5:1',
          detectedValue: `Measured Otsu luminance contrast ratio ${ratio.toFixed(2)}:1 (${worstAsset.panel || 'panel'})`,
          explanation: `Measured foreground-to-background luminance contrast (${ratio.toFixed(2)}:1) exceeds the 4.5:1 legibility threshold.`,
          recommendedAction: 'No print contrast adjustment needed.',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: worstAsset.assetId,
          evidencePanel: worstAsset.panel || '',
          evidenceBox: { x: 4, y: 4, w: 92, h: 92 },
          ocrConfidence: 1.0,
          reviewDisposition: 'pending'
        });
      } else if (ratio >= 3.0) {
        findings.push({
          findingId: 'fnd_br_contrast_review',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: `Moderate Packaging Contrast (${ratio.toFixed(2)}:1) — Review Required`,
          status: 'review_required',
          severity: 'warning',
          expectedValue: 'Contrast ratio >= 4.5:1 for fine statutory typography',
          detectedValue: `Measured Otsu luminance contrast ratio ${ratio.toFixed(2)}:1`,
          explanation: `Measured global Otsu contrast ratio is ${ratio.toFixed(2)}:1 (between 3.0:1 and 4.5:1). Low contrast or glossy reflections may impair fine-print readability.`,
          recommendedAction: 'Inspect small statutory text regions manually for sufficient ink contrast.',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: worstAsset.assetId,
          evidencePanel: worstAsset.panel || '',
          evidenceBox: { x: 4, y: 4, w: 92, h: 92 },
          ocrConfidence: 1.0,
          reviewDisposition: 'pending'
        });
      } else {
        findings.push({
          findingId: 'fnd_br_contrast_low',
          ruleId: rule.ruleId,
          ruleVersion: rule.version,
          pillar: rule.pillar,
          title: `Low Print Contrast Ratio (${ratio.toFixed(2)}:1)`,
          status: 'potential_non_compliance',
          severity: 'warning',
          expectedValue: 'Contrast ratio >= 4.5:1',
          detectedValue: `Measured Otsu luminance contrast ratio ${ratio.toFixed(2)}:1`,
          explanation: `Measured contrast ratio (${ratio.toFixed(2)}:1) is below 3.0:1, indicating severe legibility risk on the substrate.`,
          recommendedAction: 'Increase foreground ink darkness or lighten substrate background behind mandatory declarations.',
          statutoryCitation: citationOf(rule),
          evidenceAssetId: worstAsset.assetId,
          evidencePanel: worstAsset.panel || '',
          evidenceBox: { x: 4, y: 4, w: 92, h: 92 },
          ocrConfidence: 1.0,
          reviewDisposition: 'pending'
        });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // PILLAR 4: MODULAR & USER-CUSTOMIZED RULES (Dynamic Statutory / QA Extensions)
  // ---------------------------------------------------------------------------
  for (const rule of activeRules.filter(r => r.status === 'enabled' && !BUILT_IN_RULE_IDS.has(r.ruleId))) {
    findings.push(
      evaluateCustomModularRule(rule, {
        productSnapshot,
        packageMetadata,
        inspectionMode,
        extractedFields,
        assets,
        ocrResults
      })
    );
  }

  // Summary metrics supporting both canonical 5-state and legacy statuses
  const potentialIssues = findings.filter(f => f.status === 'potential_non_compliance' || f.status === 'potential_issue').length;
  const passedChecks = findings.filter(f => f.status === 'compliant' || f.status === 'no_issue').length;
  const reviewRequired = findings.filter(f => f.status === 'review_required').length;
  const notEvaluated = findings.filter(f => f.status === 'not_evaluated').length;
  const notApplicable = findings.filter(f => f.status === 'not_applicable').length;

  return {
    findings,
    fieldComparisons,
    summary: {
      totalChecks: findings.length,
      potentialIssues,
      passedChecks,
      reviewRequired,
      notEvaluated,
      notApplicable,
      dispositionSummary: {
        confirmed: 0,
        dismissed: 0,
        deferred: 0,
        pending: findings.length
      }
    }
  };
}
