/**
 * M2 Declaration Intelligence & Multi-Panel Reconciliation Bridge
 * Delegates to Python /v1/declarations/extract when healthy, with a matching
 * deterministic JS reconciler for offline demo fixtures or Python-less fallback.
 */

const UNIT_MAP = {
  g: ['g', 1],
  gm: ['g', 1],
  gms: ['g', 1],
  gram: ['g', 1],
  grams: ['g', 1],
  kg: ['kg', 1000],
  kgs: ['kg', 1000],
  mg: ['mg', 0.001],
  ml: ['ml', 1],
  l: ['l', 1000],
  ltr: ['l', 1000],
  litre: ['l', 1000],
  n: ['N', 1],
  no: ['N', 1],
  nos: ['N', 1],
  u: ['N', 1],
  unit: ['N', 1],
  units: ['N', 1],
  pc: ['N', 1],
  pcs: ['N', 1],
  pen: ['N', 1],
  pens: ['N', 1],
  pencil: ['N', 1],
  pencils: ['N', 1]
};

const PANEL_PRIORITY = { back: 3, side: 2, additional: 1, front: 0 };

function parseMrpJs(text) {
  const hasCue = /\bm\.?\s*r\.?\s*p\.?\b|maximum\s+retail\s+price/i.test(text);
  const hasCurr = /(?:₹|rs\.?|inr)\s*\d|\d\s*\/-/i.test(text);
  const hasTax = /incl(?:usive)?\.?\s*(?:of\s*)?all\s*tax(?:es)?/i.test(text);
  if (!hasCue && !(hasCurr && hasTax)) return null;
  const m = text.match(/(?:₹|rs\.?|inr|m\.?\s*r\.?\s*p\.?\s*[:\-]?\s*(?:₹|rs\.?|inr)?)\s*(\d+(?:[.,]\d{1,2})?)/i);
  const numericValue = m ? Number(Number(m[1].replace(',', '.')).toFixed(2)) : null;
  return {
    numericValue,
    currency: 'INR',
    hasTaxClause: hasTax,
    hasCurrency: hasCurr || hasCue,
    formattedValue: numericValue !== null ? `₹${numericValue.toFixed(2)}` : text.trim()
  };
}

function parseQtyJs(text) {
  const hasCue = /\bnet\s*(?:qty|quantity|wt|weight|vol|volume|content)s?\b|\bnet\s*:/i.test(text);
  const m = text.match(/(\d+(?:\.\d+)?)\s*(kg|kgs|g|gm|gms|grams?|mg|ml|ltr|litre|l|nos?|n|units?|u|pcs?|pens?|pencils?)\b/i);
  if (!hasCue && !m) return null;
  if (!m) {
    const numOnly = text.match(/(\d+(?:\.\d+)?)/);
    return {
      numericValue: numOnly ? Number(numOnly[1]) : null,
      unit: null,
      baseValue: null,
      baseUnit: null,
      isValidSiOrCount: false,
      normalizedValue: text.trim()
    };
  }
  const numericValue = Number(m[1]);
  const [unit, mult] = UNIT_MAP[m[2].toLowerCase()] || [m[2], 1];
  const baseUnit = ['g', 'kg', 'mg'].includes(unit) ? 'g' : ['ml', 'l'].includes(unit) ? 'ml' : unit === 'N' ? 'N' : null;
  const baseValue = baseUnit ? Number((numericValue * mult).toFixed(4)) : null;
  return {
    numericValue,
    rawUnit: m[2],
    unit,
    baseValue,
    baseUnit,
    isValidSiOrCount: Boolean(UNIT_MAP[m[2].toLowerCase()]),
    normalizedValue: `${numericValue} ${unit}`
  };
}

