import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import {
  ToggleLeft,
  ToggleRight,
  Search,
  Upload,
  FileText,
  Trash2,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Wand2
} from 'lucide-react';
import { api } from '../services/api';
import { useSystem } from '../context/SystemContext';
import Modal from '../components/Modal';
import RuleBuilderModal from '../components/RuleBuilderModal';
import DoubleLayerCard from '../components/DoubleLayerCard';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';

export default function RuleLibrary() {
  const { addToast } = useSystem();
  const [rules, setRules] = useState([]);
  const [knowledgeDocs, setKnowledgeDocs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedPillar, setSelectedPillar] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedRuleDetail, setSelectedRuleDetail] = useState(null);

  // Rule Builder / Customizer Modal state
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderMode, setBuilderMode] = useState('create');
  const [builderInitialRule, setBuilderInitialRule] = useState(null);

  // PDF Knowledge & Proposed Rules state
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [docSearchQuery, setDocSearchQuery] = useState('');
  const [docSearchResults, setDocSearchResults] = useState([]);
  const [searchingDocs, setSearchingDocs] = useState(false);
  const [proposingDocId, setProposingDocId] = useState(null);
  const [proposedRules, setProposedRules] = useState([]);
  const [proposedSourceTitle, setProposedSourceTitle] = useState('');

  const loadRulesAndDocs = async () => {
    try {
      const [rulesRes, docsRes] = await Promise.all([
        api.getRules(),
        api.getKnowledgeDocs().catch(() => ({ data: [] }))
      ]);
      setRules(rulesRes.data || []);
      setKnowledgeDocs(docsRes.data || []);
    } catch (err) {
      addToast(`Failed to load rules: ${err.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRulesAndDocs();
  }, []);

  const openCreateRule = (prefill = null) => {
    setBuilderMode('create');
    setBuilderInitialRule(prefill);
    setBuilderOpen(true);
  };

  const openEditRule = (rule) => {
    setBuilderMode('edit');
    setBuilderInitialRule(rule);
    setBuilderOpen(true);
  };

  const handleRuleSaved = (savedRule, mode) => {
    addToast(
      mode === 'edit'
        ? `Updated rule ${savedRule.ruleId}.`
        : `Created & activated modular rule ${savedRule.ruleId}.`,
      'success'
    );
    loadRulesAndDocs();
  };

  const handleDeleteCustomRule = async (rule) => {
    try {
      await api.deleteRule(rule.ruleId);
      addToast(`Removed custom rule ${rule.ruleId}.`, 'info');
      loadRulesAndDocs();
    } catch (err) {
      addToast(`Failed to remove rule: ${err.message}`, 'error');
    }
  };

  const handleToggleStatus = async (rule) => {
    const nextStatus = rule.status === 'enabled' ? 'disabled' : 'enabled';
    try {
      await api.toggleRuleStatus(rule.ruleId, nextStatus);
      addToast(`Rule ${rule.ruleId} set to ${nextStatus.toUpperCase()}`, 'success');
      loadRulesAndDocs();
    } catch (err) {
      addToast(`Failed to update rule: ${err.message}`, 'error');
    }
  };

  const handleUploadKnowledgePdf = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingDoc(true);
    try {
      const res = await api.uploadKnowledgeDoc(file);
      addToast(`Indexed "${res.data.title}" (${res.data.pageCount} pages, ${res.data.chunkCount} clauses).`, 'success');
      await loadRulesAndDocs();
      // Automatically extract proposed rule drafts after indexing for prominent 1-click customization
      if (res.data?.docId) {
        handleProposeRules(res.data.docId, res.data.title);
      }
    } catch (err) {
      addToast(`Failed to index PDF: ${err.message}`, 'error');
    } finally {
      setUploadingDoc(false);
    }
  };

  const handleProposeRules = async (docId, docTitle = '') => {
    setProposingDocId(docId);
    try {
      const res = await api.proposeRulesFromDoc(docId, 8);
      setProposedRules(res.data || []);
      setProposedSourceTitle(res.docTitle || docTitle || 'Uploaded Statutory PDF');
      if ((res.data || []).length === 0) {
        addToast('No extractable English statutory clauses found in this PDF.', 'info');
      } else {
        addToast(`Extracted ${(res.data || []).length} customizable rule drafts from "${res.docTitle || docTitle}".`, 'success');
      }
    } catch (err) {
      addToast(`Could not propose rules: ${err.message}`, 'error');
    } finally {
      setProposingDocId(null);
    }
  };

  const handleDeleteDoc = async (docId) => {
    try {
      await api.deleteKnowledgeDoc(docId);
      addToast('Supplementary document removed.', 'info');
      setDocSearchResults(prev => prev.filter(r => r.docId !== docId));
      setProposedRules(prev => prev.filter(r => r.sourceDocument?.docId !== docId));
      loadRulesAndDocs();
    } catch (err) {
      addToast(`Failed to remove document: ${err.message}`, 'error');
    }
  };

  const handleSearchKnowledge = async (e) => {
    e.preventDefault();
    if (!docSearchQuery.trim()) return;
    setSearchingDocs(true);
    try {
      const res = await api.searchKnowledge(docSearchQuery, 5);
      setDocSearchResults(res.data || []);
    } catch (err) {
      addToast(`Search failed: ${err.message}`, 'error');
    } finally {
      setSearchingDocs(false);
    }
  };

  const convertSearchHitToRuleDraft = (hit) => {
    openCreateRule({
      name: `${hit.docTitle} — ${hit.heading || 'Clause Rule'}`.slice(0, 68),
      description: hit.text?.slice(0, 260) || '',
      pillar: 'legal_metrology',
      severity: 'warning',
      legalReference: `${hit.docTitle} — Page ${hit.page} (${hit.heading})`,
      provision: hit.heading || 'Gazette Clause',
      sourceDocument: { docId: hit.docId, title: hit.docTitle, page: hit.page, heading: hit.heading },
      ruleConfig: {
        evaluatorType: 'keyword_presence',
        targetField: 'all_text',
        targetPanel: 'all',
        patterns: docSearchQuery.split(/\s+/).filter(w => w.length >= 3).slice(0, 3),
        matchMode: 'any',
        missingVerdict: 'review_required'
      }
    });
  };

  const customRulesCount = rules.filter(r => r.isCustom).length;

  const filtered = rules.filter(r => {
    const q = searchTerm.toLowerCase();
    const matchesSearch =
      r.ruleId?.toLowerCase().includes(q) ||
      r.name?.toLowerCase().includes(q) ||
      r.description?.toLowerCase().includes(q) ||
      r.legalReference?.toLowerCase().includes(q) ||
      r.provision?.toLowerCase().includes(q);

    if (!matchesSearch) return false;
    if (selectedPillar === 'custom') return Boolean(r.isCustom);
    if (selectedPillar !== 'all' && r.pillar !== selectedPillar) return false;
    return true;
  });

  const pillars = [
    { id: 'all', label: `All (${rules.length})` },
    { id: 'custom', label: `Custom (${customRulesCount})` },
    { id: 'legal_metrology', label: 'Statutory Metrology' },
    { id: 'product_master', label: 'Master Consistency' },
    { id: 'brand_identity', label: 'Brand Identity' },
    { id: 'visual_legibility', label: 'Visual Legibility' }
  ];

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-6 max-w-7xl mx-auto pb-20"
    >
      {/* Header Context Bar + Prominent Rule & Gazette Actions */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg sm:text-xl font-semibold text-primary tracking-tight">
            Modular Compliance Rule Studio &amp; Gazette Knowledge
          </h2>
          <p className="text-xs text-secondary mt-0.5">
            Customize built-in Legal Metrology 2011 rules, build modular checks with live regex/keyword testing, or draft rules directly from official government PDFs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-surface-raised border border-subtle hover:border-pink-500/40 text-primary text-xs font-semibold cursor-pointer shadow-soft-sm transition-all">
            <Upload className="w-3.5 h-3.5 text-pink-500" />
            <span>{uploadingDoc ? 'Indexing Gazette PDF...' : 'Upload Statutory PDF'}</span>
            <input
              type="file"
              accept="application/pdf"
              disabled={uploadingDoc}
              onChange={handleUploadKnowledgePdf}
              className="hidden"
            />
          </label>

          <Button
            variant="gradient"
            icon={Plus}
            onClick={() => openCreateRule(null)}
          >
            Add Modular Rule
          </Button>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <DoubleLayerCard innerClassName="p-3">
        <div className="flex flex-col md:flex-row items-center justify-between gap-3 text-xs">
          <div className="w-full md:w-80">
            <Input
              icon={Search}
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              placeholder="Search rules by ID, provision, or citation..."
            />
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto w-full md:w-auto pb-1 md:pb-0">
            {pillars.map(p => (
              <button
                key={p.id}
                onClick={() => setSelectedPillar(p.id)}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-all shrink-0 ${
                  selectedPillar === p.id
                    ? 'tactile-active-nav font-semibold shadow-sm'
                    : 'text-secondary hover:text-primary hover:bg-surface-interactive'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </DoubleLayerCard>

      {/* SUPPLEMENTARY STATUTORY PDF KNOWLEDGE + PROPOSED RULE GENERATOR */}
      <DoubleLayerCard
        header={
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-semibold text-primary flex items-center gap-2">
                <Sparkles className="w-3.5 h-3.5 text-pink-500" />
                Government Gazette PDF Store &amp; Rule Extractor
              </h3>
              <p className="text-[11px] text-muted">
                Upload official Legal Metrology PDFs (e.g. G.S.R. 629(E) 2017, G.S.R. 456(E) 2023) to index clauses and draft modular rules for review.
              </p>
            </div>
            <label className="btn-shimmer inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-primary text-primary-btn text-xs font-semibold cursor-pointer shadow-sm self-start sm:self-auto">
              <Upload className="w-3.5 h-3.5" />
              <span>{uploadingDoc ? 'Indexing PDF...' : 'Upload Gazette PDF'}</span>
              <input
                type="file"
                accept="application/pdf"
                disabled={uploadingDoc}
                onChange={handleUploadKnowledgePdf}
                className="hidden"
              />
            </label>
          </div>
        }
      >
        <div className="space-y-4 text-xs">
          {knowledgeDocs.length === 0 ? (
            <div className="p-4 rounded-xl bg-surface-subtle border border-subtle text-[11px] text-muted text-center">
              No statutory PDFs uploaded yet. Upload a Legal Metrology gazette notification above to extract clauses and generate customizable rules.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {knowledgeDocs.map(doc => (
                <div
                  key={doc.docId}
                  className="p-3 rounded-xl bg-surface-subtle border border-subtle flex items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <FileText className="w-3.5 h-3.5 text-pink-500 shrink-0" />
                      <span className="font-semibold text-primary truncate">{doc.title}</span>
                    </div>
                    <div className="text-[10px] font-mono text-muted">
                      {doc.pageCount} pages • {doc.chunkCount} indexed clauses • {doc.status.replace(/_/g, ' ')}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={Wand2}
                      disabled={proposingDocId === doc.docId}
                      onClick={() => handleProposeRules(doc.docId, doc.title)}
                    >
                      {proposingDocId === doc.docId ? 'Extracting...' : 'Draft Rules'}
                    </Button>
                    <button
                      type="button"
                      onClick={() => handleDeleteDoc(doc.docId)}
                      className="p-1.5 rounded-lg text-muted hover:text-red-500 hover:bg-surface transition-colors"
                      title="Delete document"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Proposed Rules Extracted from Uploaded PDF */}
          {proposedRules.length > 0 && (
            <div className="p-3.5 rounded-xl bg-surface border border-pink-500/30 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[11px] font-mono uppercase tracking-wider font-semibold text-pink-600 dark:text-pink-400">
                    Proposed Rules from "{proposedSourceTitle}" ({proposedRules.length})
                  </span>
                  <p className="text-[11px] text-muted">
                    Review, customize thresholds or keywords, and click Activate — never silently overwrites deterministic rules.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setProposedRules([])}
                  className="text-[11px] text-muted hover:text-primary underline"
                >
                  Clear Drafts
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {proposedRules.map((draft, i) => (
                  <div key={draft.ruleId + i} className="p-3 rounded-xl bg-surface-subtle border border-subtle flex flex-col justify-between gap-2.5">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-primary text-xs truncate">{draft.name}</span>
                        <Badge variant="neutral" size="sm">{draft.ruleConfig?.evaluatorType?.replace(/_/g, ' ')}</Badge>
                      </div>
                      <p className="text-[11px] text-secondary line-clamp-2">{draft.description}</p>
                      <div className="text-[10px] font-mono text-muted truncate">
                        {draft.legalReference}
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        variant="gradient"
                        icon={Plus}
                        onClick={() => openCreateRule(draft)}
                      >
                        Customize &amp; Add Rule
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Search Indexed Clauses */}
          <form onSubmit={handleSearchKnowledge} className="flex items-center gap-2">
            <div className="flex-1">
              <Input
                icon={Search}
                value={docSearchQuery}
                onChange={(e) => setDocSearchQuery(e.target.value)}
                placeholder="Search uploaded statutory PDFs (e.g. QR code, country of origin, combination package, MRP)..."
              />
            </div>
            <Button type="submit" variant="secondary" disabled={searchingDocs || !docSearchQuery.trim()}>
              {searchingDocs ? 'Searching...' : 'Search Clauses'}
            </Button>
          </form>

          {docSearchResults.length > 0 && (
            <div className="space-y-2">
              {docSearchResults.map((hit, idx) => (
                <div key={hit.chunkId || idx} className="p-3 rounded-xl bg-surface-subtle border border-subtle space-y-1.5">
                  <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-muted">
                    <span className="text-primary font-semibold">{hit.docTitle}</span>
                    <span>Page {hit.page} • {hit.heading}</span>
                  </div>
                  <p className="text-[11px] text-secondary leading-relaxed">{hit.text}</p>
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={Plus}
                      onClick={() => convertSearchHitToRuleDraft(hit)}
                    >
                      Convert Clause to Modular Rule
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </DoubleLayerCard>

      {/* Rules List */}
      <DoubleLayerCard innerClassName="p-0 overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-xs text-muted space-y-2">
            <div className="w-6 h-6 rounded-full border-2 border-pink-500 border-t-transparent animate-spin mx-auto" />
            <p>Loading curated rule registry...</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-xs text-muted space-y-3">
            <p>No rules match your filter criteria.</p>
            <Button size="sm" variant="gradient" icon={Plus} onClick={() => openCreateRule(null)}>
              Create Custom Modular Rule
            </Button>
          </div>
        ) : (
          <div className="divide-y divide-subtle">
            {filtered.map(rule => {
              const isEnabled = rule.status === 'enabled';
              return (
                <div
                  key={rule.ruleId}
                  className="p-4 sm:px-5 flex flex-col md:flex-row md:items-center justify-between gap-4 text-xs hover:bg-surface-subtle transition-colors"
                >
                  <div className="space-y-1.5 flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-bold text-primary">
                        {rule.ruleId}
                      </span>
                      <span className="text-muted">•</span>
                      <span className="font-semibold text-primary">
                        {rule.name}
                      </span>
                      {rule.isCustom && (
                        <Badge variant="accent" size="sm">
                          CUSTOM • {(rule.ruleConfig?.evaluatorType || rule.validationType).replace(/_/g, ' ')}
                        </Badge>
                      )}
                      <Badge variant="neutral" size="sm">
                        {rule.pillar.replace(/_/g, ' ')}
                      </Badge>
                      <span className="text-muted font-mono text-[10px]">
                        v{rule.version}
                      </span>
                    </div>

                    <p className="text-secondary text-[11px] leading-relaxed max-w-3xl">
                      {rule.description}
                    </p>

                    <div className="flex items-center flex-wrap gap-3 text-[10px] font-mono text-muted">
                      <span>Citation: {rule.legalReference}</span>
                      <span>•</span>
                      <span>Min Conf: {Math.round((rule.minOcrConfidence ?? 0.8) * 100)}%</span>
                      {rule.effectiveDate && (
                        <>
                          <span>•</span>
                          <span>Effective: {rule.effectiveDate}</span>
                        </>
                      )}
                      {rule.requiresPhysicalDimensions && (
                        <>
                          <span>•</span>
                          <span className="text-amber-600 dark:text-amber-400">Abstains without mm calibration</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0 self-start md:self-auto flex-wrap">
                    <button
                      onClick={() => setSelectedRuleDetail(rule)}
                      className="text-xs text-secondary hover:text-primary underline font-mono px-1"
                    >
                      Inspect
                    </button>

                    <button
                      onClick={() => openEditRule(rule)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border border-subtle hover:border-pink-500/40 hover:bg-surface-interactive text-xs text-primary transition-colors"
                      title="Customize threshold, severity, or modular logic"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5 text-pink-500" />
                      <span>Customize</span>
                    </button>

                    <button
                      onClick={() => handleToggleStatus(rule)}
                      className="flex items-center gap-1.5 px-3 py-1 rounded-xl border border-subtle hover:bg-surface-interactive transition-colors"
                    >
                      {isEnabled ? (
                        <>
                          <ToggleRight className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                          <span className="font-mono text-[10px] uppercase font-bold text-emerald-700 dark:text-emerald-300">
                            ENABLED
                          </span>
                        </>
                      ) : (
                        <>
                          <ToggleLeft className="w-5 h-5 text-muted" />
                          <span className="font-mono text-[10px] uppercase text-muted">
                            DISABLED
                          </span>
                        </>
                      )}
                    </button>

                    {rule.isCustom && (
                      <button
                        onClick={() => handleDeleteCustomRule(rule)}
                        className="p-1.5 rounded-lg text-muted hover:text-red-500 hover:bg-surface transition-colors"
                        title="Delete custom rule"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </DoubleLayerCard>

      {/* RULE DETAILS MODAL */}
      <Modal
        isOpen={!!selectedRuleDetail}
        onClose={() => setSelectedRuleDetail(null)}
        title={selectedRuleDetail ? `${selectedRuleDetail.ruleId}: ${selectedRuleDetail.name}` : ''}
        subtitle="Specification, provenance, and abstention mechanics"
      >
        {selectedRuleDetail && (
          <div className="space-y-4 text-xs">
            <div className="p-3 rounded-xl bg-surface-subtle space-y-2">
              <span className="text-[10px] font-mono uppercase text-muted block">Description &amp; Intent</span>
              <p className="text-primary leading-relaxed">
                {selectedRuleDetail.description}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-surface-subtle">
                <span className="text-[10px] font-mono uppercase text-muted block">Pillar Category</span>
                <span className="font-semibold text-primary capitalize">
                  {selectedRuleDetail.pillar.replace(/_/g, ' ')}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-surface-subtle">
                <span className="text-[10px] font-mono uppercase text-muted block">Min OCR Confidence</span>
                <span className="font-mono text-primary">
                  {Math.round((selectedRuleDetail.minOcrConfidence ?? 0.8) * 100)}%
                </span>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-surface-subtle space-y-1">
              <span className="text-[10px] font-mono uppercase text-muted block">Statutory Reference</span>
              <p className="font-mono text-[11px] text-primary">
                {selectedRuleDetail.legalReference}
              </p>
              {selectedRuleDetail.effectiveDate && (
                <p className="font-mono text-[10px] text-muted">
                  Effective Date: {selectedRuleDetail.effectiveDate} • Provision: {selectedRuleDetail.provision || 'N/A'}
                </p>
              )}
            </div>

            {selectedRuleDetail.ruleConfig && (
              <div className="p-3 rounded-xl bg-surface-subtle space-y-1">
                <span className="text-[10px] font-mono uppercase text-muted block">Modular Rule Configuration</span>
                <pre className="text-[10px] font-mono text-secondary overflow-x-auto">
                  {JSON.stringify(selectedRuleDetail.ruleConfig, null, 2)}
                </pre>
              </div>
            )}

            {selectedRuleDetail.exceptions?.length > 0 && (
              <div className="p-3 rounded-xl bg-surface-subtle space-y-1">
                <span className="text-[10px] font-mono uppercase text-muted block">Applicability &amp; Exceptions</span>
                <ul className="list-disc pl-4 text-[11px] text-secondary space-y-0.5">
                  {selectedRuleDetail.exceptions.map((ex, i) => (
                    <li key={i}>{ex}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex justify-between pt-2">
              <Button
                variant="secondary"
                icon={SlidersHorizontal}
                onClick={() => {
                  const r = selectedRuleDetail;
                  setSelectedRuleDetail(null);
                  openEditRule(r);
                }}
              >
                Customize Rule
              </Button>
              <Button
                variant="primary"
                onClick={() => setSelectedRuleDetail(null)}
              >
                Close Rule Specs
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* MODULAR RULE BUILDER / CUSTOMIZER MODAL */}
      <RuleBuilderModal
        isOpen={builderOpen}
        onClose={() => setBuilderOpen(false)}
        initialRule={builderInitialRule}
        mode={builderMode}
        onSaved={handleRuleSaved}
      />
    </motion.div>
  );
}
