import http from 'http';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import express from 'express';
import { initDatabase, db } from './services/dbService.js';
import { getInitialSeedData, writeSampleAssets } from './data/seedData.js';

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createSolidTestPng(width, height) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height);
  const idat = zlib.deflateSync(raw);

  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0))
  ]);
}

import productsRouter from './routes/products.js';
import inspectionsRouter from './routes/inspections.js';
import rulesRouter from './routes/rules.js';
import knowledgeRouter from './routes/knowledge.js';
import auditRouter from './routes/audit.js';
import systemRouter from './routes/system.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOADS_DIR = path.join(__dirname, 'uploads');

async function runTestSuite() {
  console.log('--- STARTING BUSTD E2E VERIFICATION ---');

  writeSampleAssets();
  await initDatabase();

  await db.ensureSeeded(getInitialSeedData);

  const app = express();
  app.use(express.json());
  app.use('/uploads', express.static(UPLOADS_DIR));
  app.use('/api/products', productsRouter);
  app.use('/api/inspections', inspectionsRouter);
  app.use('/api/rules', rulesRouter);
  app.use('/api/knowledge', knowledgeRouter);
  app.use('/api/audit-events', auditRouter);
  app.use('/api/system', systemRouter);

  const CLIENT_DIST = path.join(__dirname, '..', 'client', 'dist');
  if (fs.existsSync(CLIENT_DIST)) {
    app.use(express.static(CLIENT_DIST));
  }

  const server = app.listen(0);
  const port = server.address().port;
  console.log(`Test server running on port ${port}`);

  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. System Status
    const statusRes = await fetch(`${baseUrl}/api/system/status`);
    const statusData = await statusRes.json();
    console.log('✓ System Status:', statusData.data.appName, '| Storage:', statusData.data.storage.mode);

    // 2. Products List
    const prodsRes = await fetch(`${baseUrl}/api/products`);
    const prodsData = await prodsRes.json();
    console.log(`✓ Products Count: ${prodsData.total}`);
    if (prodsData.total === 0) throw new Error('No seeded products found');

    // 3. Rules List
    const rulesRes = await fetch(`${baseUrl}/api/rules`);
    const rulesData = await rulesRes.json();
    console.log(`✓ Rules Count: ${rulesData.total}`);
    if (rulesData.total < 5) throw new Error('Less than 5 rules found');

    // 4. Toggle Rule
    const ruleToToggle = rulesData.data[0];
    const toggleRes = await fetch(`${baseUrl}/api/rules/${ruleToToggle.ruleId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'disabled' })
    });
    const toggled = await toggleRes.json();
    console.log(`✓ Toggled Rule ${ruleToToggle.ruleId} to ${toggled.data.status}`);
    // Toggle back
    await fetch(`${baseUrl}/api/rules/${ruleToToggle.ruleId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'enabled' })
    });

    // 5. Inspections List
    const inspListRes = await fetch(`${baseUrl}/api/inspections`);
    const inspListData = await inspListRes.json();
    console.log(`✓ Inspections Count: ${inspListData.total}`);
    const demoInsp = inspListData.data[0];
    console.log(`✓ Seeded Demo Inspection: ${demoInsp.inspectionNumber} | Issues: ${demoInsp.summary.potentialIssues} | Reviews: ${demoInsp.summary.reviewRequired}`);

    // 6. Test New Inspection Flow
    console.log('\n--- TESTING COMPLETE USER JOURNEY (CREATE -> ANALYZE -> REVIEW -> FINALIZE -> REPORT) ---');
    const newInspRes = await fetch(`${baseUrl}/api/inspections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: prodsData.data[0].id, samplePreset: 'pen' })
    });
    const newInsp = await newInspRes.json();
    console.log(`✓ Created New Inspection: ${newInsp.data.inspectionNumber} with ${newInsp.data.assets.length} assets`);

    // 7. Run Analysis
    const analyzeRes = await fetch(`${baseUrl}/api/inspections/${newInsp.data.id}/analyze`, {
      method: 'POST'
    });
    const analyzed = await analyzeRes.json();
    console.log(`✓ Analysis Complete: ${analyzed.data.findings.length} findings generated.`);
    console.log(`   - Potential Issues: ${analyzed.data.summary.potentialIssues}`);
    console.log(`   - Review Required: ${analyzed.data.summary.reviewRequired}`);
    console.log(`   - Checks Passed: ${analyzed.data.summary.passedChecks}`);

    // 8. Test Reviewer Disposition (Confirm finding)
    const issueFinding = analyzed.data.findings.find(
      f => f.status === 'potential_issue' || f.status === 'potential_non_compliance'
    );
    if (issueFinding) {
      const confirmRes = await fetch(`${baseUrl}/api/inspections/${newInsp.data.id}/findings/${issueFinding.findingId}/review`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'confirmed', notes: 'Verified mismatch with engineering master' })
      });
      const confirmed = await confirmRes.json();
      console.log(`✓ Finding ${issueFinding.findingId} Confirmed: disposition = ${confirmed.updatedFinding.reviewDisposition}`);
    }

    // 9. Test Dismissal with mandatory reason
    const dismissFinding = analyzed.data.findings.find(f => f.findingId !== issueFinding?.findingId);
    if (dismissFinding) {
      // Test without reason (should fail)
      const failDismiss = await fetch(`${baseUrl}/api/inspections/${newInsp.data.id}/findings/${dismissFinding.findingId}/review`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'dismissed', dismissReason: '' })
      });
      if (failDismiss.status === 400) {
        console.log('✓ Validation Invariant: Dismissal rejected when reason is missing (HTTP 400)');
      }
      // With reason (should pass)
      const okDismiss = await fetch(`${baseUrl}/api/inspections/${newInsp.data.id}/findings/${dismissFinding.findingId}/review`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'dismissed', dismissReason: 'Acceptable promo sticker variant per legal notice' })
      });
      const dismissed = await okDismiss.json();
      console.log(`✓ Finding ${dismissFinding.findingId} Dismissed with reason: "${dismissed.updatedFinding.dismissReason}"`);
    }

    // 10. Field Correction
    const correctRes = await fetch(`${baseUrl}/api/inspections/${newInsp.data.id}/fields/consumer_care/correct`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ correctedValue: 'Ph: 1800-209-1234, Email: customercare@reynoldspens.in', status: 'corrected' })
    });
    const corrected = await correctRes.json();
    console.log('✓ Field Correction Applied:', corrected.data.extractedFields.consumer_care.reviewerCorrection);

    // 11. Finalize Inspection
    const finalizeRes = await fetch(`${baseUrl}/api/inspections/${newInsp.data.id}/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        decision: 'returned_for_revision',
        notes: 'Pre-production packaging dieline returned to agency for price and net count correction.'
      })
    });
    const finalized = await finalizeRes.json();
    console.log(`✓ Inspection Finalized: Decision = ${finalized.data.finalDecision}`);

    // 12. Report Generation (PDF Stream)
    const reportPdfRes = await fetch(`${baseUrl}/api/inspections/${newInsp.data.id}/report?format=pdf`);
    const pdfBuf = await reportPdfRes.arrayBuffer();
    console.log(`✓ Downloaded PDF Report: ${pdfBuf.byteLength} bytes generated with PDFKit`);

    // 13. Audit Events Check
    const auditRes = await fetch(`${baseUrl}/api/audit-events?inspectionId=${newInsp.data.id}`);
    const auditData = await auditRes.json();
    console.log(`✓ Audit Events Count for Inspection: ${auditData.total} events recorded`);

    // 14. M0 Verification: Statutory-Only Inspection + Dimensions + Real Multipart Upload + Delete Cleanup
    console.log('\n--- TESTING M0 FOUNDATION (STATUTORY-ONLY + DIMENSIONS + MULTIPART UPLOAD) ---');
    const statInspRes = await fetch(`${baseUrl}/api/inspections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productId: null,
        packFormat: 'Stand-Up Pouch',
        packageMetadata: {
          productName: 'Sample Mixture 150g',
          packageShape: 'pouch_sachet',
          dimensions: {
            width: 110,
            height: 165,
            depth: 45,
            unit: 'mm',
            pdpWidth: 110,
            pdpHeight: 165
          }
        }
      })
    });
    const statInsp = await statInspRes.json();
    if (!statInsp.success || statInsp.data.inspectionMode !== 'statutory_only') {
      throw new Error('Expected statutory_only inspection when productId is null');
    }
    if (statInsp.data.packageMetadata?.dimensions?.pdpAreaSqCm !== 181.5) {
      throw new Error(`Expected pdpAreaSqCm 181.5, got ${statInsp.data.packageMetadata?.dimensions?.pdpAreaSqCm}`);
    }
    console.log(`✓ Created Statutory-Only Inspection: ${statInsp.data.inspectionNumber} (PDP Area: ${statInsp.data.packageMetadata.dimensions.pdpAreaSqCm} sq.cm)`);

    // Upload real PNG binary via FormData ('files' field)
    const testPng = createSolidTestPng(640, 480);
    const form = new FormData();
    form.append('panel', 'back');
    form.append('files', new Blob([testPng], { type: 'image/png' }), 'test_pack_back.png');
    const uploadRes = await fetch(`${baseUrl}/api/inspections/${statInsp.data.id}/assets`, {
      method: 'POST',
      body: form
    });
    const uploaded = await uploadRes.json();
    if (!uploaded.success || uploaded.addedAssets?.length !== 1) {
      throw new Error('Expected addedAssets array with 1 uploaded asset');
    }
    const added = uploaded.addedAssets[0];
    if (added.dimensions?.width !== 640 || added.dimensions?.height !== 480) {
      throw new Error(`Expected real PNG dimensions 640x480, got ${JSON.stringify(added.dimensions)}`);
    }
    if (added.qualityPrecheck?.sharpness !== null || added.qualityPrecheck?.glare !== null) {
      throw new Error('Expected unmeasured sharpness/glare to be null rather than randomized');
    }
    console.log(`✓ Multipart Upload Contract & Real PNG Header Check: ${added.dimensions.width}x${added.dimensions.height}px (${added.qualityPrecheck.measurementSource})`);

    // Delete uploaded asset and ensure file cleanup
    const uploadedFilename = path.basename(added.storedPath);
    const delRes = await fetch(`${baseUrl}/api/inspections/${statInsp.data.id}/assets/${added.assetId}`, {
      method: 'DELETE'
    });
    const deleted = await delRes.json();
    if (!deleted.success || deleted.data.assets.length !== 0) {
      throw new Error('Expected asset deletion to empty inspection assets');
    }
    if (fs.existsSync(path.join(UPLOADS_DIR, uploadedFilename))) {
      throw new Error('Expected deleted upload file to be removed from disk');
    }
    console.log('✓ Asset Delete & Disk Cleanup Verified');

    // Re-upload 800x1000 PNG, analyze statutory-only, verify MST rules are not_applicable, and export PDF
    const form2 = new FormData();
    form2.append('panel', 'back');
    form2.append('files', new Blob([createSolidTestPng(800, 1000)], { type: 'image/png' }), 'test_pack_scan.png');
    const upload2Res = await fetch(`${baseUrl}/api/inspections/${statInsp.data.id}/assets`, {
      method: 'POST',
      body: form2
    });
    const uploaded2 = await upload2Res.json();
    const uploaded2Asset = uploaded2.addedAssets[0];

    // Verify live mode explicitly rejects with 503 if local Python vision is offline (never silently fakes mock)
    const liveProbeRes = await fetch(`${baseUrl}/api/system/status`);
    const liveProbe = await liveProbeRes.json();
    if (!liveProbe.data?.ocr?.visionServiceHealthy) {
      const offlineLiveRes = await fetch(`${baseUrl}/api/inspections/${statInsp.data.id}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'live' })
      });
      if (offlineLiveRes.status !== 503) {
        throw new Error(`Expected HTTP 503 when live vision is offline, got ${offlineLiveRes.status}`);
      }
      console.log('✓ Anti-Silent-Mock Invariant Verified: Live OCR returns HTTP 503 when Python vision is offline');
    }

    const statAnalyzeRes = await fetch(`${baseUrl}/api/inspections/${statInsp.data.id}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'demo' })
    });
    const statAnalyzed = await statAnalyzeRes.json();
    const mstNa = statAnalyzed.data.findings.filter(f => f.ruleId.startsWith('MST-') && f.status === 'not_applicable');
    if (mstNa.length < 2) {
      throw new Error('Expected MST rules to resolve as not_applicable in statutory_only mode');
    }
    const fontFinding = statAnalyzed.data.findings.find(f => f.ruleId === 'LM-FONT-006');
    if (!fontFinding || fontFinding.status !== 'not_evaluated' || !fontFinding.expectedValue.includes('2.5 mm')) {
      throw new Error(`Expected LM-FONT-006 abstention with 2.5 mm Rule 7 threshold, got: ${JSON.stringify(fontFinding)}`);
    }
    const contrastFinding = statAnalyzed.data.findings.find(f => f.ruleId === 'BR-CONT-102');
    if (!contrastFinding || contrastFinding.status !== 'not_evaluated') {
      throw new Error(`Expected BR-CONT-102 to abstain as not_evaluated without OpenCV metrics, got: ${JSON.stringify(contrastFinding)}`);
    }
    console.log(`✓ M3 5-State Abstention Verified: ${mstNa.length} MST not_applicable, LM-FONT-006 not_evaluated (2.5 mm band), BR-CONT-102 not_evaluated`);

    const knowDocsRes = await fetch(`${baseUrl}/api/knowledge/documents`);
    const knowDocs = await knowDocsRes.json();
    if (!knowDocs.success) throw new Error('Knowledge documents endpoint failed');
    console.log(`✓ Knowledge Registry Endpoint Verified (${knowDocs.total} uploaded reference PDFs)`);

    const previewRes = await fetch(`${baseUrl}/api/inspections/${statInsp.data.id}/assets/${uploaded2Asset.assetId}/preview`);
    if (previewRes.status !== 200) {
      throw new Error(`Expected asset preview 200 OK, got ${previewRes.status}`);
    }
    console.log('✓ M4 Asset Preview Route Verified');

    const statPdfRes = await fetch(`${baseUrl}/api/inspections/${statInsp.data.id}/report?format=pdf`);
    const statPdfBuf = Buffer.from(await statPdfRes.arrayBuffer());
    if (statPdfBuf.byteLength < 1000) {
      throw new Error('Expected valid PDF report for statutory-only inspection');
    }
    const hasEmbeddedImage = statPdfBuf.toString('latin1').includes('/Subtype /Image');
    if (!hasEmbeddedImage) {
      throw new Error('Expected annotated PDF report to embed uploaded packaging image (/Subtype /Image)');
    }
    console.log(`✓ M4 Visual Evidence PDF Verified: ${statPdfBuf.byteLength} bytes (embedded image XObject present)`);

    // Clean up test PNG from disk
    await fetch(`${baseUrl}/api/inspections/${statInsp.data.id}/assets/${uploaded2Asset.assetId}`, { method: 'DELETE' });

    // 15. Modular Custom Rule Creation, Dry-Run Test, Built-In Protection & Live Evaluation
    console.log('\n--- TESTING MODULAR CUSTOM RULES & GAZETTE CLAUSE PROPOSAL ---');
    const createCustomRuleRes = await fetch(`${baseUrl}/api/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ruleId: 'CUST-E2E-ORIGIN',
        name: 'Custom Origin Verification Rule',
        description: 'Ensures India origin phrase appears with >= 80% confidence.',
        pillar: 'legal_metrology',
        severity: 'warning',
        legalReference: 'G.S.R. 629(E) Rule 6(1)(aa)',
        minOcrConfidence: 0.80,
        ruleConfig: {
          evaluatorType: 'keyword_presence',
          targetPanel: 'back',
          patterns: ['Country of Origin', 'India'],
          matchMode: 'all'
        }
      })
    });
    const createdRuleData = await createCustomRuleRes.json();
    if (createCustomRuleRes.status !== 201 || !createdRuleData.success || !createdRuleData.data.isCustom) {
      throw new Error(`Expected custom rule creation (201), got: ${JSON.stringify(createdRuleData)}`);
    }
    console.log(`✓ Modular Custom Rule Created: ${createdRuleData.data.ruleId}`);

    const dryRunRes = await fetch(`${baseUrl}/api/rules/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ruleId: 'CUST-E2E-ORIGIN',
        sampleText: 'COUNTRY OF ORIGIN: INDIA\nMRP Rs. 50.00 (incl. of all taxes)',
        panel: 'back',
        confidence: 0.95
      })
    });
    const dryRunData = await dryRunRes.json();
    if (!dryRunData.success || dryRunData.data.status !== 'compliant') {
      throw new Error(`Expected dry-run compliant verdict, got: ${JSON.stringify(dryRunData)}`);
    }
    console.log(`✓ Modular Rule Sandbox Dry-Run Passed: ${dryRunData.data.status}`);

    // Re-analyze preset pen inspection to verify custom rule evaluates alongside built-in rules
    const customEvalRes = await fetch(`${baseUrl}/api/inspections/${newInsp.data.id}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'demo' })
    });
    const customEvalData = await customEvalRes.json();
    const customFinding = customEvalData.data.findings.find(f => f.ruleId === 'CUST-E2E-ORIGIN');
    if (!customFinding || customFinding.status !== 'compliant') {
      throw new Error(`Expected custom rule finding compliant on pen preset, got: ${JSON.stringify(customFinding)}`);
    }
    console.log(`✓ Modular Custom Rule Evaluated Inside Live Pipeline: ${customFinding.ruleId} -> ${customFinding.status}`);

    // Verify built-in rule delete protection & custom rule update/delete
    const delBuiltinRes = await fetch(`${baseUrl}/api/rules/LM-MRP-001`, { method: 'DELETE' });
    if (delBuiltinRes.status !== 400) {
      throw new Error(`Expected built-in rule delete rejection (400), got ${delBuiltinRes.status}`);
    }
    const patchCustomRes = await fetch(`${baseUrl}/api/rules/CUST-E2E-ORIGIN`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minOcrConfidence: 0.85, severity: 'critical' })
    });
    const patchedCustom = await patchCustomRes.json();
    if (!patchedCustom.success || patchedCustom.data.minOcrConfidence !== 0.85) {
      throw new Error('Expected custom rule minOcrConfidence update to 0.85');
    }
    const delCustomRes = await fetch(`${baseUrl}/api/rules/CUST-E2E-ORIGIN`, { method: 'DELETE' });
    if (!delCustomRes.ok) {
      throw new Error('Expected custom rule cleanup deletion to succeed');
    }
    console.log('✓ Built-In Rule Protected + Custom Rule Customized & Cleaned Up');

    // Verify proposeRulesFromDocument heuristic on real statutory clause text
    const { proposeRulesFromDocument } = await import('./services/knowledgeService.js');
    const sampleProposals = proposeRulesFromDocument({
      docId: 'doc_gazette_test',
      title: 'LM Amendment GSR 456(E) 2023',
      chunks: [
        {
          chunkId: 'c1',
          docId: 'doc_gazette_test',
          docTitle: 'LM Amendment GSR 456(E) 2023',
          page: 3,
          heading: 'Rule 6(1)(f) Proviso',
          text: 'Provided that in the case of an electronic product, the package shall inform the consumers to scan the QR code for the size and dimension of the commodity.'
        }
      ]
    });
    if (!sampleProposals.length || !sampleProposals[0].ruleConfig?.patterns?.includes('QR code')) {
      throw new Error(`Expected proposed QR code rule draft, got: ${JSON.stringify(sampleProposals)}`);
    }
    console.log(`✓ Gazette Clause-to-Rule Extractor Verified: ${sampleProposals[0].name} (from ${sampleProposals[0].sourceDocument.title})`);

    // 16. Frontend Assets Verification
    const indexHtmlRes = await fetch(`${baseUrl}/`);
    const htmlText = await indexHtmlRes.text();
    console.log(`✓ Frontend SPA Serving: ${indexHtmlRes.status} OK (HTML size: ${htmlText.length} bytes, contains title: ${htmlText.includes('BUSTD')})`);

    console.log('\n=================================================');
    console.log('  ALL E2E ACCEPTANCE TESTS PASSED SUCCESSFULLY!  ');
    console.log('=================================================');
  } catch (err) {
    console.error('✗ TEST FAILED:', err);
    process.exitCode = 1;
  } finally {
    server.close();
  }
}

runTestSuite();
