import React, { useState, useEffect } from 'react';
import { Sparkles, Play, CheckCircle2, AlertTriangle, HelpCircle, ShieldCheck } from 'lucide-react';
import Modal from './Modal';
import Button from './ui/Button';
import Input from './ui/Input';
import Badge from './ui/Badge';
import { api } from '../services/api';

const PRESET_TEMPLATES = [
  {
    id: 'qr_electronics',
    label: 'QR Code (2023 Amend.)',
    data: {
      ruleId: 'CUST-LM-QR23',
      name: 'Electronic Product QR Code Disclosure',
      description: 'Verifies presence of QR code prompt or scannable sizing disclosure per G.S.R. 456(E) / Legal Metrology 2023 Amendment.',
      pillar: 'legal_metrology',
      severity: 'warning',
      legalReference: 'Legal Metrology (Packaged Commodities) Amendment Rules, 2023 — G.S.R. 456(E)',
      provision: 'Rule 6(1)(f) Proviso',
      effectiveDate: '2023-07-01',
      minOcrConfidence: 0.78,
      applicableCategories: ['all'],
      ruleConfig: {
        evaluatorType: 'keyword_presence',
        targetField: 'all_text',
        targetPanel: 'back',
        patterns: ['QR code', 'scan'],
        matchMode: 'any',
        caseSensitive: false,
        missingVerdict: 'review_required'
      }
    }
  },
  {
    id: 'mfg_date_regex',
    label: 'Mfg Date Pattern',
    data: {
      ruleId: 'CUST-LM-DATE',
      name: 'Month & Year of Manufacture Format',
      description: 'Validates presence of Month/Year of manufacture or pre-packing in MM/YYYY or MMM YYYY format.',
      pillar: 'legal_metrology',
      severity: 'critical',
      legalReference: 'Legal Metrology (Packaged Commodities) Rules, 2011 — Rule 6(1)(d)',
      provision: 'Rule 6(1)(d)',
      effectiveDate: '2011-04-01',
      minOcrConfidence: 0.80,
      applicableCategories: ['all'],
      ruleConfig: {
        evaluatorType: 'regex_match',
        targetField: 'all_text',
        targetPanel: 'all',
        regex: '(Mfg|PKD|Packed|Manufacture|Best Before|Exp).*(\\d{2}[/-]\\d{2,4}|[A-Za-z]{3}\\s*\\d{4})',
        patterns: [],
        matchMode: 'any',
        caseSensitive: false,
        missingVerdict: 'review_required'
      }
    }
  },
  {
    id: 'banned_claims',
    label: 'Banned Claim Guard',
    data: {
      ruleId: 'CUST-BR-CLAIM',
      name: 'Prohibited Absolute / Misleading Claims',
      description: 'Flags unsubstantiated absolute claims such as "100% guarantee", "zero tax", or "free gift without terms".',
      pillar: 'brand_identity',
      severity: 'warning',
      legalReference: 'Consumer Protection Act / CCPA Advertising Guidelines',
      provision: 'Unfair Claim Guard',
      effectiveDate: '2026-01-01',
      minOcrConfidence: 0.75,
      applicableCategories: ['all'],
      ruleConfig: {
        evaluatorType: 'prohibited_phrase',
        targetField: 'all_text',
        targetPanel: 'all',
        patterns: ['100% cure', 'tax free', 'miracle result'],
        matchMode: 'any',
        caseSensitive: false,
        missingVerdict: 'potential_non_compliance'
      }
    }
  },
  {
    id: 'fssai_lic',
    label: '14-Digit FSSAI / Lic',
    data: {
      ruleId: 'CUST-LM-LIC14',
      name: '14-Digit Statutory License Format',
      description: 'Checks that any printed FSSAI / BIS / registration license number contains 14 digits cleanly.',
      pillar: 'legal_metrology',
      severity: 'critical',
      legalReference: 'Schedule Supplementary Food & Commodity Labeling Standard',
      provision: 'License Format Check',
      effectiveDate: '2026-01-01',
      minOcrConfidence: 0.82,
      applicableCategories: ['all'],
      ruleConfig: {
        evaluatorType: 'regex_match',
        targetField: 'all_text',
        targetPanel: 'back',
        regex: '(Lic\\.?\\s*No\\.?|FSSAI|Reg\\.?\\s*No\\.?)[:\\s#-]*\\d{14}',
        patterns: [],
        matchMode: 'any',
        caseSensitive: false,
        missingVerdict: 'review_required'
      }
    }
  }
];

