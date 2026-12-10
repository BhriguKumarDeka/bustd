import mongoose from 'mongoose';

const chunkSchema = new mongoose.Schema({
  chunkId: { type: String, required: true },
  docId: { type: String, required: true },
  docTitle: { type: String, default: '' },
  page: { type: Number, required: true },
  heading: { type: String, default: 'General Provision' },
  text: { type: String, required: true },
  keywords: { type: [String], default: [] }
}, { _id: false });

const regulatoryDocumentSchema = new mongoose.Schema({
  docId: { type: String, required: true, unique: true, index: true },
  title: { type: String, required: true },
  originalFilename: { type: String, required: true },
  storedPath: { type: String, required: true },
  sizeBytes: { type: Number, default: 0 },
  pageCount: { type: Number, default: 0 },
  chunkCount: { type: Number, default: 0 },
  status: {
    type: String,
    enum: ['proposed_update', 'reference_indexed', 'archived'],
    default: 'reference_indexed'
  },
  effectiveNote: {
    type: String,
    default: 'Supplementary statutory reference (does not auto-mutate deterministic rules)'
  },
  chunks: { type: [chunkSchema], default: [] }
}, { timestamps: true });

export default mongoose.models.RegulatoryDocument ||
  mongoose.model('RegulatoryDocument', regulatoryDocumentSchema);
