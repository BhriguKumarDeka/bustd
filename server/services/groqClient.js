/**
 * Sequential Groq API Client
 * Uses GROQ_API_KEY first and falls back sequentially to GROQ_API_KEY_2 and GROQ_API_KEY_3
 * ONLY on failure or rate-limit — never fires multiple keys concurrently.
 */

const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
const KEY_COOLDOWNS = new Map();

function getConfiguredKeys() {
  return [
    { name: 'GROQ_API_KEY', value: process.env.GROQ_API_KEY },
    { name: 'GROQ_API_KEY_2', value: process.env.GROQ_API_KEY_2 },
    { name: 'GROQ_API_KEY_3', value: process.env.GROQ_API_KEY_3 }
  ]
    .map(entry => ({ name: entry.name, value: entry.value ? entry.value.trim() : '' }))
    .filter(entry => entry.value.length > 0 && !entry.value.includes('your_groq'));
}

export function getGroqStatus() {
  const keys = getConfiguredKeys();
  return {
    available: keys.length > 0,
    configuredKeys: keys.length,
    fastModel: process.env.GROQ_MODEL_FAST || 'openai/gpt-oss-20b',
    reasoningModel: process.env.GROQ_MODEL_REASONING || 'openai/gpt-oss-120b'
  };
}

export async function callGroqChat({
  messages,
  model = process.env.GROQ_MODEL_FAST || 'openai/gpt-oss-20b',
  temperature = 0.1,
  maxTokens = 600,
  responseFormat = null,
  timeoutMs = 15000
}) {
  const keys = getConfiguredKeys();
  if (keys.length === 0) {
    return { success: false, skipped: true, reason: 'No GROQ_API_KEY configured.' };
  }

  const now = Date.now();
  const orderedKeys = [
    ...keys.filter(k => (KEY_COOLDOWNS.get(k.name) || 0) <= now),
    ...keys.filter(k => (KEY_COOLDOWNS.get(k.name) || 0) > now)
  ];

  let lastError = 'Unknown Groq error';

  for (const keyEntry of orderedKeys) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const body = {
        model,
        messages,
        temperature,
        max_tokens: maxTokens
      };
      if (model.startsWith('openai/gpt-oss')) {
        body.reasoning_effort = 'low';
      }
      if (responseFormat) {
        body.response_format = responseFormat;
      }

      const res = await fetch(GROQ_CHAT_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${keyEntry.value}`
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });

      clearTimeout(timer);

      if (res.ok) {
        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content || '';
        return {
          success: true,
          content,
          model: data?.model || model,
          keySlot: keyEntry.name,
          usage: data?.usage || null
        };
      }

      const errText = await res.text();
      lastError = `${keyEntry.name} HTTP ${res.status}: ${errText.slice(0, 160)}`;

      // Cooldown rate-limited or invalid keys briefly before sequential fallback
      if (res.status === 429) {
        KEY_COOLDOWNS.set(keyEntry.name, Date.now() + 60_000);
      } else if (res.status === 401 || res.status === 403) {
        KEY_COOLDOWNS.set(keyEntry.name, Date.now() + 300_000);
      } else if (res.status >= 400 && res.status < 500) {
        // Bad request won't succeed on another key
        break;
      }
    } catch (err) {
      clearTimeout(timer);
      lastError = `${keyEntry.name} error: ${err.message}`;
      const netCode = err?.cause?.code || '';
      if (['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ECONNREFUSED'].includes(netCode)) {
        break;
      }
    }
  }

  return { success: false, skipped: false, reason: lastError };
}
