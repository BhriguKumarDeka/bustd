import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import PDFDocument from 'pdfkit';
import { inspectAssetFile } from './imageInspector.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');

function resolveUploadDiskPath(storedPath) {
  if (!storedPath) return null;
  if (storedPath.startsWith('/uploads/')) {
    return path.join(UPLOADS_DIR, path.basename(storedPath));
  }
  return path.resolve(storedPath);
}

async function fetchRenderedPngFromPython(filePath) {
  const visionUrl = (process.env.VISION_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${visionUrl}/v1/vision/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file_path: filePath, max_edge: 1200 }),
      signal: controller.signal
    });
    if (!res.ok) return null;
    const arrBuf = await res.arrayBuffer();
    const width = Number(res.headers.get('x-image-width')) || null;
    const height = Number(res.headers.get('x-image-height')) || null;
    return { buffer: Buffer.from(arrBuf), width, height };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function loadEmbeddableImage(asset) {
  const diskPath = resolveUploadDiskPath(asset?.storedPath);
  if (!diskPath || !fs.existsSync(diskPath)) return null;

  const ext = path.extname(diskPath).toLowerCase();
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') {
    const info = inspectAssetFile(diskPath, asset.mimeType);
    return {
      source: fs.readFileSync(diskPath),
      width: info.dimensions?.width || asset.dimensions?.width || 800,
      height: info.dimensions?.height || asset.dimensions?.height || 600
    };
  }

  // Rasterize PDF / WEBP / SVG via Python vision service when available
  const rendered = await fetchRenderedPngFromPython(diskPath);
  if (rendered?.buffer) {
    return {
      source: rendered.buffer,
      width: rendered.width || asset.dimensions?.width || 800,
      height: rendered.height || asset.dimensions?.height || 600
    };
  }

  return null;
}

function verdictStyle(status, colors) {
  if (status === 'potential_issue' || status === 'potential_non_compliance') {
    return { color: colors.red, label: 'POTENTIAL ISSUE' };
  }
  if (status === 'review_required') {
    return { color: colors.amber, label: 'REVIEW REQUIRED' };
  }
  if (status === 'not_evaluated') {
    return { color: colors.blue, label: 'NOT EVALUATED' };
  }
  if (status === 'not_applicable') {
    return { color: colors.muted, label: 'NOT APPLICABLE' };
  }
  if (status === 'compliant') {
    return { color: colors.green, label: 'COMPLIANT' };
  }
  return { color: colors.green, label: 'NO ISSUE' };
}

function processingModeLabel(mode) {
  if (mode === 'live_paddleocr') return 'LIVE LOCAL PADDLEOCR';
  if (mode === 'cloud_vision_fallback') return 'CLOUD VISION FALLBACK';
  return 'OFFLINE DEMO FIXTURE';
}