function buildInitialState(initialRule) {
  const cfg = initialRule?.ruleConfig || {};
  const patternsArr = Array.isArray(cfg.patterns) ? cfg.patterns : [];
  return {
    ruleId: initialRule?.ruleId || '',
    name: initialRule?.name || '',
    description: initialRule?.description || '',
    pillar: initialRule?.pillar || 'legal_metrology',
    severity: initialRule?.severity || 'warning',
    legalReference: initialRule?.legalReference || 'Legal Metrology (Packaged Commodities) Rules, 2011',
    provision: initialRule?.provision || '',
    effectiveDate: initialRule?.effectiveDate || new Date().toISOString().slice(0, 10),
    minOcrConfidence: initialRule?.minOcrConfidence ?? 0.80,
    requiresPhysicalDimensions: Boolean(initialRule?.requiresPhysicalDimensions),
    applicableCategoriesText: Array.isArray(initialRule?.applicableCategories)
      ? initialRule.applicableCategories.join(', ')
      : 'all',
    exceptionsText: Array.isArray(initialRule?.exceptions)
      ? initialRule.exceptions.join('; ')
      : '',
    sourceDocument: initialRule?.sourceDocument || null,
    evaluatorType: cfg.evaluatorType || (['keyword_presence', 'regex_match', 'prohibited_phrase', 'field_master_parity', 'numeric_range'].includes(initialRule?.validationType) ? initialRule.validationType : 'keyword_presence'),
    targetField: cfg.targetField || initialRule?.field || 'all_text',
    targetPanel: cfg.targetPanel || 'all',
    patternsText: patternsArr.join(', '),
    regex: cfg.regex || '',
    matchMode: cfg.matchMode || 'any',
    caseSensitive: Boolean(cfg.caseSensitive),
    expectedValue: cfg.expectedValue || '',
    minValue: cfg.minValue ?? '',
    maxValue: cfg.maxValue ?? '',
    missingVerdict: cfg.missingVerdict || 'review_required',
    status: initialRule?.status || 'enabled'
  };
}