function parseManufacturerJs(text) {
  const hasRole = /\b(mfd|manufactured|packed|mktd|marketed|imported)\s*\.?\s*by\b/i.test(text);
  const pinMatch = text.match(/(?:^|[\s,\-–:/])([1-9][0-9Oo]{2})\s?([0-9Oo]{3})(?=$|[\s,.)])/);
  const hasCorp = /\b(?:pvt\.?|private|ltd\.?|limited|llp|industries|foods|corp)\b/i.test(text);
  if (!hasRole && !(pinMatch && hasCorp)) return null;
  const pinCode = pinMatch ? `${pinMatch[1]}${pinMatch[2]}`.replace(/[Oo]/g, '0') : null;
  return {
    pinCode,
    hasPinCode: pinCode !== null,
    hasCorporateName: hasCorp || hasRole,
    normalizedValue: text.trim()
  };
}

function parseOriginJs(text) {
  const m = text.match(/(?:country\s+of\s+origin|made\s+in|product\s+of)\s*[:\-]?\s*([A-Za-z][A-Za-z\s]{1,40})/i);
  if (!m) return null;
  const country = m[1].split(/[.;,\n|]/)[0].trim();
  if (!country) return null;
  return { country, normalizedValue: country };
}

function parseCareJs(text) {
  const hasCue = /consumer\s*care|customer\s*care|complaint|feedback|helpline|toll\s*free|grievance/i.test(text);
  const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
  const phones = text.match(/(?:(?:\+91|0)[\s\-–]?)?(?:\d{2,5}[\s\-–]\d{3,4}[\s\-–]\d{3,4}|\d{3,5}[\s\-–]?\d{6,8}|\d{10,12})/g) || [];
  if (!hasCue && emails.length === 0 && phones.length === 0) return null;
  return {
    phones,
    emails,
    hasPhone: phones.length > 0,
    hasEmail: emails.length > 0,
    hasDegradedMarkers: /\?{2,}|illegible|unreadable|smudge/i.test(text),
    normalizedValue: text.trim()
  };
}

function sortRank(cand) {
  const high = cand.confidence >= 0.8 ? 1 : 0;
  const panel = PANEL_PRIORITY[cand.evidencePanel] ?? 0;
  return high * 100 + panel * 10 + cand.confidence;
}

