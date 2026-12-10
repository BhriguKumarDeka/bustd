import { callGroqChat } from './groqClient.js';

/**
 * Optional Groq Explanation Enhancement (Strictly Grounded in Deterministic Findings).
 * Never mutates rule verdicts, statuses, severities, or OCR confidences.
 */
export async function enrichFindingsExplanations({ findings, retrievedProvisions = [], enabled = true }) {
  if (!enabled) return { used: false, reason: 'Disabled' };

  const actionable = findings.filter(
    f => f.status === 'potential_non_compliance' || f.status === 'potential_issue' || f.status === 'review_required'
  );
  if (actionable.length === 0) {
    return { used: false, reason: 'No flagged findings requiring explanation enrichment' };
  }

  const promptPayload = {
    findings: actionable.slice(0, 6).map(f => ({
      findingId: f.findingId,
      ruleId: f.ruleId,
      status: f.status,
      expectedValue: f.expectedValue,
      detectedValue: f.detectedValue,
      statutoryCitation: f.statutoryCitation
    })),
    supplementaryProvisions: retrievedProvisions.slice(0, 3).map(p => ({
      docTitle: p.docTitle,
      page: p.page,
      heading: p.heading,
      excerpt: (p.text || '').slice(0, 300)
    }))
  };

  const result = await callGroqChat({
    model: process.env.GROQ_MODEL_FAST || 'openai/gpt-oss-20b',
    maxTokens: 550,
    responseFormat: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content:
          'You are a Legal Metrology QA assistant. Write concise, accurate recommendedAction sentences grounded strictly in the provided findings and statutory citations. Do not change verdicts or invent missing values. Return JSON: {"actions": {"<findingId>": "<recommended action>"}}'
      },
      {
        role: 'user',
        content: JSON.stringify(promptPayload)
      }
    ]
  });

  if (!result.success || !result.content) {
    return { used: false, reason: result.reason || 'Groq unavailable' };
  }

  try {
    const parsed = JSON.parse(result.content);
    const actions = parsed?.actions || {};
    let updatedCount = 0;
    for (const f of findings) {
      const suggestion = actions[f.findingId];
      if (typeof suggestion === 'string' && suggestion.trim().length > 10) {
        f.recommendedAction = suggestion.trim();
        updatedCount += 1;
      }
    }
    return {
      used: updatedCount > 0,
      model: result.model,
      keySlot: result.keySlot,
      updatedCount
    };
  } catch {
    return { used: false, reason: 'Invalid JSON returned by Groq explanation helper' };
  }
}
