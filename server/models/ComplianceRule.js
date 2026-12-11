import mongoose from 'mongoose';

const complianceRuleSchema = new mongoose.Schema({
  id: { type: String, index: true },
  ruleId: { type: String, required: true, unique: true, index: true },
  name: { type: String, required: true },
  description: { type: String, required: true },
  pillar: {
    type: String,
    required: true,
    enum: ['legal_metrology', 'product_master', 'brand_identity', 'visual_legibility']
  },
  field: { type: String, required: true },
  severity: {
    type: String,
    required: true,
    enum: ['critical', 'warning', 'info'],
    default: 'critical'
  },
  legalReference: { type: String, required: true },
  provision: { type: String, default: '' },
  effectiveDate: { type: String, default: '' },
  sourceDocument: { type: Object, default: null },
  applicableCategories: { type: [String], default: ['all'] },
  exceptions: { type: [String], default: [] },
  minOcrConfidence: { type: Number, default: 0.80 },
  requiresPhysicalDimensions: { type: Boolean, default: false },
  version: { type: String, default: '1.0.0' },
  isCustom: { type: Boolean, default: false },
  status: {
    type: String,
    required: true,
    enum: ['enabled', 'disabled', 'draft'],
    default: 'enabled'
  },
  validationType: { type: String, required: true },
  ruleConfig: { type: Object, default: null },
  testCasesSummary: { type: String, default: '' }
}, { timestamps: true });

export default mongoose.models.ComplianceRule || mongoose.model('ComplianceRule', complianceRuleSchema);