export async function generateInspectionPdf(inspection, stream) {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 40,
    info: {
      Title: `BUSTD Inspection Report - ${inspection.inspectionNumber}`,
      Author: 'BUSTD Packaging Compliance Platform',
      Subject: 'Statutory Screening Audit Report'
    }
  });

  doc.pipe(stream);

  const colors = {
    charcoal: '#18181B',
    muted: '#71717A',
    lightBg: '#F4F4F5',
    border: '#E4E4E7',
    red: '#DC2626',
    green: '#16A34A',
    amber: '#D97706',
    blue: '#2563EB'
  };

  // Preload embeddable images before piping content synchronously
  const assets = inspection.assets || [];
  const preparedImages = await Promise.all(assets.map(a => loadEmbeddableImage(a)));

  // --- HEADER ---
  doc.rect(40, 40, 515, 66).fill('#FAFAF8');
  doc.rect(40, 40, 515, 66).stroke(colors.border);

  doc.fontSize(20).font('Helvetica-Bold').fillColor(colors.charcoal).text('BUSTD', 55, 50);
  doc.fontSize(9).font('Helvetica').fillColor(colors.red).text('• SPOT THE RED FLAGS', 135, 56);
  doc.fontSize(8).font('Helvetica').fillColor(colors.muted).text('AI-Assisted Packaging Compliance & Statutory Evidence Report', 55, 74);
  doc.fontSize(7.5).font('Helvetica-Bold').fillColor(colors.blue).text(
    `PROCESSING MODE: ${processingModeLabel(inspection.processingMode)}${inspection.ocrProvider ? ` (${inspection.ocrProvider})` : ''}`,
    55,
    88
  );

  doc.fontSize(8).font('Helvetica-Bold').fillColor(colors.charcoal).text(`REPORT REF: ${inspection.inspectionNumber}`, 335, 50, { align: 'right', width: 205 });
  doc.fontSize(8).font('Helvetica').fillColor(colors.muted).text(`Generated: ${new Date().toLocaleString('en-IN')}`, 335, 64, { align: 'right', width: 205 });
  doc.fontSize(8).font('Helvetica').fillColor(colors.muted).text(`Inspector: ${inspection.inspector?.name || 'QA Lead'}`, 335, 78, { align: 'right', width: 205 });

  doc.y = 120;

  // --- EXECUTIVE SCREENING STATUS BADGE ---
  let statusBg = colors.amber;
  let statusText = 'ACTION REQUIRED / REVIEW PENDING';
  if (inspection.finalDecision === 'approved') {
    statusBg = colors.green;
    statusText = 'APPROVED - ALL FINDINGS RESOLVED';
  } else if (inspection.finalDecision === 'returned_for_revision') {
    statusBg = colors.red;
    statusText = 'RETURNED FOR REVISION - CRITICAL RED FLAGS';
  } else if (inspection.summary?.potentialIssues > 0) {
    statusBg = colors.red;
    statusText = `POTENTIAL ISSUES DETECTED (${inspection.summary.potentialIssues} RED FLAGS)`;
  }

  doc.rect(40, doc.y, 515, 30).fill(statusBg);
  doc.fontSize(10).font('Helvetica-Bold').fillColor('#FFFFFF').text(`OVERALL SCREENING OUTCOME: ${statusText}`, 50, doc.y + 10);
  doc.y += 40;

  // --- SECTION 1: PRODUCT & PACKAGE METADATA ---
  const hasMaster = Boolean(inspection.productSnapshot && inspection.productSnapshot.sku);
  const pkgMeta = inspection.packageMetadata || {};
  const dims = pkgMeta.dimensions || {};
  const dimText = [dims.width, dims.height, dims.depth].some(v => v !== null && v !== undefined)
    ? `${dims.width ?? '-'} × ${dims.height ?? '-'} × ${dims.depth ?? '-'} ${dims.unit || 'mm'} (${pkgMeta.packageShape || 'unspecified'})`
    : `Dimensions not supplied (${pkgMeta.packageShape || inspection.packFormat || 'Tuck-End Carton'})`;

  doc.fontSize(12).font('Helvetica-Bold').fillColor(colors.charcoal).text(
    hasMaster ? '1. Product Master & Package Baseline' : '1. Package Profile (Statutory-Only Screening)',
    40,
    doc.y
  );
  doc.y += 6;
  doc.rect(40, doc.y, 515, 1).fill(colors.border);
  doc.y += 10;

  const prod = inspection.productSnapshot || {};
  const metaStartX = 45;
  const colW = 250;
  let metaY = doc.y;

  const renderMetaItem = (label, value, x, y) => {
    doc.fontSize(8).font('Helvetica-Bold').fillColor(colors.muted).text(label.toUpperCase(), x, y);
    doc.fontSize(9).font('Helvetica').fillColor(colors.charcoal).text(String(value || 'N/A'), x, y + 10, { width: colW - 10 });
  };

  if (hasMaster) {
    renderMetaItem('Product Name', prod.name, metaStartX, metaY);
    renderMetaItem('Stock Keeping Unit (SKU)', prod.sku, metaStartX + colW, metaY);
    metaY += 30;

    renderMetaItem('Brand / Category', `${prod.brand || 'N/A'} • ${prod.category || 'N/A'}`, metaStartX, metaY);
    renderMetaItem('Authoritative MRP', `₹${Number(prod.mrp || 0).toFixed(2)}`, metaStartX + colW, metaY);
    metaY += 30;

    renderMetaItem('Declared Net Quantity', prod.netQuantity, metaStartX, metaY);
    renderMetaItem('Country of Origin', prod.countryOfOrigin, metaStartX + colW, metaY);
    metaY += 30;

    renderMetaItem('Manufacturer Address', prod.manufacturer, metaStartX, metaY);
    renderMetaItem('Package Geometry', dimText, metaStartX + colW, metaY);
    metaY += 36;
  } else {
    renderMetaItem('Package / Product Label', pkgMeta.productName || 'Standalone Package Inspection', metaStartX, metaY);
    renderMetaItem('Inspection Mode', `Statutory-Only (${processingModeLabel(inspection.processingMode)})`, metaStartX + colW, metaY);
    metaY += 30;

    renderMetaItem('Pack Format & Category', `${pkgMeta.packFormat || inspection.packFormat || 'N/A'} • ${pkgMeta.productCategory || 'General'}`, metaStartX, metaY);
    renderMetaItem('Package Geometry', dimText, metaStartX + colW, metaY);
    metaY += 36;
  }

  doc.y = metaY;

  // --- SECTION 2: COMPLIANCE ASSESSMENT SUMMARY ---
  doc.y += 5;
  doc.fontSize(12).font('Helvetica-Bold').fillColor(colors.charcoal).text('2. Compliance Assessment Summary', 40, doc.y);
  doc.y += 6;
  doc.rect(40, doc.y, 515, 1).fill(colors.border);
  doc.y += 10;

  const sum = inspection.summary || {};
  const cardW = 96;
  const cardH = 44;
  const startX = 40;
  const spacing = 8.5;

  const renderSummaryCard = (label, val, color, x) => {
    doc.rect(x, doc.y, cardW, cardH).fill(colors.lightBg);
    doc.rect(x, doc.y, cardW, cardH).stroke(colors.border);
    doc.fontSize(15).font('Helvetica-Bold').fillColor(color).text(String(val), x + 10, doc.y + 7);
    doc.fontSize(7.5).font('Helvetica').fillColor(colors.muted).text(label, x + 10, doc.y + 27);
  };

  const cardY = doc.y;
  renderSummaryCard('Total Evaluated', sum.totalChecks || 0, colors.charcoal, startX);
  renderSummaryCard('Potential Issues', sum.potentialIssues || 0, colors.red, startX + (cardW + spacing));
  renderSummaryCard('Review Required', sum.reviewRequired || 0, colors.amber, startX + (cardW + spacing) * 2);
  renderSummaryCard('Verified / Pass', sum.passedChecks || 0, colors.green, startX + (cardW + spacing) * 3);
  renderSummaryCard('Not Eval / N/A', (sum.notEvaluated || 0) + (sum.notApplicable || 0), colors.blue, startX + (cardW + spacing) * 4);

  doc.y = cardY + cardH + 16;

  // --- SECTION 3: ANNOTATED PACKAGING EVIDENCE PANELS ---
  const findings = inspection.findings || [];
  if (assets.length > 0) {
    if (doc.y > 470) {
      doc.addPage();
      doc.y = 40;
    }

    doc.fontSize(12).font('Helvetica-Bold').fillColor(colors.charcoal).text('3. Annotated Visual Evidence Panels', 40, doc.y);
    doc.y += 6;
    doc.rect(40, doc.y, 515, 1).fill(colors.border);
    doc.y += 10;

    for (let idx = 0; idx < assets.length; idx++) {
      const asset = assets[idx];
      const imgData = preparedImages[idx];
      const assetFindings = findings.filter(
        f => f.evidenceAssetId === asset.assetId && f.evidenceBox && f.evidenceBox.w > 0 && f.evidenceBox.h > 0
      );

      if (doc.y > 460) {
        doc.addPage();
        doc.y = 40;
      }

      const qp = asset.qualityPrecheck || {};
      const metricBits = [
        `Panel: ${(asset.panel || 'front').toUpperCase()}`,
        asset.originalFilename,
        asset.dimensions?.width && asset.dimensions?.height ? `${asset.dimensions.width}×${asset.dimensions.height}px` : null,
        qp.contrastRatio !== null && qp.contrastRatio !== undefined ? `Contrast: ${qp.contrastRatio}:1` : null,
        qp.sharpness !== null && qp.sharpness !== undefined ? `Sharpness: ${qp.sharpness}` : null
      ].filter(Boolean).join('  •  ');

      doc.fontSize(8.5).font('Helvetica-Bold').fillColor(colors.charcoal).text(metricBits, 44, doc.y, { width: 505 });
      doc.y += 14;

      if (imgData?.source) {
        const maxFrameW = 495;
        const maxFrameH = 240;
        const srcW = Math.max(1, imgData.width || 800);
        const srcH = Math.max(1, imgData.height || 600);
        const scale = Math.min(maxFrameW / srcW, maxFrameH / srcH);
        const drawW = Math.round(srcW * scale);
        const drawH = Math.round(srcH * scale);
        const drawX = 45 + Math.round((maxFrameW - drawW) / 2);
        const drawY = doc.y;

        doc.rect(40, drawY - 4, 515, drawH + 8).fill('#FAFAFA');
        doc.rect(40, drawY - 4, 515, drawH + 8).stroke(colors.border);

        doc.image(imgData.source, drawX, drawY, { width: drawW, height: drawH });

        // Vector annotation overlays matching exact % coordinates
        assetFindings.forEach((f, fIdx) => {
          const box = f.evidenceBox;
          const { color } = verdictStyle(f.status, colors);
          const bx = drawX + (box.x / 100) * drawW;
          const by = drawY + (box.y / 100) * drawH;
          const bw = Math.max(8, (box.w / 100) * drawW);
          const bh = Math.max(8, (box.h / 100) * drawH);

          doc.save();
          doc.lineWidth(1.6).strokeColor(color).rect(bx, by, bw, bh).stroke();

          const tagLabel = `${f.ruleId}`;
          const tagW = Math.min(90, tagLabel.length * 5.2 + 8);
          const tagY = Math.max(drawY, by - 11);
          doc.rect(bx, tagY, tagW, 11).fill(color);
          doc.fontSize(6.5).font('Helvetica-Bold').fillColor('#FFFFFF').text(tagLabel, bx + 3, tagY + 2, {
            width: tagW - 4,
            lineBreak: false
          });
          doc.restore();
        });

        doc.y = drawY + drawH + 14;
      } else {
        // Fallback summary box when vector/document asset cannot be rasterized offline
        doc.rect(40, doc.y, 515, 36).fill(colors.lightBg);
        doc.rect(40, doc.y, 515, 36).stroke(colors.border);
        doc.fontSize(8).font('Helvetica-Oblique').fillColor(colors.muted).text(
          `Visual preview unavailable offline for ${asset.originalFilename} (${asset.mimeType}). ${assetFindings.length} spatial finding region(s) mapped below.`,
          50,
          doc.y + 12,
          { width: 495 }
        );
        doc.y += 46;
      }
    }
  }

  // --- SECTION 4: EVIDENCE-LINKED FINDINGS TABLE ---
  if (doc.y > 650) {
    doc.addPage();
    doc.y = 40;
  }

  doc.fontSize(12).font('Helvetica-Bold').fillColor(colors.charcoal).text('4. Detailed Evidence-Linked Findings & Reviewer Disposition', 40, doc.y);
  doc.y += 6;
  doc.rect(40, doc.y, 515, 1).fill(colors.border);
  doc.y += 10;

  if (findings.length === 0) {
    doc.fontSize(9).font('Helvetica-Oblique').fillColor(colors.muted).text('No automated findings generated.', 45, doc.y);
    doc.y += 20;
  } else {
    for (let i = 0; i < findings.length; i++) {
      const f = findings[i];

      if (doc.y > 630) {
        doc.addPage();
        doc.y = 40;
      }

      const { color: badgeColor, label: badgeLabel } = verdictStyle(f.status, colors);

      doc.rect(40, doc.y, 515, 20).fill('#F8F8F6');
      doc.rect(40, doc.y, 515, 20).stroke(colors.border);

      doc.fontSize(8).font('Helvetica-Bold').fillColor(badgeColor).text(`[ ${badgeLabel} ]`, 48, doc.y + 5);
      doc.fontSize(9).font('Helvetica-Bold').fillColor(colors.charcoal).text(`${f.title} (${f.ruleId} v${f.ruleVersion})`, 160, doc.y + 5, { width: 385, ellipsis: true });
      doc.y += 24;

      doc.fontSize(8).font('Helvetica-Bold').fillColor(colors.muted).text('EXPECTED VALUE / STANDARD:', 48, doc.y);
      doc.fontSize(8).font('Helvetica').fillColor(colors.charcoal).text(f.expectedValue || 'N/A', 48, doc.y + 10, { width: 495 });
      doc.y += 22;

      doc.fontSize(8).font('Helvetica-Bold').fillColor(colors.muted).text('DETECTED ARTWORK VALUE:', 48, doc.y);
      doc.fontSize(8).font('Helvetica').fillColor(
        f.status === 'potential_issue' || f.status === 'potential_non_compliance' ? colors.red : colors.charcoal
      ).text(f.detectedValue || 'Not detected', 48, doc.y + 10, { width: 495 });
      doc.y += 22;

      doc.fontSize(8).font('Helvetica-Bold').fillColor(colors.muted).text('EXPLANATION & EVIDENCE:', 48, doc.y);
      doc.fontSize(8).font('Helvetica').fillColor(colors.charcoal).text(f.explanation, 48, doc.y + 10, { width: 495 });
      doc.y += 28;

      if (f.statutoryCitation) {
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor(colors.muted).text(`CITATION: ${f.statutoryCitation}`, 48, doc.y, { width: 495 });
        doc.y += 12;
      }
      if (f.recommendedAction) {
        doc.fontSize(7.5).font('Helvetica-Oblique').fillColor(colors.charcoal).text(`NEXT ACTION: ${f.recommendedAction}`, 48, doc.y, { width: 495 });
        doc.y += 16;
      }

      const disp = (f.reviewDisposition || 'pending').toUpperCase();
      let dispColor = colors.muted;
      if (disp === 'CONFIRMED') dispColor = colors.red;
      if (disp === 'DISMISSED') dispColor = colors.green;
      if (disp === 'DEFERRED') dispColor = colors.amber;

      doc.rect(45, doc.y, 505, 20).fill('#FFFFFF');
      doc.rect(45, doc.y, 505, 20).stroke('#E4E4E7');
      doc.fontSize(8).font('Helvetica-Bold').fillColor(dispColor).text(`HUMAN DISPOSITION: ${disp}`, 52, doc.y + 5);
      if (f.dismissReason) {
        doc.fontSize(8).font('Helvetica').fillColor(colors.charcoal).text(`Reason: "${f.dismissReason}"`, 220, doc.y + 5, { width: 320, ellipsis: true });
      } else if (f.reviewerNotes) {
        doc.fontSize(8).font('Helvetica').fillColor(colors.charcoal).text(`Notes: "${f.reviewerNotes}"`, 220, doc.y + 5, { width: 320, ellipsis: true });
      }
      doc.y += 28;
    }
  }

  // --- SECTION 5: RETRIEVED SUPPLEMENTARY STATUTORY EXCERPTS ---
  if (inspection.retrievedProvisions?.length > 0) {
    if (doc.y > 640) {
      doc.addPage();
      doc.y = 40;
    }
    doc.fontSize(12).font('Helvetica-Bold').fillColor(colors.charcoal).text('5. Retrieved Supplementary Statutory References', 40, doc.y);
    doc.y += 6;
    doc.rect(40, doc.y, 515, 1).fill(colors.border);
    doc.y += 10;

    for (const prov of inspection.retrievedProvisions) {
      if (doc.y > 680) {
        doc.addPage();
        doc.y = 40;
      }
      doc.fontSize(8).font('Helvetica-Bold').fillColor(colors.charcoal).text(
        `${prov.docTitle || 'Statutory Document'} — Page ${prov.page || '?'} (${prov.heading || 'Clause'})`,
        45,
        doc.y,
        { width: 505 }
      );
      doc.y += 12;
      doc.fontSize(7.5).font('Helvetica').fillColor(colors.muted).text((prov.text || '').slice(0, 320), 45, doc.y, { width: 505 });
      doc.y += 26;
    }
  }

  // --- FINAL DECISION & SIGN-OFF ---
  if (doc.y > 650) {
    doc.addPage();
    doc.y = 40;
  }

  doc.y += 8;
  doc.fontSize(12).font('Helvetica-Bold').fillColor(colors.charcoal).text('6. Reviewer Final Sign-Off & Audit Trail', 40, doc.y);
  doc.y += 6;
  doc.rect(40, doc.y, 515, 1).fill(colors.border);
  doc.y += 10;

  doc.fontSize(9).font('Helvetica-Bold').fillColor(colors.charcoal).text(`Final Review Decision: ${(inspection.finalDecision || 'PENDING').toUpperCase()}`, 45, doc.y);
  doc.fontSize(8).font('Helvetica').fillColor(colors.muted).text(`Decision Recorded: ${inspection.finalDecisionAt || 'Not finalized yet'}`, 45, doc.y + 12);
  if (inspection.finalDecisionNotes) {
    doc.fontSize(8).font('Helvetica-Oblique').fillColor(colors.charcoal).text(`Reviewer Remarks: "${inspection.finalDecisionNotes}"`, 45, doc.y + 26, { width: 500 });
    doc.y += 40;
  } else {
    doc.y += 28;
  }

  if (doc.y > 700) {
    doc.addPage();
    doc.y = 40;
  }
  doc.y += 15;
  doc.rect(40, doc.y, 515, 45).fill('#F4F4F5');
  doc.fontSize(7).font('Helvetica-Bold').fillColor(colors.muted).text('LEGAL & DEMO SCREENING NOTICE:', 48, doc.y + 6);
  doc.fontSize(7).font('Helvetica').fillColor(colors.muted).text(
    'This document is an AI-assisted preliminary screening inspection report produced by BUSTD for pre-production packaging QA evaluation. It is NOT an official legal certificate, statutory clearance, or government enforcement decision. Adjudication of Legal Metrology compliance is subject to official inspection and physical verification by authorized regulatory officers.',
    48,
    doc.y + 16,
    { width: 495, lineGap: 1.5 }
  );

  doc.end();
}
