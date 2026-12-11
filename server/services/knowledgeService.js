import { db } from './dbService.js';

function tokenize(text) {
  return (String(text || '').toLowerCase().match(/[a-z0-9]{2,}/g) || []);
}

export function searchChunksLocal(query, chunks = [], topK = 5) {
  const qTokens = [...new Set(tokenize(query))];
  if (!qTokens.length || !chunks.length) return [];

  const scored = [];
  for (const chk of chunks) {
    const body = `${chk.heading || ''} ${chk.text || ''}`.toLowerCase();
    let score = 0;
    for (const tok of qTokens) {
      if (body.includes(tok)) {
        score += 1;
        if ((chk.heading || '').toLowerCase().includes(tok)) {
          score += 0.5;
        }
      }
    }
    if (score > 0) {
      scored.push({
        chunkId: chk.chunkId,
        docId: chk.docId,
        docTitle: chk.docTitle,
        page: chk.page,
        heading: chk.heading,
        text: chk.text,
        score: Number(score.toFixed(4))
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

export async function ingestStatutoryPdf({ docId, title, filePath }) {
  const visionUrl = (process.env.VISION_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);

  try {
    const res = await fetch(`${visionUrl}/v1/documents/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schema_version: '1.0',
        doc_id: docId,
        title,
        file_path: filePath
      }),
      signal: controller.signal
    });
    if (!res.ok) {
      const msg = await res.text();
      throw new Error(`Python document ingestion HTTP ${res.status}: ${msg}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function retrieveRelevantProvisions(query, topK = 4) {
  const allChunks = await db.getAllKnowledgeChunks();
  if (!allChunks || allChunks.length === 0) return [];

  const visionUrl = (process.env.VISION_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);

  try {
    const res = await fetch(`${visionUrl}/v1/documents/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, chunks: allChunks, top_k: topK }),
      signal: controller.signal
    });
    if (res.ok) {
      const data = await res.json();
      return data.hits || [];
    }
  } catch {
    // Fallback to deterministic local keyword scorer
  } finally {
    clearTimeout(timer);
  }

  return searchChunksLocal(query, allChunks, topK);
}

function isCleanEnglishClause(text = '') {
  const s = String(text || '');
  if (s.length < 40) return false;
  const asciiLetters = (s.match(/[a-zA-Z]/g) || []).length;
  const devanagariOrWeird = (s.match(/[\u0900-\u097F]/g) || []).length;
  return asciiLetters >= 30 && asciiLetters / Math.max(1, s.length) > 0.45 && devanagariOrWeird < 10;
}

const CLAUSE_HEURISTICS = [
  {
    match: /qr\s*code|electronic\s+product|size\s+and\s+dimension/i,
    title: 'Electronic Product QR Code Disclosure',
    pillar: 'legal_metrology',
    severity: 'warning',
    evaluatorType: 'keyword_presence',
    patterns: ['QR code', 'scan'],
    matchMode: 'any',
    targetPanel: 'back'
  },
  {
    match: /country\s+of\s+origin|imported|manufacture\s+or\s+assembly/i,
    title: 'Country of Origin / Assembly Declaration',
    pillar: 'legal_metrology',
    severity: 'critical',
    evaluatorType: 'keyword_presence',
    patterns: ['Country of Origin', 'Made in'],
    matchMode: 'any',
    targetPanel: 'back'
  },
  {
    match: /retail\s+sale\s+price|inclusive\s+of\s+all\s+taxes|mrp/i,
    title: 'Retail Sale Price & Tax-Inclusive Clause',
    pillar: 'legal_metrology',
    severity: 'critical',
    evaluatorType: 'keyword_presence',
    patterns: ['MRP', 'incl. of all taxes', 'inclusive of all taxes'],
    matchMode: 'any',
    targetPanel: 'all'
  },
  {
    match: /net\s+quantity|standard\s+unit|sold\s+by\s+number/i,
    title: 'Net Quantity SI / Piece Count Declaration',
    pillar: 'legal_metrology',
    severity: 'critical',
    evaluatorType: 'keyword_presence',
    patterns: ['Net Quantity', 'Net Qty', 'Net Wt'],
    matchMode: 'any',
    targetPanel: 'all'
  },
  {
    match: /combination\s+package|group\s+package|spare\s+part/i,
    title: 'Combination / Group Package Itemized Disclosure',
    pillar: 'legal_metrology',
    severity: 'warning',
    evaluatorType: 'keyword_presence',
    patterns: ['Net Quantity', 'N', 'MRP'],
    matchMode: 'any',
    targetPanel: 'back'
  },
  {
    match: /e-?commerce|sponsored\s+listing|dark\s+pattern|customer\s+care/i,
    title: 'Consumer & E-Commerce Transparency Disclosure',
    pillar: 'legal_metrology',
    severity: 'warning',
    evaluatorType: 'keyword_presence',
    patterns: ['Consumer Care', 'Email', 'Customer Care'],
    matchMode: 'any',
    targetPanel: 'back'
  },
  {
    match: /month\s+and\s+year|best\s+before|expiry|date\s+of\s+manufacture/i,
    title: 'Date of Manufacture / Best Before Declaration',
    pillar: 'legal_metrology',
    severity: 'warning',
    evaluatorType: 'regex_match',
    patterns: ['(Mfg|PKD|Best Before|Exp).*(\\d{2}/\\d{4}|[A-Za-z]{3}\\s*\\d{4})'],
    regex: '(Mfg|PKD|Best Before|Exp|Manufacture).*(\\d{2}/\\d{2,4}|[A-Za-z]{3}\\s*\\d{4})',
    targetPanel: 'all'
  }
];

export function draftRuleFromChunk(chunk, docTitle = '', idx = 0) {
  const text = String(chunk?.text || '').trim();
  const heading = String(chunk?.heading || 'Statutory Provision').trim();
  const matched = CLAUSE_HEURISTICS.find(h => h.match.test(`${heading} ${text}`));

  const fallbackTerms = Array.isArray(chunk?.keywords) && chunk.keywords.length
    ? chunk.keywords.filter(k => /^[a-z]{4,}$/i.test(k)).slice(0, 3)
    : ['declaration'];

  const slug = String(chunk?.docId || 'doc').replace(/[^a-z0-9]/gi, '').slice(-4).toUpperCase();

  return {
    ruleId: `CUST-${slug}-${String(idx + 1).padStart(2, '0')}`,
    name: matched ? matched.title : `${docTitle || 'Statutory'} — ${heading.slice(0, 42)}`,
    description: text.length > 260 ? `${text.slice(0, 257)}...` : text,
    pillar: matched?.pillar || 'legal_metrology',
    field: 'custom_statutory',
    severity: matched?.severity || 'warning',
    legalReference: `${docTitle || chunk?.docTitle || 'Uploaded Gazette'} — Page ${chunk?.page || 1} (${heading})`,
    provision: heading,
    minOcrConfidence: 0.80,
    requiresPhysicalDimensions: /principal\s+display\s+panel|height\s+of.*letter|table[-\s]?i|font\s+size/i.test(text),
    validationType: matched?.evaluatorType || 'keyword_presence',
    sourceDocument: {
      docId: chunk?.docId || null,
      title: docTitle || chunk?.docTitle || '',
      page: chunk?.page || 1,
      heading
    },
    ruleConfig: {
      evaluatorType: matched?.evaluatorType || 'keyword_presence',
      targetField: 'all_text',
      targetPanel: matched?.targetPanel || 'all',
      patterns: matched?.patterns || fallbackTerms,
      regex: matched?.regex || '',
      matchMode: matched?.matchMode || 'any',
      caseSensitive: false,
      missingVerdict: 'review_required'
    }
  };
}

export function proposeRulesFromDocument(doc, maxDrafts = 8) {
  if (!doc || !Array.isArray(doc.chunks)) return [];

  const englishChunks = doc.chunks.filter(chk => isCleanEnglishClause(chk.text));
  const pool = englishChunks.length > 0 ? englishChunks : doc.chunks;

  const mandatory = pool.filter(chk =>
    /\b(shall|must|provided that|required|declared|country of origin|qr code|retail sale price|net quantity|combination package|e-commerce|sponsored)\b/i.test(
      `${chk.heading || ''} ${chk.text || ''}`
    )
  );
  const candidates = mandatory.length > 0 ? mandatory : pool;

  const proposals = [];
  const seenNames = new Set();
  for (const chk of candidates) {
    const draft = draftRuleFromChunk(chk, doc.title, proposals.length);
    const dedupKey = draft.name.toLowerCase();
    if (seenNames.has(dedupKey)) continue;
    seenNames.add(dedupKey);
    proposals.push(draft);
    if (proposals.length >= maxDrafts) break;
  }

  return proposals;
}
