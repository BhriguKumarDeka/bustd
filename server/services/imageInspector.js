import fs from 'fs';
import path from 'path';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function parsePngDimensions(buf) {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  const chunkType = buf.subarray(12, 16).toString('ascii');
  if (chunkType !== 'IHDR') return null;
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

function parseJpegDimensions(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    // Skip padding FF bytes and standalone markers (SOI, TEM, RST0-RST7)
    if (marker === 0xff || marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      offset += 2;
      continue;
    }
    if (offset + 4 > buf.length) break;
    const segmentLength = buf.readUInt16BE(offset + 2);
    if (segmentLength < 2) break;

    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);

    if (isSof && offset + 9 <= buf.length) {
      return {
        height: buf.readUInt16BE(offset + 5),
        width: buf.readUInt16BE(offset + 7)
      };
    }

    offset += 2 + segmentLength;
  }
  return null;
}

function parseWebpDimensions(buf) {
  if (buf.length < 30) return null;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') {
    return null;
  }
  const chunk = buf.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8 ' && buf.length >= 30) {
    // Keyframe start code 9d 01 2a at bytes 23..25
    if (buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      return {
        width: buf.readUInt16LE(26) & 0x3fff,
        height: buf.readUInt16LE(28) & 0x3fff
      };
    }
  } else if (chunk === 'VP8L' && buf.length >= 25) {
    if (buf[20] === 0x2f) {
      const b0 = buf[21];
      const b1 = buf[22];
      const b2 = buf[23];
      const b3 = buf[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      return { width, height };
    }
  } else if (chunk === 'VP8X' && buf.length >= 30) {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { width, height };
  }
  return null;
}

function parseSvgDimensions(buf) {
  const text = buf.toString('utf8', 0, Math.min(buf.length, 4096));
  const viewBoxMatch = text.match(/viewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i);
  if (viewBoxMatch) {
    return {
      width: Math.round(Number(viewBoxMatch[1])),
      height: Math.round(Number(viewBoxMatch[2]))
    };
  }
  const widthMatch = text.match(/\bwidth\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i);
  const heightMatch = text.match(/\bheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i);
  if (widthMatch && heightMatch) {
    return {
      width: Math.round(Number(widthMatch[1])),
      height: Math.round(Number(heightMatch[1]))
    };
  }
  return null;
}

/**
 * Extracts real pixel dimensions and pre-OCR readiness metrics from an uploaded asset file.
 * Never invents randomized sharpness or glare scores; those remain null until measured by vision analysis.
 */
export function inspectAssetFile(filePath, mimeType = '') {
  const ext = path.extname(filePath).toLowerCase();
  const stat = fs.statSync(filePath);
  const buf = fs.readFileSync(filePath);

  let dimensions = null;
  let assetKind = 'raster';

  if (ext === '.png' || mimeType === 'image/png') {
    dimensions = parsePngDimensions(buf);
  } else if (ext === '.jpg' || ext === '.jpeg' || mimeType === 'image/jpeg') {
    dimensions = parseJpegDimensions(buf);
  } else if (ext === '.webp' || mimeType === 'image/webp') {
    dimensions = parseWebpDimensions(buf);
  } else if (ext === '.svg' || mimeType === 'image/svg+xml') {
    assetKind = 'vector';
    dimensions = parseSvgDimensions(buf);
  } else if (ext === '.pdf' || mimeType === 'application/pdf') {
    assetKind = 'document';
  }

  const width = dimensions?.width ?? null;
  const height = dimensions?.height ?? null;

  if (assetKind === 'document') {
    return {
      sizeBytes: stat.size,
      dimensions: { width: null, height: null },
      qualityPrecheck: {
        sharpness: null,
        glare: null,
        resolutionOk: stat.size > 0,
        measurementSource: 'node_document_header',
        status: stat.size > 0 ? 'ready_for_ocr' : 'invalid_file'
      }
    };
  }

  if (assetKind === 'vector') {
    return {
      sizeBytes: stat.size,
      dimensions: { width: width || 600, height: height || 900 },
      qualityPrecheck: {
        sharpness: null,
        glare: null,
        resolutionOk: true,
        measurementSource: 'node_vector_header',
        status: 'ready_for_ocr'
      }
    };
  }

  const hasValidDims = Boolean(width && height && width > 0 && height > 0);
  const resolutionOk = hasValidDims && Math.min(width, height) >= 480 && width * height >= 300000;

  return {
    sizeBytes: stat.size,
    dimensions: { width, height },
    qualityPrecheck: {
      sharpness: null,
      glare: null,
      resolutionOk,
      measurementSource: 'node_raster_header',
      status: !hasValidDims
        ? 'unverified_dimensions'
        : resolutionOk
        ? 'ready_for_ocr'
        : 'low_resolution_warning'
    }
  };
}
