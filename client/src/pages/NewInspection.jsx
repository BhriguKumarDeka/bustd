import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Check,
  Upload,
  FileText,
  Trash2,
  ArrowRight,
  ArrowLeft,
  Plus,
  Scan,
  Sparkles,
  SlidersHorizontal
} from 'lucide-react';
import { api } from '../services/api';
import { useSystem } from '../context/SystemContext';
import Modal from '../components/Modal';
import RuleBuilderModal from '../components/RuleBuilderModal';
import DoubleLayerCard from '../components/DoubleLayerCard';
import FilePill from '../components/FilePill';
import PackFormatSelector, { PACK_FORMATS } from '../components/PackFormatSelector';
import Surface from '../components/ui/Surface';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';

export default function NewInspection() {
  const navigate = useNavigate();
  const { addToast, systemStatus } = useSystem();

  const [step, setStep] = useState(1);
  const [products, setProducts] = useState([]);
  const [rules, setRules] = useState([]);
  const [knowledgeDocs, setKnowledgeDocs] = useState([]);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [selectedPackFormat, setSelectedPackFormat] = useState(PACK_FORMATS[0]);
  const [packageMetadata, setPackageMetadata] = useState({
    productName: '',
    brand: '',
    packageShape: 'rectangular_carton',
    productCategory: 'general_packaged_commodity',
    material: 'paperboard',
    orientation: 'portrait',
    dimensions: {
      width: '',
      height: '',
      depth: '',
      unit: 'mm',
      pdpWidth: '',
      pdpHeight: ''
    }
  });
  const [inspection, setInspection] = useState(null);
  const [uploadedFiles, setUploadedFiles] = useState([]);
  const [panelType, setPanelType] = useState('back');
  const [loading, setLoading] = useState(false);
  const [uploadingKnowledge, setUploadingKnowledge] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisStage, setAnalysisStage] = useState(0);
  const [analysisMode, setAnalysisMode] = useState('auto'); // 'auto' | 'live' | 'demo'

  // New product inline modal state
  const [isNewProductModalOpen, setIsNewProductModalOpen] = useState(false);
  const [ruleBuilderOpen, setRuleBuilderOpen] = useState(false);
  const [ruleBuilderMode, setRuleBuilderMode] = useState('create');
  const [ruleBuilderTarget, setRuleBuilderTarget] = useState(null);
  const [newProductForm, setNewProductForm] = useState({
    name: '',
    sku: '',
    brand: '',
    category: 'Writing Instruments / Ball Pens',
    mrp: '',
    netQuantity: '10 N',
    countryOfOrigin: 'India',
    manufacturer: 'Reynolds Pens India Pvt. Ltd., Chennai - 600001',
    consumerCare: 'Phone: 1800-209-1234, Email: customercare@reynoldspens.in'
  });

  const stages = [
    'Validating packaging assets and image metrics...',
    'Running OCR provider and normalizing bounding polygons...',
    'Reconciling multi-panel declarations into canonical fields...',
    'Evaluating Legal Metrology 2011 rules & abstention gates...',
    'Preparing visual evidence links and statutory citations...'
  ];

  useEffect(() => {
    async function loadInitial() {
      try {
        const [prodRes, rulesRes, docsRes] = await Promise.all([
          api.getProducts(),
          api.getRules(),
          api.getKnowledgeDocs().catch(() => ({ data: [] }))
        ]);
        setProducts(prodRes.data || []);
        setRules(rulesRes.data || []);
        setKnowledgeDocs(docsRes.data || []);
      } catch (err) {
        console.error('Failed to load initial inspection data:', err);
      }
    }
    loadInitial();
  }, []);

  const selectedProduct = selectedProductId
    ? products.find(p => p.id === selectedProductId) || null
    : null;

  const buildPackageMetadataPayload = () => ({
    ...packageMetadata,
    packFormat: selectedPackFormat?.name || 'Tuck-End Carton',
    productName: packageMetadata.productName || selectedProduct?.name || '',
    brand: packageMetadata.brand || selectedProduct?.brand || '',
    productCategory: packageMetadata.productCategory || selectedProduct?.category || 'general_packaged_commodity'
  });

  // Step 1 -> Step 2: Create or update inspection workspace (Product Master optional)
  const handleProceedToUpload = async () => {
    if (!selectedPackFormat) {
      addToast('Please select a pack format template.', 'error');
      return;
    }
    setLoading(true);
    try {
      const payload = {
        productId: selectedProduct ? selectedProduct.id : null,
        packFormat: selectedPackFormat.name,
        packageMetadata: buildPackageMetadataPayload()
      };
      const res = inspection
        ? await api.updateInspection(inspection.id, payload)
        : await api.createInspection(payload);
      setInspection(res.data);
      setUploadedFiles(res.data.assets || []);
      setStep(2);
    } catch (err) {
      addToast(`Error initializing inspection: ${err.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  // Step 2: Handle real file uploads via canonical uploadAssets contract
  const handleFileUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length || !inspection) return;

    setLoading(true);
    try {
      const res = await api.uploadAssets(inspection.id, files, panelType);
      setInspection(res.data);
      setUploadedFiles(res.data.assets || []);
      const count = res.addedAssets?.length || files.length;
      addToast(`Uploaded ${count} file(s) as ${panelType} panel.`, 'success');
    } catch (err) {
      addToast(`Failed to upload artwork: ${err.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  // Step 2: Load sample assets
  const handleLoadSampleAssets = async () => {
    if (!inspection) return;
    setLoading(true);
    try {
      const res = await api.loadPreset(inspection.id, 'pen');
      setInspection(res.data);
      setUploadedFiles(res.data.assets || []);
      addToast('Loaded seeded pen packaging dieline assets.', 'success');
    } catch (err) {
      addToast(`Failed to load preset assets: ${err.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  // Step 2: Remove asset
  const handleRemoveAsset = async (assetId) => {
    if (!inspection) return;
    try {
      const res = await api.removeAsset(inspection.id, assetId);
      setInspection(res.data);
      setUploadedFiles(res.data.assets || []);
      addToast('Packaging panel removed.', 'info');
    } catch (err) {
      addToast(`Failed to remove asset: ${err.message}`, 'error');
    }
  };

  // Step 3: Quick upload supplementary statutory PDF
  const handleQuickKnowledgeUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingKnowledge(true);
    try {
      const res = await api.uploadKnowledgeDoc(file);
      setKnowledgeDocs(prev => [res.data, ...prev]);
      addToast(`Indexed supplementary PDF "${res.data.title}" (${res.data.chunkCount} clauses).`, 'success');
    } catch (err) {
      addToast(`PDF indexing failed: ${err.message}`, 'error');
    } finally {
      setUploadingKnowledge(false);
    }
  };

  const handleToggleRuleInStep3 = async (rule) => {
    const nextStatus = rule.status === 'enabled' ? 'disabled' : 'enabled';
    try {
      await api.toggleRuleStatus(rule.ruleId, nextStatus);
      setRules(prev => prev.map(r => (r.ruleId === rule.ruleId ? { ...r, status: nextStatus } : r)));
      addToast(`Rule ${rule.ruleId} set to ${nextStatus.toUpperCase()}.`, 'success');
    } catch (err) {
      addToast(`Failed to toggle rule: ${err.message}`, 'error');
    }
  };

  const handleStep3RuleSaved = async (savedRule, mode) => {
    addToast(
      mode === 'edit' ? `Updated rule ${savedRule.ruleId}.` : `Added & activated rule ${savedRule.ruleId}.`,
      'success'
    );
    const rulesRes = await api.getRules().catch(() => null);
    if (rulesRes?.data) setRules(rulesRes.data);
  };

  // Step 4: Execute analysis workflow
  const handleRunAnalysis = async () => {
    if (!inspection) return;
    setAnalyzing(true);
    setAnalysisStage(0);

    const interval = setInterval(() => {
      setAnalysisStage(prev => {
        if (prev < 4) return prev + 1;
        clearInterval(interval);
        return prev;
      });
    }, 650);

    try {
      await api.runAnalysis(inspection.id, analysisMode);
      setTimeout(() => {
        clearInterval(interval);
        addToast('Inspection scan complete! Redirecting to Evidence Viewer...', 'success');
        navigate(`/inspections/${inspection.id}`);
      }, 2800);
    } catch (err) {
      clearInterval(interval);
      setAnalyzing(false);
      addToast(`Analysis run failed: ${err.message}`, 'error');
    }
  };

  // Create inline product baseline
  const handleCreateProductSubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await api.createProduct({
        ...newProductForm,
        mrp: parseFloat(newProductForm.mrp)
      });
      addToast('Product baseline registered.', 'success');
      setProducts(prev => [res.data, ...prev]);
      setSelectedProductId(res.data.id);
      setIsNewProductModalOpen(false);
    } catch (err) {
      addToast(`Failed to save product: ${err.message}`, 'error');
    }
  };

  const stepsList = [
    { num: 1, title: 'Package & Optional Master' },
    { num: 2, title: 'Upload Panels' },
    { num: 3, title: 'Knowledge & Mode' },
    { num: 4, title: 'Run Inspection' }
  ];

  const enabledRulesCount = rules.filter(r => r.status === 'enabled').length;

  return (
    <div className="max-w-5xl mx-auto space-y-8 pb-20">
      {/* 4-Step Streamlined Stepper */}
      <DoubleLayerCard innerClassName="py-3 px-4 sm:px-6">
        <div className="flex items-center justify-between max-w-4xl mx-auto">
          {stepsList.map((s, idx) => {
            const isActive = step === s.num;
            const isCompleted = step > s.num;
            return (
              <React.Fragment key={s.num}>
                <div className="flex items-center gap-2">
                  <div
                    className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-mono font-semibold transition-all ${
                      isCompleted
                        ? 'bg-gradient-bustd text-white shadow-sm'
                        : isActive
                        ? 'tactile-active-nav font-bold shadow-sm'
                        : 'bg-surface-subtle text-muted'
                    }`}
                  >
                    {isCompleted ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : s.num}
                  </div>
                  <span
                    className={`text-xs font-medium hidden sm:inline ${
                      isActive
                        ? 'text-primary font-semibold'
                        : isCompleted
                        ? 'text-secondary'
                        : 'text-muted'
                    }`}
                  >
                    {s.title}
                  </span>
                </div>
                {idx < stepsList.length - 1 && (
                  <div
                    className={`flex-1 h-[2px] mx-2 transition-colors ${
                      isCompleted ? 'bg-gradient-bustd' : 'bg-surface-interactive'
                    }`}
                  />
                )}
              </React.Fragment>
            );
          })}
        </div>
      </DoubleLayerCard>

      {/* STEP 1: PACKAGE CONTEXT, FORMAT, OPTIONAL DIMENSIONS & OPTIONAL MASTER */}
      {step === 1 && (
        <motion.section
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-lg sm:text-xl font-semibold text-primary tracking-tight">
                1. Package Profile &amp; Optional SKU Master
              </h2>
              <p className="text-xs text-secondary mt-0.5">
                Start immediately in Statutory-Only mode for any retail package, or link an ERP SKU master for price/quantity matching.
              </p>
            </div>
            <div className="flex items-center gap-2 self-start sm:self-auto">
              <Button
                variant={selectedProductId === '' ? 'primary' : 'secondary'}
                onClick={() => setSelectedProductId('')}
              >
                Statutory-Only (No Master)
              </Button>
              <Button
                variant="secondary"
                icon={Plus}
                onClick={() => setIsNewProductModalOpen(true)}
              >
                New SKU Master
              </Button>
            </div>
          </div>

          {/* Optional Product Master Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {products.map((p) => {
              const isSelected = selectedProductId === p.id;
              return (
                <Surface
                  key={p.id}
                  variant="interactive"
                  onClick={() => setSelectedProductId(prev => (prev === p.id ? '' : p.id))}
                  className={`p-4 text-xs space-y-2.5 ${
                    isSelected ? 'ring-2 ring-pink-500/40 border-pink-500/50 shadow-soft-md' : ''
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-semibold text-primary">
                      {p.sku}
                    </span>
                    <Badge variant={isSelected ? 'pass' : 'neutral'} size="sm">
                      {isSelected ? 'Linked' : p.brand}
                    </Badge>
                  </div>

                  <div>
                    <h3 className="font-semibold text-primary line-clamp-1">
                      {p.name}
                    </h3>
                    <p className="text-[11px] text-secondary mt-0.5 line-clamp-1">
                      {p.category}
                    </p>
                  </div>

                  <div className="pt-2 border-t border-subtle grid grid-cols-2 gap-2 text-[11px] font-mono">
                    <div>
                      <span className="text-muted block text-[10px]">Master MRP</span>
                      <span className="font-bold text-primary">₹{Number(p.mrp).toFixed(2)}</span>
                    </div>
                    <div>
                      <span className="text-muted block text-[10px]">Master Qty</span>
                      <span className="font-bold text-primary">{p.netQuantity}</span>
                    </div>
                  </div>
                </Surface>
              );
            })}
          </div>

          {/* Pack Format Selector */}
          <PackFormatSelector
            selectedFormatId={selectedPackFormat?.id}
            onSelectFormat={(format) => setSelectedPackFormat(format)}
          />

          {/* Optional Physical Package Dimensions & Metadata */}
          <DoubleLayerCard
            header={
              <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-muted">
                <span>Physical Package Dimensions &amp; Profile (Optional)</span>
                <span>Resolves Rule 7 Table-I PDP font threshold</span>
              </div>
            }
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
              {!selectedProduct && (
                <div>
                  <label className="block text-secondary mb-1 font-mono text-[11px]">Package Name / Label</label>
                  <input
                    type="text"
                    value={packageMetadata.productName}
                    onChange={(e) => setPackageMetadata(prev => ({ ...prev, productName: e.target.value }))}
                    placeholder="e.g. Haldiram's Golden Mixture 150g"
                    className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500"
                  />
                </div>
              )}
              <div>
                <label className="block text-secondary mb-1 font-mono text-[11px]">Package Shape</label>
                <select
                  value={packageMetadata.packageShape}
                  onChange={(e) => setPackageMetadata(prev => ({ ...prev, packageShape: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500"
                >
                  <option value="rectangular_carton">Rectangular Carton</option>
                  <option value="pouch_sachet">Flexible Pouch / Sachet</option>
                  <option value="cylindrical_bottle">Cylindrical Bottle / Jar</option>
                  <option value="blister_card">Blister Card</option>
                  <option value="wrapper">Flow Wrapper</option>
                </select>
              </div>
              <div>
                <label className="block text-secondary mb-1 font-mono text-[11px]">Measurement Unit</label>
                <select
                  value={packageMetadata.dimensions.unit}
                  onChange={(e) => setPackageMetadata(prev => ({
                    ...prev,
                    dimensions: { ...prev.dimensions, unit: e.target.value }
                  }))}
                  className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500 font-mono"
                >
                  <option value="mm">Millimetres (mm)</option>
                  <option value="cm">Centimetres (cm)</option>
                </select>
              </div>
              <div>
                <label className="block text-secondary mb-1 font-mono text-[11px]">Width ({packageMetadata.dimensions.unit})</label>
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  value={packageMetadata.dimensions.width}
                  onChange={(e) => setPackageMetadata(prev => ({
                    ...prev,
                    dimensions: { ...prev.dimensions, width: e.target.value }
                  }))}
                  placeholder="Optional"
                  className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500 font-mono"
                />
              </div>
              <div>
                <label className="block text-secondary mb-1 font-mono text-[11px]">Height ({packageMetadata.dimensions.unit})</label>
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  value={packageMetadata.dimensions.height}
                  onChange={(e) => setPackageMetadata(prev => ({
                    ...prev,
                    dimensions: { ...prev.dimensions, height: e.target.value }
                  }))}
                  placeholder="Optional"
                  className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500 font-mono"
                />
              </div>
              <div>
                <label className="block text-secondary mb-1 font-mono text-[11px]">Depth ({packageMetadata.dimensions.unit})</label>
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  value={packageMetadata.dimensions.depth}
                  onChange={(e) => setPackageMetadata(prev => ({
                    ...prev,
                    dimensions: { ...prev.dimensions, depth: e.target.value }
                  }))}
                  placeholder="Optional"
                  className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500 font-mono"
                />
              </div>
              <div>
                <label className="block text-secondary mb-1 font-mono text-[11px]">PDP Width ({packageMetadata.dimensions.unit})</label>
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  value={packageMetadata.dimensions.pdpWidth}
                  onChange={(e) => setPackageMetadata(prev => ({
                    ...prev,
                    dimensions: { ...prev.dimensions, pdpWidth: e.target.value }
                  }))}
                  placeholder="Optional"
                  className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500 font-mono"
                />
              </div>
              <div>
                <label className="block text-secondary mb-1 font-mono text-[11px]">PDP Height ({packageMetadata.dimensions.unit})</label>
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  value={packageMetadata.dimensions.pdpHeight}
                  onChange={(e) => setPackageMetadata(prev => ({
                    ...prev,
                    dimensions: { ...prev.dimensions, pdpHeight: e.target.value }
                  }))}
                  placeholder="Optional"
                  className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500 font-mono"
                />
              </div>
            </div>
          </DoubleLayerCard>

          <div className="flex justify-end pt-2">
            <Button
              variant="gradient"
              icon={ArrowRight}
              disabled={loading}
              onClick={handleProceedToUpload}
            >
              {loading ? 'Initializing Workspace...' : 'Next: Upload Packaging Panels'}
            </Button>
          </div>
        </motion.section>
      )}

      {/* STEP 2: UPLOAD PACKAGING PANELS */}
      {step === 2 && (
        <motion.section
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-lg sm:text-xl font-semibold text-primary tracking-tight">
                2. Upload Packaging Panels
              </h2>
              <p className="text-xs text-secondary mt-0.5">
                Format: <span className="font-semibold text-primary">{selectedPackFormat?.name}</span> • Upload Front, Back, Side, or additional views for cross-panel reconciliation.
              </p>
            </div>

            <Button
              variant="secondary"
              icon={Sparkles}
              disabled={loading}
              onClick={handleLoadSampleAssets}
              className="self-start sm:self-auto"
            >
              Load Seeded Demo Dielines
            </Button>
          </div>

          <DoubleLayerCard
            header={
              uploadedFiles.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pb-1">
                  <AnimatePresence>
                    {uploadedFiles.map((asset) => {
                      const panelLabel = asset.panel || asset.panelType || 'artwork';
                      return (
                        <FilePill
                          key={asset.assetId}
                          name={asset.originalFilename}
                          type={asset.mimeType?.includes('pdf') ? 'pdf' : 'image'}
                          size={`${panelLabel.toUpperCase()} panel`}
                          onRemove={() => handleRemoveAsset(asset.assetId)}
                        />
                      );
                    })}
                  </AnimatePresence>
                </div>
              )
            }
          >
            <div className="text-center space-y-4 py-6">
              <div className="w-12 h-12 rounded-2xl bg-surface-subtle flex items-center justify-center mx-auto text-secondary">
                <Upload className="w-5 h-5" />
              </div>

              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-primary">
                  Select packaging photographs or PDF proofs
                </h3>
                <p className="text-xs text-muted">
                  Accepts PNG, JPG, JPEG, WEBP, SVG, and PDF (Max 25MB). Evidence boxes map back to original dimensions.
                </p>
              </div>

              <div className="inline-flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-surface-subtle text-xs border border-subtle">
                <span className="text-secondary px-2 font-mono text-[11px]">Assign Panel:</span>
                {['back', 'front', 'side', 'additional'].map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPanelType(p)}
                    className={`px-3 py-1 rounded-lg text-xs capitalize transition-all ${
                      panelType === p
                        ? 'tactile-active-nav font-semibold shadow-sm'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    {p === 'back' ? 'Back (Declarations)' : p === 'front' ? 'Front (PDP)' : p}
                  </button>
                ))}
              </div>

              <div>
                <label className="btn-shimmer inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-primary-btn text-xs font-semibold cursor-pointer shadow-sm active:scale-[0.98]">
                  <Plus className="w-3.5 h-3.5" />
                  <span>Choose Files from Computer</span>
                  <input
                    type="file"
                    multiple
                    accept="image/png,image/jpeg,image/jpg,image/webp,image/svg+xml,application/pdf"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </label>
              </div>
            </div>
          </DoubleLayerCard>

          {uploadedFiles.length > 0 && (
            <div className="space-y-3">
              <div className="text-xs font-mono uppercase tracking-wider text-muted">
                Attached Artwork Panels ({uploadedFiles.length})
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                {uploadedFiles.map((asset) => {
                  const panelLabel = asset.panel || asset.panelType || 'artwork';
                  const isPdf = asset.mimeType === 'application/pdf' || asset.originalFilename?.toLowerCase().endsWith('.pdf');
                  const previewUrl = isPdf
                    ? `/api/inspections/${inspection.id}/assets/${asset.assetId}/preview`
                    : asset.storedPath;
                  return (
                    <Surface
                      key={asset.assetId}
                      variant="default"
                      className="p-3 space-y-2.5 shadow-soft-sm group relative"
                    >
                      <div className="aspect-[4/3] rounded-xl bg-surface-subtle overflow-hidden relative border border-subtle flex items-center justify-center">
                        <img
                          src={previewUrl}
                          alt={asset.originalFilename}
                          className="w-full h-full object-contain p-2"
                          onError={(e) => {
                            e.target.style.display = 'none';
                          }}
                        />
                        <button
                          onClick={() => handleRemoveAsset(asset.assetId)}
                          className="absolute top-2 right-2 w-6 h-6 rounded-full bg-surface-overlay border border-subtle hover:bg-red-600 hover:text-white text-primary flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all"
                          title="Remove panel"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>

                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-primary truncate max-w-[140px]">
                          {asset.originalFilename}
                        </span>
                        <Badge variant="neutral" size="sm">
                          {panelLabel}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-mono text-muted">
                        <span>
                          {asset.dimensions?.width && asset.dimensions?.height
                            ? `${asset.dimensions.width}×${asset.dimensions.height}px`
                            : 'Document / Vector'}
                        </span>
                        <span>
                          {asset.qualityPrecheck?.contrastRatio
                            ? `Contrast ${asset.qualityPrecheck.contrastRatio}:1`
                            : asset.qualityPrecheck?.resolutionOk === false
                            ? 'Low res'
                            : 'Ready'}
                        </span>
                      </div>
                    </Surface>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between pt-2">
            <Button
              variant="ghost"
              icon={ArrowLeft}
              onClick={() => setStep(1)}
            >
              Back
            </Button>

            <Button
              variant="gradient"
              icon={ArrowRight}
              disabled={uploadedFiles.length === 0}
              onClick={() => setStep(3)}
            >
              Next: Compliance Knowledge
            </Button>
          </div>
        </motion.section>
      )}

      {/* STEP 3: COMPLIANCE KNOWLEDGE & PROCESSING MODE */}
      {step === 3 && (
        <motion.section
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-lg sm:text-xl font-semibold text-primary tracking-tight">
                3. Compliance Knowledge &amp; Vision Mode
              </h2>
              <p className="text-xs text-secondary mt-0.5">
                {enabledRulesCount} deterministic rules active from the curated Legal Metrology 2011 registry.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="btn-shimmer inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-surface-subtle border border-subtle text-primary text-xs font-semibold cursor-pointer">
                <FileText className="w-3.5 h-3.5 text-pink-500" />
                <span>{uploadingKnowledge ? 'Indexing PDF...' : 'Add Statutory PDF Reference'}</span>
                <input
                  type="file"
                  accept="application/pdf"
                  disabled={uploadingKnowledge}
                  onChange={handleQuickKnowledgeUpload}
                  className="hidden"
                />
              </label>

              <Button
                size="sm"
                variant="gradient"
                icon={Plus}
                onClick={() => {
                  setRuleBuilderMode('create');
                  setRuleBuilderTarget(null);
                  setRuleBuilderOpen(true);
                }}
              >
                Add Custom Rule
              </Button>
            </div>
          </div>

          {knowledgeDocs.length > 0 && (
            <DoubleLayerCard
              header={
                <div className="text-[11px] font-mono uppercase tracking-wider text-muted">
                  Uploaded Supplementary Statutory Documents ({knowledgeDocs.length})
                </div>
              }
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                {knowledgeDocs.map(doc => (
                  <div key={doc.docId} className="p-2.5 rounded-xl bg-surface-subtle border border-subtle flex items-center justify-between gap-2">
                    <span className="font-medium text-primary truncate">{doc.title}</span>
                    <span className="font-mono text-[10px] text-muted shrink-0">
                      {doc.pageCount}p • {doc.chunkCount} clauses
                    </span>
                  </div>
                ))}
              </div>
            </DoubleLayerCard>
          )}

          <DoubleLayerCard innerClassName="p-0 overflow-hidden">
            <div className="divide-y divide-subtle max-h-[340px] overflow-y-auto">
              {rules.map((rule) => {
                const isEnabled = rule.status === 'enabled';
                return (
                  <div key={rule.ruleId} className="p-3.5 flex items-center justify-between gap-4 text-xs">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-bold text-primary">{rule.ruleId}</span>
                        <span className="text-muted">•</span>
                        <span className="font-semibold text-primary truncate">{rule.name}</span>
                        {rule.isCustom && <Badge variant="accent" size="sm">Custom</Badge>}
                        <Badge variant="neutral" size="sm">{rule.pillar.replace(/_/g, ' ')}</Badge>
                      </div>
                      <p className="text-secondary text-[11px] leading-snug">{rule.legalReference}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setRuleBuilderMode('edit');
                          setRuleBuilderTarget(rule);
                          setRuleBuilderOpen(true);
                        }}
                        className="p-1.5 rounded-lg border border-subtle text-secondary hover:text-primary hover:bg-surface-interactive transition-colors"
                        title="Customize rule"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleRuleInStep3(rule)}
                        className="cursor-pointer"
                        title="Toggle rule enabled/disabled"
                      >
                        <Badge variant={isEnabled ? 'pass' : 'neutral'} size="sm">{rule.status}</Badge>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </DoubleLayerCard>

          <DoubleLayerCard>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div>
                <div className="font-semibold text-primary">OCR Processing Mode</div>
                <div className="text-[11px] text-muted font-mono">
                  {systemStatus?.ocr?.visionServiceHealthy
                    ? 'Local Python PaddleOCR Service Online'
                    : 'Local Python PaddleOCR Offline (start intelligence service for live uploads)'}
                </div>
              </div>
              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-surface-subtle border border-subtle text-[11px] font-mono">
                {[
                  { id: 'auto', label: 'Auto (Live / Preset)' },
                  { id: 'live', label: 'Live PaddleOCR' },
                  { id: 'demo', label: 'Demo Fixture' }
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setAnalysisMode(m.id)}
                    className={`px-2.5 py-1 rounded-lg transition-all ${
                      analysisMode === m.id
                        ? 'tactile-active-nav font-semibold shadow-sm'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          </DoubleLayerCard>

          <div className="flex items-center justify-between pt-2">
            <Button
              variant="ghost"
              icon={ArrowLeft}
              onClick={() => setStep(2)}
            >
              Back
            </Button>

            <Button
              variant="gradient"
              icon={ArrowRight}
              onClick={() => setStep(4)}
            >
              Next: Run Inspection
            </Button>
          </div>
        </motion.section>
      )}

      {/* STEP 4: RUN INTELLIGENT INSPECTION */}
      {step === 4 && (
        <motion.section
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-6"
        >
          <div className="text-center max-w-xl mx-auto space-y-2 py-4">
            <h2 className="text-xl sm:text-2xl font-bold text-primary tracking-tight">
              Ready to Run Intelligent Inspection
            </h2>
            <p className="text-xs text-secondary leading-relaxed">
              Target Scope:{' '}
              <span className="font-mono font-bold text-primary">
                {selectedProduct
                  ? `${selectedProduct.sku} (${selectedProduct.name})`
                  : (packageMetadata.productName || 'Standalone Statutory Inspection')}
              </span>
              <br />
              Pack Format:{' '}
              <span className="font-semibold text-pink-600 dark:text-pink-400">
                {selectedPackFormat?.name}
              </span>{' '}
              • <span className="font-mono font-bold text-primary">{uploadedFiles.length} panels</span> attached • Mode:{' '}
              <span className="font-mono font-semibold text-primary uppercase">{analysisMode}</span>
            </p>
          </div>

          {analyzing ? (
            <DoubleLayerCard className="max-w-md mx-auto" innerClassName="text-center space-y-6 py-8">
              <div className="w-14 h-14 rounded-2xl bg-gradient-bustd flex items-center justify-center text-white mx-auto shadow-glow-bustd animate-pulse">
                <Scan className="w-7 h-7" />
              </div>

              <div className="space-y-1.5">
                <span className="font-mono text-xs text-gradient-bustd uppercase tracking-wider font-bold">
                  Stage {analysisStage + 1} of 5
                </span>
                <p className="text-xs sm:text-sm font-semibold text-primary">
                  {stages[analysisStage]}
                </p>
              </div>

              <div className="w-full bg-surface-subtle h-2.5 rounded-full overflow-hidden relative border border-subtle">
                <motion.div
                  className="bg-gradient-bustd h-full rounded-full relative overflow-hidden progress-bar-shimmer"
                  initial={{ width: '0%' }}
                  animate={{ width: `${((analysisStage + 1) / 5) * 100}%` }}
                  transition={{ duration: 0.4 }}
                />
              </div>

              <p className="text-[11px] text-muted font-mono">
                Preserving OCR polygons, confidence scores &amp; statutory citations...
              </p>
            </DoubleLayerCard>
          ) : (
            <DoubleLayerCard className="max-w-lg mx-auto" innerClassName="text-center space-y-5 py-6">
              <div className="w-12 h-12 rounded-2xl bg-surface-subtle text-primary flex items-center justify-center mx-auto border border-subtle">
                <Scan className="w-6 h-6" />
              </div>

              <div className="space-y-1 max-w-sm mx-auto">
                <h3 className="text-sm font-semibold text-primary">
                  All Inputs &amp; Rules Ready
                </h3>
                <p className="text-xs text-secondary">
                  Executes preprocessing, OCR token localization, cross-panel declaration reconciliation, and deterministic compliance checks.
                </p>
              </div>

              <div className="pt-2">
                <Button
                  variant="gradient"
                  icon={Sparkles}
                  size="lg"
                  onClick={handleRunAnalysis}
                >
                  Run Intelligent Inspection
                </Button>
              </div>
            </DoubleLayerCard>
          )}

          {!analyzing && (
            <div className="flex justify-start">
              <Button
                variant="ghost"
                icon={ArrowLeft}
                onClick={() => setStep(3)}
              >
                Back
              </Button>
            </div>
          )}
        </motion.section>
      )}

      {/* CREATE NEW PRODUCT MODAL */}
      <Modal
        isOpen={isNewProductModalOpen}
        onClose={() => setIsNewProductModalOpen(false)}
        title="Register Master Product Baseline"
      >
        <form onSubmit={handleCreateProductSubmit} className="space-y-4 text-xs">
          <div>
            <label className="block text-secondary mb-1 font-mono text-[11px]">Product Name *</label>
            <input
              type="text"
              required
              value={newProductForm.name}
              onChange={(e) => setNewProductForm({ ...newProductForm, name: e.target.value })}
              placeholder="e.g. Reynolds 045 Fine Carbure Ball Pen (Blue)"
              className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-secondary mb-1 font-mono text-[11px]">SKU Identifier *</label>
              <input
                type="text"
                required
                value={newProductForm.sku}
                onChange={(e) => setNewProductForm({ ...newProductForm, sku: e.target.value })}
                placeholder="e.g. REY-045-BLU-10"
                className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500 font-mono"
              />
            </div>

            <div>
              <label className="block text-secondary mb-1 font-mono text-[11px]">Brand Name *</label>
              <input
                type="text"
                required
                value={newProductForm.brand}
                onChange={(e) => setNewProductForm({ ...newProductForm, brand: e.target.value })}
                placeholder="e.g. Reynolds"
                className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-secondary mb-1 font-mono text-[11px]">Declared MRP (INR) *</label>
              <input
                type="number"
                step="0.01"
                required
                value={newProductForm.mrp}
                onChange={(e) => setNewProductForm({ ...newProductForm, mrp: e.target.value })}
                placeholder="50.00"
                className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500 font-mono"
              />
            </div>

            <div>
              <label className="block text-secondary mb-1 font-mono text-[11px]">Declared Net Quantity *</label>
              <input
                type="text"
                required
                value={newProductForm.netQuantity}
                onChange={(e) => setNewProductForm({ ...newProductForm, netQuantity: e.target.value })}
                placeholder="10 N (Pens)"
                className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500 font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-secondary mb-1 font-mono text-[11px]">Manufacturer &amp; Address *</label>
            <textarea
              rows={2}
              required
              value={newProductForm.manufacturer}
              onChange={(e) => setNewProductForm({ ...newProductForm, manufacturer: e.target.value })}
              className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500 text-xs"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="ghost"
              onClick={() => setIsNewProductModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="gradient"
              type="submit"
            >
              Save Product Master
            </Button>
          </div>
        </form>
      </Modal>

      <RuleBuilderModal
        isOpen={ruleBuilderOpen}
        onClose={() => setRuleBuilderOpen(false)}
        initialRule={ruleBuilderTarget}
        mode={ruleBuilderMode}
        onSaved={handleStep3RuleSaved}
      />
    </div>
  );
}
