import fs from 'fs';
import { getInitialSeedData } from './data/seedData.js';
import { evaluateRules } from './services/ruleEngine.js';

const inputRaw = fs.readFileSync(0, 'utf-8');
const cases = JSON.parse(inputRaw);
const rules = getInitialSeedData().rules;

const results = cases.map((item) => {
  const packageMetadata = item.pdpDimensions
    ? {
        dimensions: {
          ...item.pdpDimensions,
          pdpAreaSqCm: Number(
            ((Number(item.pdpDimensions.pdpWidth) * Number(item.pdpDimensions.pdpHeight)) / 100).toFixed(2)
          ),
          measurementSource: 'user_input',
          measurementConfidence: 1
        }
      }
    : { dimensions: { measurementSource: 'unprovided', measurementConfidence: 0 } };

  const evalFirst = evaluateRules({
    productSnapshot: null,
    packageMetadata,
    inspectionMode: 'statutory_only',
    extractedFields: item.extractedFields || {},
    activeRules: rules,
    assets: item.assets || []
  });

  // Verify 100% determinism on identical repeat invocation
  const evalSecond = evaluateRules({
    productSnapshot: null,
    packageMetadata,
    inspectionMode: 'statutory_only',
    extractedFields: item.extractedFields || {},
    activeRules: rules,
    assets: item.assets || []
  });

  const deterministic = JSON.stringify(evalFirst.findings) === JSON.stringify(evalSecond.findings);

  return {
    caseId: item.caseId,
    deterministic,
    findings: evalFirst.findings,
    summary: evalFirst.summary
  };
});

process.stdout.write(JSON.stringify(results));
