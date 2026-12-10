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
