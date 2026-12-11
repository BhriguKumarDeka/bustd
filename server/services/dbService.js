import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import ProductModel from '../models/Product.js';
import InspectionModel from '../models/Inspection.js';
import ComplianceRuleModel from '../models/ComplianceRule.js';
import AuditEventModel from '../models/AuditEvent.js';
import RegulatoryDocumentModel from '../models/RegulatoryDocument.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'store.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

let isMongoConnected = false;
let storageMode = 'local_file_store'; // 'mongodb' or 'local_file_store'

let localStore = {
  products: [],
  inspections: [],
  rules: [],
  auditEvents: [],
  regulatoryDocuments: []
};

function loadLocalStore() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const data = fs.readFileSync(DB_FILE, 'utf-8');
      localStore = JSON.parse(data);
    } else {
      saveLocalStore();
    }
  } catch (err) {
    console.warn('[DB] Failed to load local store file, starting clean cache:', err.message);
  }
}

function saveLocalStore() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(localStore, null, 2), 'utf-8');
  } catch (err) {
    console.error('[DB] Failed to persist local store file:', err.message);
  }
}

function stripMongoMeta(doc) {
  if (!doc) return null;
  const { __v, _id, ...rest } = doc;
  return {
    ...rest,
    _id: rest.id || (_id ? String(_id) : undefined)
  };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function initDatabase(mongoUri = process.env.MONGODB_URI) {
  loadLocalStore();

  if (mongoUri && mongoUri.trim().length > 0) {
    try {
      console.log(`[DB] Attempting connection to MongoDB at: ${mongoUri.replace(/\/\/[^:]+:[^@]+@/, '//***:***@')}`);
      await mongoose.connect(mongoUri, {
        serverSelectionTimeoutMS: 4000,
        connectTimeoutMS: 4000
      });
      isMongoConnected = true;
      storageMode = 'mongodb';
      console.log('✓ [DB] Successfully connected to MongoDB.');
    } catch (err) {
      console.warn('! [DB] MongoDB unavailable. Falling back cleanly to transparent Local File Store (server/data/store.json).');
      console.warn(`! [DB] Reason: ${err.message}`);
      isMongoConnected = false;
      storageMode = 'local_file_store';
    }
  } else {
    console.log('ℹ [DB] No MONGODB_URI provided in environment. Running with Local File Store (server/data/store.json).');
    isMongoConnected = false;
    storageMode = 'local_file_store';
  }

  return { storageMode, isMongoConnected };
}

export function getSystemStorageStatus() {
  return {
    storageMode,
    isMongoConnected,
    databaseFile: storageMode === 'local_file_store' ? DB_FILE : null,
    mongoUri: isMongoConnected ? 'Configured (MongoDB Connected)' : null
  };
}

async function generateInspectionNumber() {
  const year = new Date().getFullYear();
  if (isMongoConnected) {
    const count = await InspectionModel.countDocuments();
    let seq = count + 1001;
    // Guard against deleted docs causing duplicate inspectionNumber
    while (await InspectionModel.exists({ inspectionNumber: `INS-${year}-${seq}` })) {
      seq += 1;
    }
    return `INS-${year}-${seq}`;
  }
  let seq = localStore.inspections.length + 1001;
  while (localStore.inspections.some(i => i.inspectionNumber === `INS-${year}-${seq}`)) {
    seq += 1;
  }
  return `INS-${year}-${seq}`;
}

export const db = {
  // --- SEEDING ---
  async syncCuratedRules(curatedRules = []) {
    if (!curatedRules.length) return;

    if (isMongoConnected) {
      for (const r of curatedRules) {
        const existing = await ComplianceRuleModel.findOne({ ruleId: r.ruleId }).lean();
        if (!existing) {
          await ComplianceRuleModel.create(r);
        } else {
          const { status: _preserveUserToggle, ...metadataUpdates } = r;
          await ComplianceRuleModel.updateOne(
            { ruleId: r.ruleId },
            { $set: metadataUpdates }
          );
        }
      }
      return;
    }

    if (!Array.isArray(localStore.rules)) localStore.rules = [];
    let changed = false;
    for (const r of curatedRules) {
      const idx = localStore.rules.findIndex(existing => existing.ruleId === r.ruleId);
      if (idx === -1) {
        localStore.rules.push(r);
        changed = true;
      } else {
        const currentStatus = localStore.rules[idx].status;
        localStore.rules[idx] = {
          ...localStore.rules[idx],
          ...r,
          status: currentStatus || r.status
        };
        changed = true;
      }
    }
    if (changed) saveLocalStore();
  },

  async ensureSeeded(seedFactory) {
    const seed = seedFactory();
    if (isMongoConnected) {
      const [prodCount, ruleCount] = await Promise.all([
        ProductModel.countDocuments(),
        ComplianceRuleModel.countDocuments()
      ]);
      if (prodCount === 0 && ruleCount === 0) {
        if (seed.products?.length) await ProductModel.insertMany(seed.products);
        if (seed.rules?.length) await ComplianceRuleModel.insertMany(seed.rules);
        if (seed.inspections?.length) await InspectionModel.insertMany(seed.inspections);
        if (seed.auditEvents?.length) await AuditEventModel.insertMany(seed.auditEvents);
        return { seeded: true, target: 'mongodb', seed };
      }
      await this.syncCuratedRules(seed.rules || []);
      return { seeded: false, target: 'mongodb' };
    }

    if (!localStore.products || localStore.products.length === 0) {
      this.setInitialSeed(seed);
      return { seeded: true, target: 'local_file_store', seed };
    }
    await this.syncCuratedRules(seed.rules || []);
    return { seeded: false, target: 'local_file_store' };
  },

  // --- PRODUCTS ---
  async getProducts(filter = {}) {
    if (isMongoConnected) {
      const query = {};
      if (filter.category) query.category = filter.category;
      if (filter.search) {
        const rx = new RegExp(escapeRegex(filter.search), 'i');
        query.$or = [{ name: rx }, { sku: rx }, { brand: rx }, { category: rx }];
      }
      const docs = await ProductModel.find(query).sort({ createdAt: -1 }).lean();
      return docs.map(stripMongoMeta);
    }

    let results = [...localStore.products];
    if (filter.search) {
      const q = filter.search.toLowerCase();
      results = results.filter(p =>
        (p.name && p.name.toLowerCase().includes(q)) ||
        (p.sku && p.sku.toLowerCase().includes(q)) ||
        (p.brand && p.brand.toLowerCase().includes(q)) ||
        (p.category && p.category.toLowerCase().includes(q))
      );
    }
    if (filter.category) {
      results = results.filter(p => p.category === filter.category);
    }
    return results.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  },

  async getProductById(id) {
    if (isMongoConnected) {
      const or = [{ id }, { sku: id }];
      if (mongoose.Types.ObjectId.isValid(id)) or.push({ _id: id });
      const doc = await ProductModel.findOne({ $or: or }).lean();
      return stripMongoMeta(doc);
    }
    return localStore.products.find(p => p.id === id || p._id === id) || null;
  },

  async createProduct(productData) {
    const id = 'prod_' + Math.random().toString(36).substring(2, 9);
    if (isMongoConnected) {
      const created = await ProductModel.create({ ...productData, id });
      return stripMongoMeta(created.toObject());
    }

    const newProduct = {
      ...productData,
      id,
      _id: id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    localStore.products.unshift(newProduct);
    saveLocalStore();
    return newProduct;
  },

  async updateProduct(id, updates) {
    if (isMongoConnected) {
      const or = [{ id }];
      if (mongoose.Types.ObjectId.isValid(id)) or.push({ _id: id });
      const { id: _ignoredId, _id: _ignoredObjId, ...safeUpdates } = updates;
      const updated = await ProductModel.findOneAndUpdate(
        { $or: or },
        { $set: safeUpdates },
        { new: true }
      ).lean();
      return stripMongoMeta(updated);
    }

    const idx = localStore.products.findIndex(p => p.id === id || p._id === id);
    if (idx === -1) return null;
    const updated = {
      ...localStore.products[idx],
      ...updates,
      updatedAt: new Date().toISOString()
    };
    localStore.products[idx] = updated;
    saveLocalStore();
    return updated;
  },

  // --- RULES ---
  async getRules() {
    if (isMongoConnected) {
      const docs = await ComplianceRuleModel.find({}).lean();
      return docs.map(stripMongoMeta);
    }
    return [...localStore.rules];
  },

  async getRuleById(id) {
    if (isMongoConnected) {
      const or = [{ ruleId: id }, { id }];
      if (mongoose.Types.ObjectId.isValid(id)) or.push({ _id: id });
      const doc = await ComplianceRuleModel.findOne({ $or: or }).lean();
      return stripMongoMeta(doc);
    }
    return localStore.rules.find(r => r.ruleId === id || r.id === id) || null;
  },

  async createRule(ruleData) {
    const id = ruleData.id || 'rule_' + Math.random().toString(36).substring(2, 9);
    const payload = {
      ...ruleData,
      id,
      isCustom: ruleData.isCustom !== undefined ? Boolean(ruleData.isCustom) : true
    };
    if (isMongoConnected) {
      const created = await ComplianceRuleModel.create(payload);
      return stripMongoMeta(created.toObject());
    }
    if (!Array.isArray(localStore.rules)) localStore.rules = [];
    const entry = {
      ...payload,
      _id: id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    localStore.rules.push(entry);
    saveLocalStore();
    return entry;
  },

  async updateRule(ruleId, updates) {
    if (isMongoConnected) {
      const or = [{ ruleId }, { id: ruleId }];
      if (mongoose.Types.ObjectId.isValid(ruleId)) or.push({ _id: ruleId });
      const { ruleId: _ignored, _id: _ignoredObjId, ...safeUpdates } = updates;
      const updated = await ComplianceRuleModel.findOneAndUpdate(
        { $or: or },
        { $set: safeUpdates },
        { new: true }
      ).lean();
      return stripMongoMeta(updated);
    }

    const idx = localStore.rules.findIndex(r => r.ruleId === ruleId || r.id === ruleId);
    if (idx === -1) return null;
    const updated = {
      ...localStore.rules[idx],
      ...updates,
      updatedAt: new Date().toISOString()
    };
    localStore.rules[idx] = updated;
    saveLocalStore();
    return updated;
  },

  async deleteRule(ruleId) {
    if (isMongoConnected) {
      const or = [{ ruleId }, { id: ruleId }];
      if (mongoose.Types.ObjectId.isValid(ruleId)) or.push({ _id: ruleId });
      const deleted = await ComplianceRuleModel.findOneAndDelete({ $or: or }).lean();
      return stripMongoMeta(deleted);
    }
    const idx = localStore.rules.findIndex(r => r.ruleId === ruleId || r.id === ruleId);
    if (idx === -1) return null;
    const [removed] = localStore.rules.splice(idx, 1);
    saveLocalStore();
    return removed;
  },

  // --- INSPECTIONS ---
  async getInspections(filter = {}) {
    if (isMongoConnected) {
      const query = {};
      if (filter.status) query.status = filter.status;
      if (filter.decision) query.finalDecision = filter.decision;
      if (filter.search) {
        const rx = new RegExp(escapeRegex(filter.search), 'i');
        query.$or = [
          { inspectionNumber: rx },
          { 'productSnapshot.name': rx },
          { 'productSnapshot.brand': rx },
          { 'productSnapshot.sku': rx },
          { 'packageMetadata.productName': rx },
          { 'packageMetadata.brand': rx }
        ];
      }
      const docs = await InspectionModel.find(query).sort({ createdAt: -1 }).lean();
      return docs.map(stripMongoMeta);
    }

    let results = [...localStore.inspections];
    if (filter.search) {
      const q = filter.search.toLowerCase();
      results = results.filter(i =>
        (i.inspectionNumber && i.inspectionNumber.toLowerCase().includes(q)) ||
        (i.productSnapshot?.name && i.productSnapshot.name.toLowerCase().includes(q)) ||
        (i.productSnapshot?.brand && i.productSnapshot.brand.toLowerCase().includes(q)) ||
        (i.productSnapshot?.sku && i.productSnapshot.sku.toLowerCase().includes(q)) ||
        (i.packageMetadata?.productName && i.packageMetadata.productName.toLowerCase().includes(q)) ||
        (i.packageMetadata?.brand && i.packageMetadata.brand.toLowerCase().includes(q))
      );
    }
    if (filter.status) {
      results = results.filter(i => i.status === filter.status);
    }
    if (filter.decision) {
      results = results.filter(i => i.finalDecision === filter.decision);
    }
    return results.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  },

  async getInspectionById(id) {
    if (isMongoConnected) {
      const or = [{ id }, { inspectionNumber: id }];
      if (mongoose.Types.ObjectId.isValid(id)) or.push({ _id: id });
      const doc = await InspectionModel.findOne({ $or: or }).lean();
      return stripMongoMeta(doc);
    }
    return localStore.inspections.find(i => i.id === id || i._id === id || i.inspectionNumber === id) || null;
  },

  async createInspection(inspectionData) {
    const id = 'ins_' + Math.random().toString(36).substring(2, 9);
    const inspectionNumber = await generateInspectionNumber();

    const basePayload = {
      ...inspectionData,
      id,
      inspectionNumber,
      status: inspectionData.status || 'created',
      finalDecision: 'pending',
      finalDecisionNotes: '',
      findings: inspectionData.findings || [],
      assets: inspectionData.assets || [],
      extractedFields: inspectionData.extractedFields || {},
      summary: inspectionData.summary || {
        totalChecks: 0,
        potentialIssues: 0,
        passedChecks: 0,
        reviewRequired: 0,
        notEvaluated: 0,
        notApplicable: 0,
        dispositionSummary: { confirmed: 0, dismissed: 0, deferred: 0, pending: 0 }
      }
    };

    if (isMongoConnected) {
      const created = await InspectionModel.create(basePayload);
      return stripMongoMeta(created.toObject());
    }

    const newInspection = {
      ...basePayload,
      _id: id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    localStore.inspections.unshift(newInspection);
    saveLocalStore();
    return newInspection;
  },

  async updateInspection(id, updates) {
    if (isMongoConnected) {
      const or = [{ id }, { inspectionNumber: id }];
      if (mongoose.Types.ObjectId.isValid(id)) or.push({ _id: id });
      const { id: _ignoredId, _id: _ignoredObjId, ...safeUpdates } = updates;
      const updated = await InspectionModel.findOneAndUpdate(
        { $or: or },
        { $set: safeUpdates },
        { new: true }
      ).lean();
      return stripMongoMeta(updated);
    }

    const idx = localStore.inspections.findIndex(i => i.id === id || i._id === id || i.inspectionNumber === id);
    if (idx === -1) return null;
    const updated = {
      ...localStore.inspections[idx],
      ...updates,
      updatedAt: new Date().toISOString()
    };
    localStore.inspections[idx] = updated;
    saveLocalStore();
    return updated;
  },

  // --- AUDIT EVENTS ---
  async logAuditEvent(event) {
    const newEvent = {
      id: 'aud_' + Math.random().toString(36).substring(2, 9),
      ...event,
      timestamp: new Date().toISOString()
    };

    if (isMongoConnected) {
      const created = await AuditEventModel.create(newEvent);
      return stripMongoMeta(created.toObject());
    }

    localStore.auditEvents.unshift(newEvent);
    if (localStore.auditEvents.length > 500) {
      localStore.auditEvents = localStore.auditEvents.slice(0, 500);
    }
    saveLocalStore();
    return newEvent;
  },

  async getAuditEvents(inspectionId = null) {
    if (isMongoConnected) {
      const query = inspectionId ? { inspectionId } : {};
      const limit = inspectionId ? 200 : 50;
      const docs = await AuditEventModel.find(query).sort({ timestamp: -1 }).limit(limit).lean();
      return docs.map(stripMongoMeta);
    }

    if (inspectionId) {
      return localStore.auditEvents.filter(e => e.inspectionId === inspectionId);
    }
    return localStore.auditEvents.slice(0, 50);
  },

  // --- REGULATORY DOCUMENTS (SUPPLEMENTARY STATUTORY PDFs) ---
  async getKnowledgeDocs() {
    if (isMongoConnected) {
      const docs = await RegulatoryDocumentModel.find({}, { chunks: 0 }).sort({ createdAt: -1 }).lean();
      return docs.map(stripMongoMeta);
    }
    const list = Array.isArray(localStore.regulatoryDocuments) ? localStore.regulatoryDocuments : [];
    return list.map(({ chunks, ...meta }) => meta);
  },

  async getKnowledgeDocById(docId) {
    if (isMongoConnected) {
      const doc = await RegulatoryDocumentModel.findOne({ docId }).lean();
      return stripMongoMeta(doc);
    }
    const list = Array.isArray(localStore.regulatoryDocuments) ? localStore.regulatoryDocuments : [];
    return list.find(d => d.docId === docId) || null;
  },

  async createKnowledgeDoc(docData) {
    if (isMongoConnected) {
      const created = await RegulatoryDocumentModel.create(docData);
      const obj = stripMongoMeta(created.toObject());
      const { chunks, ...meta } = obj;
      return meta;
    }
    if (!Array.isArray(localStore.regulatoryDocuments)) localStore.regulatoryDocuments = [];
    const entry = {
      ...docData,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    localStore.regulatoryDocuments.unshift(entry);
    saveLocalStore();
    const { chunks, ...meta } = entry;
    return meta;
  },

  async updateKnowledgeDoc(docId, updates) {
    if (isMongoConnected) {
      const updated = await RegulatoryDocumentModel.findOneAndUpdate(
        { docId },
        { $set: updates },
        { new: true, projection: { chunks: 0 } }
      ).lean();
      return stripMongoMeta(updated);
    }
    const list = Array.isArray(localStore.regulatoryDocuments) ? localStore.regulatoryDocuments : [];
    const idx = list.findIndex(d => d.docId === docId);
    if (idx === -1) return null;
    list[idx] = { ...list[idx], ...updates, updatedAt: new Date().toISOString() };
    saveLocalStore();
    const { chunks, ...meta } = list[idx];
    return meta;
  },

  async deleteKnowledgeDoc(docId) {
    if (isMongoConnected) {
      const deleted = await RegulatoryDocumentModel.findOneAndDelete({ docId }).lean();
      return stripMongoMeta(deleted);
    }
    const list = Array.isArray(localStore.regulatoryDocuments) ? localStore.regulatoryDocuments : [];
    const idx = list.findIndex(d => d.docId === docId);
    if (idx === -1) return null;
    const [removed] = list.splice(idx, 1);
    saveLocalStore();
    return removed;
  },

  async getAllKnowledgeChunks() {
    if (isMongoConnected) {
      const docs = await RegulatoryDocumentModel.find({}, { docId: 1, title: 1, chunks: 1 }).lean();
      return docs.flatMap(d => d.chunks || []);
    }
    const list = Array.isArray(localStore.regulatoryDocuments) ? localStore.regulatoryDocuments : [];
    return list.flatMap(d => d.chunks || []);
  },

  getRawStore() {
    return localStore;
  },

  setInitialSeed(seedData) {
    localStore = {
      products: seedData.products || [],
      inspections: seedData.inspections || [],
      rules: seedData.rules || [],
      auditEvents: seedData.auditEvents || [],
      regulatoryDocuments: seedData.regulatoryDocuments || []
    };
    saveLocalStore();
  }
};
