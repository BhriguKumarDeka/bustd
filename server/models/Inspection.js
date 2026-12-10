import mongoose from 'mongoose';

const findingSchema = new mongoose.Schema({
  findingId: { type: String, required: true },
  ruleId: { type: String, required: true },
  ruleVersion: { type: String, default: '1.0.0' },
  pillar: { type: String, required: true },
  title: { type: String, required: true },
  status: {
    type: String,
    required: true,
    enum: [
      'potential_issue',
      'no_issue',
      'review_required',
      'compliant',
      'potential_non_compliance',
      'not_evaluated',
      'not_applicable'
    ]
  },
  severity: {
    type: String,
    required: true,
    enum: ['critical', 'warning', 'info']
  },
  expectedValue: { type: String, default: '' },
  detectedValue: { type: String, default: '' },
  explanation: { type: String, required: true },
  recommendedAction: { type: String, default: '' },
  statutoryCitation: { type: String, default: '' },
  evidenceAssetId: { type: String, default: '' },
  evidencePanel: { type: String, default: '' },
  evidenceBox: {
    x: { type: Number, default: 0 },
    y: { type: Number, default: 0 },
    w: { type: Number, default: 0 },
    h: { type: Number, default: 0 }
  },
  ocrConfidence: { type: Number, default: 0 },
  reviewDisposition: {
    type: String,
    enum: ['pending', 'confirmed', 'dismissed', 'deferred'],
    default: 'pending'
  },
  dismissReason: { type: String, default: '' },
  reviewerNotes: { type: String, default: '' },
  reviewedAt: { type: String, default: '' },
  reviewedBy: { type: String, default: '' }
}, { _id: false });

const assetSchema = new mongoose.Schema({
  assetId: { type: String, required: true },
  panel: { type: String, default: 'front' },
  originalFilename: { type: String, required: true },
  storedPath: { type: String, required: true },
  mimeType: { type: String, required: true },
  sizeBytes: { type: Number, default: 0 },
  dimensions: {
    width: { type: Number, default: null },
    height: { type: Number, default: null }
  },
  qualityPrecheck: {
    sharpness: { type: Number, default: null },
    glare: { type: Number, default: null },
    resolutionOk: { type: Boolean, default: true },
    measurementSource: { type: String, default: 'pending_vision_service' },
    status: { type: String, default: 'ready_for_ocr' }
  }
}, { _id: false });

const packageMetadataSchema = new mongoose.Schema({
  productName: { type: String, default: '' },
  brand: { type: String, default: '' },
  packFormat: { type: String, default: 'Tuck-End Carton' },
  packageShape: { type: String, default: 'rectangular_carton' },
  productCategory: { type: String, default: 'general_packaged_commodity' },
  material: { type: String, default: '' },
  orientation: { type: String, default: 'portrait' },
  dimensions: {
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    depth: { type: Number, default: null },
    unit: { type: String, enum: ['mm', 'cm'], default: 'mm' },
    pdpWidth: { type: Number, default: null },
    pdpHeight: { type: Number, default: null },
    pdpAreaSqCm: { type: Number, default: null },
    measurementSource: {
      type: String,
      enum: ['unprovided', 'user_input', 'calibrated'],
      default: 'unprovided'
    },
    measurementConfidence: { type: Number, default: 0 }
  }
}, { _id: false });

const inspectionSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true, index: true },
  inspectionNumber: { type: String, required: true, unique: true, index: true },
  productId: { type: String, default: null, index: true },
  productSnapshot: { type: Object, default: null },
  inspectionMode: {
    type: String,
    enum: ['statutory_only', 'master_matched'],
    default: 'statutory_only'
  },
  processingMode: {
    type: String,
    enum: ['live_paddleocr', 'cloud_vision_fallback', 'demo_fixture'],
    default: 'demo_fixture'
  },
  ocrProvider: { type: String, default: '' },
  packFormat: { type: String, default: 'Tuck-End Carton' },
  packageMetadata: { type: packageMetadataSchema, default: () => ({}) },
  status: {
    type: String,
    required: true,
    enum: ['created', 'uploaded', 'processing', 'reviewed', 'finalized'],
    default: 'created'
  },
  finalDecision: {
    type: String,
    enum: ['pending', 'approved', 'returned_for_revision', 'approved_with_exceptions'],
    default: 'pending'
  },
  finalDecisionNotes: { type: String, default: '' },
  finalDecisionAt: { type: String, default: '' },
  inspector: {
    name: { type: String, default: 'Senior QA Inspector' },
    role: { type: String, default: 'Reviewer' },
    email: { type: String, default: 'inspector@bustd.internal' }
  },
  assets: [assetSchema],
  extractedFields: { type: Object, default: {} },
  reconciliationSummary: { type: Object, default: {} },
  llmStatus: { type: Object, default: {} },
  retrievedProvisions: { type: Array, default: [] },
  ocrResults: { type: Array, default: [] },
  findings: [findingSchema],
  summary: {
    totalChecks: { type: Number, default: 0 },
    potentialIssues: { type: Number, default: 0 },
    passedChecks: { type: Number, default: 0 },
    reviewRequired: { type: Number, default: 0 },
    notEvaluated: { type: Number, default: 0 },
    notApplicable: { type: Number, default: 0 },
    dispositionSummary: {
      confirmed: { type: Number, default: 0 },
      dismissed: { type: Number, default: 0 },
      deferred: { type: Number, default: 0 },
      pending: { type: Number, default: 0 }
    }
  }
}, { timestamps: true });

export default mongoose.models.Inspection || mongoose.model('Inspection', inspectionSchema);