export default function RuleBuilderModal({ isOpen, onClose, initialRule = null, mode = 'create', onSaved }) {
  const [form, setForm] = useState(() => buildInitialState(initialRule));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [sampleText, setSampleText] = useState('MRP Rs. 60.00 (incl. of all taxes)\nNET QUANTITY: 10 N\nMfg Date: 08/2026\nScan QR code for product details\nCountry of Origin: India');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);

  const isBuiltInEdit = mode === 'edit' && initialRule && !initialRule.isCustom;

  useEffect(() => {
    if (isOpen) {
      setForm(buildInitialState(initialRule));
      setError('');
      setTestResult(null);
    }
  }, [isOpen, initialRule]);

  const applyTemplate = (tpl) => {
    setForm(buildInitialState(tpl.data));
    setTestResult(null);
  };

  const buildPayload = () => {
    const patterns = form.patternsText
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const applicableCategories = form.applicableCategoriesText
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const exceptions = form.exceptionsText
      .split(';')
      .map(s => s.trim())
      .filter(Boolean);

    return {
      ruleId: form.ruleId.trim(),
      name: form.name.trim(),
      description: form.description.trim(),
      pillar: form.pillar,
      field: form.targetField || 'custom_declaration',
      severity: form.severity,
      legalReference: form.legalReference.trim(),
      provision: form.provision.trim(),
      effectiveDate: form.effectiveDate.trim(),
      minOcrConfidence: Number(form.minOcrConfidence) || 0.80,
      requiresPhysicalDimensions: Boolean(form.requiresPhysicalDimensions),
      applicableCategories: applicableCategories.length ? applicableCategories : ['all'],
      exceptions,
      sourceDocument: form.sourceDocument,
      status: form.status,
      validationType: isBuiltInEdit ? initialRule.validationType : form.evaluatorType,
      ...(!isBuiltInEdit && {
        ruleConfig: {
          evaluatorType: form.evaluatorType,
          targetField: form.targetField,
          targetPanel: form.targetPanel,
          patterns,
          regex: form.regex.trim(),
          matchMode: form.matchMode,
          caseSensitive: form.caseSensitive,
          expectedValue: form.expectedValue.trim(),
          minValue: form.minValue === '' ? null : Number(form.minValue),
          maxValue: form.maxValue === '' ? null : Number(form.maxValue),
          missingVerdict: form.missingVerdict
        }
      })
    };
  };

  const handleDryRunTest = async () => {
    setTesting(true);
    setError('');
    try {
      const payload = buildPayload();
      const res = await api.testRule({
        rule: payload,
        sampleText,
        panel: form.targetPanel === 'all' ? 'back' : form.targetPanel,
        confidence: 0.94
      });
      setTestResult(res.data);
    } catch (err) {
      setError(`Dry-run test failed: ${err.message}`);
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.name.trim() || !form.description.trim()) {
      setError('Rule name and description are required.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const payload = buildPayload();
      let res;
      if (mode === 'edit' && initialRule?.ruleId) {
        res = await api.updateRule(initialRule.ruleId, payload);
      } else {
        res = await api.createRule(payload);
      }
      if (onSaved) onSaved(res.data, mode);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={mode === 'edit' ? `Customize Rule: ${initialRule?.ruleId}` : 'Modular Compliance Rule Builder'}
      subtitle={
        isBuiltInEdit
          ? 'Customize statutory confidence gates, severity, citation & applicability without altering core logic'
          : 'Author a reusable inspection rule or customize an extracted Gazette PDF clause'
      }
      maxWidth="max-w-3xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        {mode !== 'edit' && (
          <div className="p-3 rounded-xl bg-surface-subtle border border-subtle space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-mono uppercase tracking-wider text-muted flex items-center gap-1.5">
                <Sparkles className="w-3 h-3 text-pink-500" />
                Quick-Start Modular Presets
              </span>
              {form.sourceDocument?.title && (
                <Badge variant="accent" size="sm">
                  Source: {form.sourceDocument.title} (p.{form.sourceDocument.page})
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {PRESET_TEMPLATES.map(tpl => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => applyTemplate(tpl)}
                  className="px-2.5 py-1 rounded-lg bg-surface border border-subtle hover:border-pink-500/50 text-[11px] font-medium text-primary transition-colors"
                >
                  + {tpl.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 text-[11px]">
            {error}
          </div>
        )}

        {/* Identity & Metadata */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-mono text-secondary mb-1">Rule ID (Optional auto)</label>
            <Input
              value={form.ruleId}
              disabled={mode === 'edit'}
              onChange={(e) => setForm(f => ({ ...f, ruleId: e.target.value.toUpperCase() }))}
              placeholder="e.g. CUST-LM-2026"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[11px] font-mono text-secondary mb-1">Rule Title *</label>
            <Input
              required
              value={form.name}
              onChange={(e) => setForm(f => ({ ...f, name: e.target.value }))}
              placeholder="e.g. Electronic Product QR Code Disclosure"
            />
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-mono text-secondary mb-1">Rule Description / Requirement *</label>
          <textarea
            required
            rows={2}
            value={form.description}
            onChange={(e) => setForm(f => ({ ...f, description: e.target.value }))}
            placeholder="Describe what statutory or brand declaration must appear..."
            className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary focus:outline-none focus:border-pink-500 text-xs"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-mono text-secondary mb-1">Pillar Category</label>
            <select
              value={form.pillar}
              onChange={(e) => setForm(f => ({ ...f, pillar: e.target.value }))}
              className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary text-xs"
            >
              <option value="legal_metrology">Statutory Legal Metrology</option>
              <option value="product_master">Product Master Parity</option>
              <option value="brand_identity">Brand Identity</option>
              <option value="visual_legibility">Visual Legibility</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-mono text-secondary mb-1">Severity Level</label>
            <select
              value={form.severity}
              onChange={(e) => setForm(f => ({ ...f, severity: e.target.value }))}
              className="w-full px-3 py-2 rounded-xl bg-surface-subtle border border-subtle text-primary text-xs"
            >
              <option value="critical">Critical</option>
              <option value="warning">Warning</option>
              <option value="info">Info</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-mono text-secondary mb-1">
              Min OCR Confidence ({Math.round(form.minOcrConfidence * 100)}%)
            </label>
            <input
              type="range"
              min="0.50"
              max="0.95"
              step="0.01"
              value={form.minOcrConfidence}
              onChange={(e) => setForm(f => ({ ...f, minOcrConfidence: parseFloat(e.target.value) }))}
              className="w-full accent-pink-500 mt-2"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-mono text-secondary mb-1">Statutory Citation / Document</label>
            <Input
              value={form.legalReference}
              onChange={(e) => setForm(f => ({ ...f, legalReference: e.target.value }))}
              placeholder="e.g. G.S.R. 629(E) Rule 6(1)(aa)"
            />
          </div>
          <div>
            <label className="block text-[11px] font-mono text-secondary mb-1">Applicable Categories (comma-sep or "all")</label>
            <Input
              value={form.applicableCategoriesText}
              onChange={(e) => setForm(f => ({ ...f, applicableCategoriesText: e.target.value }))}
              placeholder="all (or Electronics, Cosmetics, master_matched)"
            />
          </div>
        </div>

        {/* Modular Logic Config (only for modular / custom rules) */}
        {!isBuiltInEdit && (
          <div className="p-3.5 rounded-xl bg-surface-subtle border border-subtle space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-mono uppercase tracking-wider font-semibold text-primary">
                Modular Validation Engine Block
              </span>
              <span className="text-[10px] font-mono text-muted">Deterministic • Confidence-Gated</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-mono text-secondary mb-1">Validation Module</label>
                <select
                  value={form.evaluatorType}
                  onChange={(e) => setForm(f => ({ ...f, evaluatorType: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl bg-surface border border-subtle text-primary text-xs"
                >
                  <option value="keyword_presence">Keyword / Phrase Presence</option>
                  <option value="regex_match">Regex Format Validator</option>
                  <option value="prohibited_phrase">Prohibited Phrase Guard</option>
                  <option value="field_master_parity">Expected Value / Master Parity</option>
                  <option value="numeric_range">Numeric Range Check</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-mono text-secondary mb-1">Target Panel Scope</label>
                <select
                  value={form.targetPanel}
                  onChange={(e) => setForm(f => ({ ...f, targetPanel: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl bg-surface border border-subtle text-primary text-xs"
                >
                  <option value="all">All Panels (Reconciled)</option>
                  <option value="front">Front (PDP) Only</option>
                  <option value="back">Back Panel Only</option>
                  <option value="side">Side Panel Only</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-mono text-secondary mb-1">Missing Evidence Verdict</label>
                <select
                  value={form.missingVerdict}
                  onChange={(e) => setForm(f => ({ ...f, missingVerdict: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl bg-surface border border-subtle text-primary text-xs"
                >
                  <option value="review_required">Review Required (Safe Abstain)</option>
                  <option value="potential_non_compliance">Potential Non-Compliance</option>
                </select>
              </div>
            </div>

            {(form.evaluatorType === 'keyword_presence' || form.evaluatorType === 'prohibited_phrase') && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-mono text-secondary mb-1">
                    {form.evaluatorType === 'prohibited_phrase'
                      ? 'Prohibited Phrases (comma-separated)'
                      : 'Required Keywords / Phrases (comma-separated)'}
                  </label>
                  <Input
                    value={form.patternsText}
                    onChange={(e) => setForm(f => ({ ...f, patternsText: e.target.value }))}
                    placeholder="e.g. QR code, scan, Country of Origin"
                  />
                </div>
                {form.evaluatorType === 'keyword_presence' && (
                  <div>
                    <label className="block text-[11px] font-mono text-secondary mb-1">Match Mode</label>
                    <select
                      value={form.matchMode}
                      onChange={(e) => setForm(f => ({ ...f, matchMode: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl bg-surface border border-subtle text-primary text-xs"
                    >
                      <option value="any">Match ANY phrase</option>
                      <option value="all">Require ALL phrases</option>
                    </select>
                  </div>
                )}
              </div>
            )}

            {form.evaluatorType === 'regex_match' && (
              <div>
                <label className="block text-[11px] font-mono text-secondary mb-1">Regular Expression Pattern (JS/PCRE)</label>
                <Input
                  value={form.regex}
                  onChange={(e) => setForm(f => ({ ...f, regex: e.target.value }))}
                  placeholder="e.g. (Mfg|PKD).*\\d{2}/\\d{4}"
                />
              </div>
            )}

            {form.evaluatorType === 'field_master_parity' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-mono text-secondary mb-1">Target Canonical Field</label>
                  <select
                    value={form.targetField}
                    onChange={(e) => setForm(f => ({ ...f, targetField: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl bg-surface border border-subtle text-primary text-xs"
                  >
                    <option value="all_text">Full OCR Text</option>
                    <option value="mrp">MRP Declaration</option>
                    <option value="net_quantity">Net Quantity</option>
                    <option value="country_of_origin">Country of Origin</option>
                    <option value="manufacturer_details">Manufacturer Address</option>
                    <option value="consumer_care">Consumer Care</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-secondary mb-1">Expected String Value</label>
                  <Input
                    value={form.expectedValue}
                    onChange={(e) => setForm(f => ({ ...f, expectedValue: e.target.value }))}
                    placeholder="e.g. Made in India"
                  />
                </div>
              </div>
            )}

            {form.evaluatorType === 'numeric_range' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-mono text-secondary mb-1">Min Allowed Value</label>
                  <Input
                    type="number"
                    value={form.minValue}
                    onChange={(e) => setForm(f => ({ ...f, minValue: e.target.value }))}
                    placeholder="e.g. 1"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-secondary mb-1">Max Allowed Value</label>
                  <Input
                    type="number"
                    value={form.maxValue}
                    onChange={(e) => setForm(f => ({ ...f, maxValue: e.target.value }))}
                    placeholder="e.g. 500"
                  />
                </div>
              </div>
            )}

            <label className="inline-flex items-center gap-2 text-[11px] text-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={form.requiresPhysicalDimensions}
                onChange={(e) => setForm(f => ({ ...f, requiresPhysicalDimensions: e.target.checked }))}
                className="rounded border-subtle accent-pink-500"
              />
              <span>Requires calibrated physical mm dimensions (abstains as Not Evaluated when uncalibrated)</span>
            </label>

            {/* Live Rule Sandbox Tester */}
            <div className="pt-2 border-t border-subtle space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono uppercase tracking-wider text-muted">
                  Live Rule Sandbox Tester (Preview Before Saving)
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  icon={Play}
                  disabled={testing}
                  onClick={handleDryRunTest}
                >
                  {testing ? 'Testing...' : 'Test Against Sample OCR'}
                </Button>
              </div>
              <textarea
                rows={3}
                value={sampleText}
                onChange={(e) => setSampleText(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-xl bg-surface border border-subtle text-primary font-mono text-[11px]"
              />
              {testResult && (
                <div className="p-2.5 rounded-xl bg-surface border border-subtle flex items-start gap-2.5">
                  {testResult.status === 'compliant' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                  ) : testResult.status === 'potential_non_compliance' ? (
                    <AlertTriangle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                  ) : (
                    <HelpCircle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-primary">{testResult.title}</span>
                      <Badge
                        variant={
                          testResult.status === 'compliant'
                            ? 'pass'
                            : testResult.status === 'potential_non_compliance'
                            ? 'fail'
                            : 'review'
                        }
                        size="sm"
                      >
                        {testResult.status.replace(/_/g, ' ')}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-secondary">{testResult.explanation}</p>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="gradient" icon={ShieldCheck} disabled={saving}>
            {saving ? 'Saving Rule...' : mode === 'edit' ? 'Save Customizations' : 'Save & Activate Rule'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
