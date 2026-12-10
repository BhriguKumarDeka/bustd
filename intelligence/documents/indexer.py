from __future__ import annotations

import math
import os
from pathlib import Path
import re
from typing import Any, Dict, List

import pymupdf


_HEADING_RE = re.compile(
    r"^(?:rule\s+\d+[a-z()0-9]*|section\s+\d+|chapter\s+[ivxlcdm0-9]+|schedule\s+[ivxlcdm0-9]+|part\s+[ivxlcdm0-9]+|\d+\.\s+[A-Z].+)",
    re.I,
)
_STOPWORDS = {
    "the", "and", "of", "to", "in", "a", "an", "for", "or", "on", "by", "with",
    "is", "are", "be", "as", "that", "this", "from", "shall", "may", "any", "all",
}


def _tokenize(text: str) -> List[str]:
    return [
        tok
        for tok in re.findall(r"[a-z0-9]{2,}", text.lower())
        if tok not in _STOPWORDS
    ]


def _resolve_doc_path(file_path: str) -> Path:
    path = Path(file_path)
    if not path.exists():
        shared_dir = os.environ.get("SHARED_UPLOADS_DIR")
        if shared_dir:
            candidate = Path(shared_dir) / "knowledge" / path.name
            if candidate.exists():
                return candidate
            candidate_root = Path(shared_dir) / path.name
            if candidate_root.exists():
                return candidate_root
        raise FileNotFoundError(f"Regulatory document not found: {file_path}")
    return path


def extract_and_chunk_pdf(
    file_path: str,
    *,
    doc_id: str,
    title: str = "",
    max_chunk_chars: int = 900,
) -> Dict[str, Any]:
    """
    Extract text page-by-page from a statutory PDF while preserving page numbers
    and section/rule headings into searchable chunks.
    """
    path = _resolve_doc_path(file_path)
    doc = pymupdf.open(str(path))
    chunks: List[Dict[str, Any]] = []
    current_heading = "General Provision"
    chunk_counter = 1

    try:
        page_count = len(doc)
        for page_idx in range(page_count):
            page_num = page_idx + 1
            raw_text = doc[page_idx].get_text("text") or ""
            lines = [ln.strip() for ln in raw_text.splitlines() if ln.strip()]
            if not lines:
                continue

            buffer_lines: List[str] = []
            buffer_len = 0

            def _flush():
                nonlocal buffer_lines, buffer_len, chunk_counter
                if not buffer_lines:
                    return
                body = " ".join(buffer_lines).strip()
                if len(body) >= 20:
                    chunks.append(
                        {
                            "chunkId": f"{doc_id}_chk_{chunk_counter:03d}",
                            "docId": doc_id,
                            "docTitle": title or path.name,
                            "page": page_num,
                            "heading": current_heading,
                            "text": body,
                            "keywords": sorted(set(_tokenize(f"{current_heading} {body}")))[:25],
                        }
                    )
                    chunk_counter += 1
                buffer_lines = []
                buffer_len = 0

            for line in lines:
                if len(line) <= 120 and _HEADING_RE.match(line):
                    _flush()
                    current_heading = line
                    continue
                buffer_lines.append(line)
                buffer_len += len(line) + 1
                if buffer_len >= max_chunk_chars:
                    _flush()

            _flush()
    finally:
        doc.close()

    return {
        "schema_version": "1.0",
        "docId": doc_id,
        "title": title or path.stem.replace("_", " "),
        "pageCount": page_count,
        "chunkCount": len(chunks),
        "chunks": chunks,
    }


def search_regulatory_chunks(
    query: str,
    chunks: List[Dict[str, Any]],
    *,
    top_k: int = 5,
) -> List[Dict[str, Any]]:
    """
    Score regulatory chunks using lightweight BM25-inspired term overlap + heading boost.
    """
    q_tokens = _tokenize(query)
    if not q_tokens or not chunks:
        return []

    num_docs = len(chunks)
    df: Dict[str, int] = {}
    doc_tokens_list: List[List[str]] = []

    for chk in chunks:
        tokens = _tokenize(f"{chk.get('heading', '')} {chk.get('text', '')}")
        doc_tokens_list.append(tokens)
        for tok in set(tokens):
            df[tok] = df.get(tok, 0) + 1

    avg_len = sum(len(t) for t in doc_tokens_list) / max(1, num_docs)
    scored = []

    for idx, chk in enumerate(chunks):
        tokens = doc_tokens_list[idx]
        if not tokens:
            continue
        tf: Dict[str, int] = {}
        for tok in tokens:
            tf[tok] = tf.get(tok, 0) + 1

        heading_lower = (chk.get("heading") or "").lower()
        score = 0.0
        for q in set(q_tokens):
            if q not in tf:
                continue
            idf = math.log(1.0 + (num_docs - df[q] + 0.5) / (df[q] + 0.5))
            k1 = 1.2
            b = 0.75
            freq = tf[q]
            denom = freq + k1 * (1 - b + b * (len(tokens) / max(1.0, avg_len)))
            score += idf * ((freq * (k1 + 1)) / denom)
            if q in heading_lower:
                score += 0.45

        if score > 0:
            scored.append(
                {
                    "chunkId": chk.get("chunkId"),
                    "docId": chk.get("docId"),
                    "docTitle": chk.get("docTitle"),
                    "page": chk.get("page"),
                    "heading": chk.get("heading"),
                    "text": chk.get("text"),
                    "score": round(score, 4),
                }
            )

    scored.sort(key=lambda item: item["score"], reverse=True)
    return scored[:top_k]