export function reconcileDeclarationsLocal(ocrResults = []) {
  const candidatesByField = {};

  const pushCand = (fieldKey, assetRes, blk, normalized) => {
    const conf = Number(blk.confidence ?? 0);
    const isDegraded = Boolean(blk.isDegraded) || Boolean(normalized?.hasDegradedMarkers) || conf < 0.8;
    if (!candidatesByField[fieldKey]) candidatesByField[fieldKey] = [];
    candidatesByField[fieldKey].push({
      fieldKey,
      rawText: (blk.text || '').trim(),
      normalized,
      numericValue: blk.numericValue ?? normalized?.numericValue ?? null,
      unit: blk.unit ?? normalized?.unit ?? null,
      confidence: conf,
      isDegraded,
      evidenceAssetId: assetRes.assetId,
      evidencePanel: blk.sourcePanel || assetRes.panel || 'back',
      evidenceBox: blk.box || { x: 0, y: 0, w: 0, h: 0 },
      evidencePolygon: blk.polygon || null,
      extractionSource: 'deterministic_regex'
    });
  };

  for (const res of ocrResults) {
    for (const blk of res.blocks || []) {
      const text = (blk.text || '').trim();
      if (!text) continue;
      if (blk.fieldKey === 'brand_logo' || blk.blockType === 'brand_logo') {
        pushCand('brand_logo', res, blk, { normalizedValue: text });
        continue;
      }
      const mrp = parseMrpJs(text);
      if (mrp) pushCand('mrp', res, blk, mrp);
      const qty = parseQtyJs(text);
      if (qty) pushCand('net_quantity', res, blk, qty);
      const mfr = parseManufacturerJs(text);
      if (mfr) pushCand('manufacturer', res, blk, mfr);
      const origin = parseOriginJs(text);
      if (origin) pushCand('country_of_origin', res, blk, origin);
      const care = parseCareJs(text);
      if (care) pushCand('consumer_care', res, blk, care);
    }
  }

  const extractedFields = {};
  const conflicts = [];

  for (const [fieldKey, cands] of Object.entries(candidatesByField)) {
    const best = [...cands].sort((a, b) => sortRank(b) - sortRank(a))[0];
    let hasConflict = false;
    let conflictSummary = '';

    if (fieldKey === 'mrp') {
      const distinct = new Map();
      for (const c of cands) {
        if (c.numericValue !== null && c.numericValue !== undefined) {
          const k = Number(c.numericValue).toFixed(2);
          if (!distinct.has(k)) distinct.set(k, c);
        }
      }
      if (distinct.size > 1) {
        hasConflict = true;
        conflictSummary = `Cross-panel MRP discrepancy: ${[...distinct.entries()].map(([v, c]) => `${c.evidencePanel} ₹${v}`).join(' vs ')}`;
      }
    } else if (fieldKey === 'net_quantity') {
      const distinct = new Map();
      for (const c of cands) {
        if (c.normalized?.baseValue !== null && c.normalized?.baseValue !== undefined && c.normalized?.baseUnit) {
          const k = `${c.normalized.baseValue}_${c.normalized.baseUnit}`;
          if (!distinct.has(k)) distinct.set(k, c);
        }
      }
      if (distinct.size > 1) {
        hasConflict = true;
        conflictSummary = `Cross-panel Net Quantity discrepancy: ${[...distinct.values()].map(c => `${c.evidencePanel} ${c.normalized.normalizedValue}`).join(' vs ')}`;
      }
    } else if (fieldKey === 'country_of_origin') {
      const distinct = new Map();
      for (const c of cands) {
        const k = (c.normalized?.country || '').toLowerCase();
        if (k && !distinct.has(k)) distinct.set(k, c);
      }
      if (distinct.size > 1) {
        hasConflict = true;
        conflictSummary = `Cross-panel Country of Origin conflict: ${[...distinct.values()].map(c => `${c.evidencePanel} ${c.normalized.country}`).join(' vs ')}`;
      }
    }

    if (hasConflict) {
      conflicts.push({ fieldKey, summary: conflictSummary, panels: cands.map(c => c.evidencePanel) });
    }

    extractedFields[fieldKey] = {
      rawText: best.rawText,
      normalized: best.normalized,
      numericValue: best.numericValue,
      unit: best.unit,
      confidence: best.confidence,
      isDegraded: best.isDegraded,
      evidenceAssetId: best.evidenceAssetId,
      evidencePanel: best.evidencePanel,
      evidenceBox: best.evidenceBox,
      evidencePolygon: best.evidencePolygon,
      extractionSource: best.extractionSource,
      hasConflict,
      conflictSummary,
      candidates: cands.map(c => ({
        panel: c.evidencePanel,
        assetId: c.evidenceAssetId,
        rawText: c.rawText,
        numericValue: c.numericValue,
        unit: c.unit,
        confidence: c.confidence,
        box: c.evidenceBox,
        extractionSource: c.extractionSource
      })),
      status: hasConflict ? 'conflicting' : best.isDegraded ? 'uncertain' : 'detected'
    };
  }

  return {
    schema_version: '1.0',
    extractedFields,
    reconciliationSummary: {
      panelsAnalyzed: ocrResults.length,
      fieldsExtracted: Object.keys(extractedFields),
      conflictsDetected: conflicts.length,
      conflicts
    },
    llmStatus: { used: false, provider: 'groq', model: '', reason: 'Local deterministic reconciler' }
  };
}

export async function reconcileDeclarations({ ocrResults, processingMode, useLlmFallback = true }) {
  const visionUrl = (process.env.VISION_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');

  if (processingMode !== 'demo_fixture') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const res = await fetch(`${visionUrl}/v1/declarations/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schema_version: '1.0',
          ocr_results: ocrResults,
          use_llm_fallback: useLlmFallback
        }),
        signal: controller.signal
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Fallback cleanly to deterministic local JS reconciler if Python endpoint unavailable
    } finally {
      clearTimeout(timer);
    }
  }

  return reconcileDeclarationsLocal(ocrResults);
}
