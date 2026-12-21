import { createHash } from 'node:crypto';

const OPENAI_ENDPOINT = 'https://api.openai.com/v1/responses';
const DEFAULT_OPENAI_MODEL = 'gpt-5.6-luna';
const DEFAULT_GEMINI_MODEL = 'gemini-3.6-flash';
const DEFAULT_GEMINI_FALLBACK_MODEL = 'gemini-2.5-flash';
const DEFAULT_TIMEOUT_MS = 25_000;
const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5';
const DEFAULT_CLAUDE_EFFORT = 'low';
const CLAUDE_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const CLAUDE_FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const PROVIDERS = ['claude', 'gemini', 'openai'];

function safeJsonParse(value) {
  if (typeof value !== 'string') return value;
  const clean = value.trim().replace(/^```json\s*/i, '').replace(/\s*```$/, '');
  return JSON.parse(clean);
}

function extractOpenAIText(payload) {
  if (typeof payload?.output_text === 'string') return payload.output_text;
  for (const item of payload?.output || []) {
    for (const content of item?.content || []) {
      if (content?.type === 'output_text' && typeof content.text === 'string') return content.text;
    }
  }
  return '';
}

function safetyIdentifier(userId) {
  return createHash('sha256').update(`liquid-ledger:${userId || 'anonymous'}`).digest('hex');
}

/**
 * Modos suportados em AI_PROVIDER_MODE:
 * - claude-first: Claude, com Gemini como reserva (padrão quando ANTHROPIC_API_KEY existe)
 * - claude-only:  somente Claude
 * - gemini-only:  somente Gemini (padrão sem ANTHROPIC_API_KEY)
 * - auto:         todos os provedores configurados, na ordem pedida pela rota
 * - local-only:   nenhuma API externa
 */
export function getAiMode(env = process.env) {
  const configured = String(env.AI_PROVIDER_MODE || '').trim().toLowerCase();
  if (configured) return configured;
  return env.ANTHROPIC_API_KEY ? 'claude-first' : 'gemini-only';
}

export function getAiAvailability(env = process.env) {
  const mode = getAiMode(env);
  const restricted = ['gemini-only', 'claude-only', 'claude-first', 'local-only'].includes(mode);
  return {
    claude: Boolean(env.ANTHROPIC_API_KEY) && ['claude-first', 'claude-only', 'auto'].includes(mode),
    openai: Boolean(env.OPENAI_API_KEY) && !restricted,
    gemini: Boolean(env.GEMINI_API_KEY) && ['gemini-only', 'claude-first', 'auto'].includes(mode),
    perplexity: Boolean(env.PERPLEXITY_API_KEY) && !restricted,
  };
}

export function getProviderOrder(preferred, env = process.env) {
  const mode = getAiMode(env);
  if (mode === 'local-only') return [];
  if (mode === 'gemini-only') return ['gemini'];
  if (mode === 'claude-only') return ['claude'];
  if (mode === 'claude-first') return ['claude', 'gemini'];
  const first = PROVIDERS.includes(preferred) ? preferred : 'claude';
  return [first, ...PROVIDERS.filter((provider) => provider !== first)];
}

export function getClaudeSettings(env = process.env) {
  const effort = String(env.ANTHROPIC_EFFORT || DEFAULT_CLAUDE_EFFORT).toLowerCase();
  return {
    model: env.ANTHROPIC_MODEL || DEFAULT_CLAUDE_MODEL,
    effort: CLAUDE_EFFORTS.has(effort) ? effort : DEFAULT_CLAUDE_EFFORT,
    maxTokens: Number(env.ANTHROPIC_MAX_TOKENS) || 16000,
    timeoutMs: Number(env.AI_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS,
  };
}

export function buildClaudeContent(input, imageDataUrl) {
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  if (!imageDataUrl) return text;
  const match = String(imageDataUrl).match(/^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/s);
  if (!match) throw new Error('Imagem inválida para o Claude');
  return [
    { type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } },
    { type: 'text', text },
  ];
}

let anthropicClientPromise;
async function getAnthropicClient(env, timeoutMs) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  if (env !== process.env) return new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: timeoutMs, maxRetries: 1 });
  anthropicClientPromise ??= Promise.resolve(
    new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: timeoutMs, maxRetries: 1 })
  );
  return anthropicClientPromise;
}

export async function callClaudeJson({
  instructions,
  input,
  imageDataUrl,
  schema,
  userId,
  env = process.env,
  client: injectedClient,
}) {
  if (!env.ANTHROPIC_API_KEY && !injectedClient) throw new Error('ANTHROPIC_API_KEY não configurada');
  const settings = getClaudeSettings(env);
  const { betaJSONSchemaOutputFormat } = await import('@anthropic-ai/sdk/helpers/beta/json-schema');
  const client = injectedClient || await getAnthropicClient(env, settings.timeoutMs);
  const startedAt = Date.now();

  const response = await client.beta.messages.parse({
    model: settings.model,
    max_tokens: settings.maxTokens,
    betas: [CLAUDE_FALLBACK_BETA],
    // Se o modelo recusar por política, o servidor tenta o modelo reserva padrão.
    fallbacks: 'default',
    system: instructions,
    messages: [{ role: 'user', content: buildClaudeContent(input, imageDataUrl) }],
    output_config: {
      effort: settings.effort,
      format: betaJSONSchemaOutputFormat(schema),
    },
    // Identificador opaco (hash), sem dados pessoais.
    metadata: { user_id: safetyIdentifier(userId) },
  });

  if (response.stop_reason === 'refusal') {
    throw new Error(`Claude recusou a solicitação (${response.stop_details?.category || 'sem categoria'})`);
  }
  if (response.stop_reason === 'max_tokens') {
    throw new Error('Claude atingiu o limite de tokens antes de concluir a resposta');
  }
  if (!response.parsed_output) throw new Error('Claude retornou uma resposta sem JSON válido');

  return {
    data: response.parsed_output,
    provider: 'claude',
    model: response.model || settings.model,
    latencyMs: Date.now() - startedAt,
    usage: {
      inputTokens: response.usage?.input_tokens ?? null,
      outputTokens: response.usage?.output_tokens ?? null,
    },
  };
}

export function getGeminiModelCandidates(env = process.env) {
  const configuredFallbacks = String(env.GEMINI_FALLBACK_MODELS || '')
    .split(',')
    .map((model) => model.trim())
    .filter(Boolean);
  return [...new Set([
    env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
    ...configuredFallbacks,
    DEFAULT_GEMINI_FALLBACK_MODEL,
  ])].slice(0, 3);
}

export function buildGeminiContents(instructions, input, imageDataUrl) {
  const prompt = `${instructions}\n\nEntrada:\n${typeof input === 'string' ? input : JSON.stringify(input)}`;
  if (!imageDataUrl) return prompt;
  const match = String(imageDataUrl).match(/^data:([^;]+);base64,(.+)$/s);
  if (!match) throw new Error('Imagem inválida para o Gemini');
  return [{
    role: 'user',
    parts: [
      { text: prompt },
      { inlineData: { mimeType: match[1], data: match[2] } },
    ],
  }];
}

export async function callOpenAIJson({
  instructions,
  input,
  schema,
  schemaName,
  userId,
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY não configurada');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(env.AI_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS);
  const startedAt = Date.now();
  try {
    const response = await fetchImpl(OPENAI_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.OPENAI_API_KEY}`,
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
        instructions,
        input,
        store: false,
        safety_identifier: safetyIdentifier(userId),
        reasoning: { effort: env.OPENAI_REASONING_EFFORT || 'low' },
        max_output_tokens: Number(env.AI_MAX_OUTPUT_TOKENS) || 1400,
        text: {
          verbosity: 'low',
          format: {
            type: 'json_schema',
            name: schemaName,
            strict: true,
            schema,
          },
        },
      }),
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload?.error?.message || `OpenAI HTTP ${response.status}`);
    }

    const text = extractOpenAIText(payload);
    if (!text) throw new Error('OpenAI retornou uma resposta vazia');

    return {
      data: safeJsonParse(text),
      provider: 'openai',
      model: payload.model || env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
      latencyMs: Date.now() - startedAt,
      usage: {
        inputTokens: payload?.usage?.input_tokens || null,
        outputTokens: payload?.usage?.output_tokens || null,
      },
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function callGeminiJson({ instructions, input, imageDataUrl, schema, userId, env = process.env }) {
  if (!env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY não configurada');
  const { GoogleGenAI } = await import('@google/genai');
  const client = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  const startedAt = Date.now();
  const errors = [];

  for (const model of getGeminiModelCandidates(env)) {
    try {
      const response = await client.models.generateContent({
        model,
        contents: buildGeminiContents(instructions, input, imageDataUrl),
        config: {
          responseMimeType: 'application/json',
          responseJsonSchema: schema,
          maxOutputTokens: Number(env.AI_MAX_OUTPUT_TOKENS) || 3000,
        },
      });

      if (!response.text) throw new Error('resposta vazia');
      return {
        data: safeJsonParse(response.text),
        provider: 'gemini',
        model,
        latencyMs: Date.now() - startedAt,
        usage: {
          inputTokens: response.usageMetadata?.promptTokenCount || null,
          outputTokens: response.usageMetadata?.candidatesTokenCount || null,
        },
        userId,
      };
    } catch (error) {
      errors.push(`${model}: ${error instanceof Error ? error.message : 'falha desconhecida'}`);
    }
  }

  throw new Error(errors.join(' | ') || 'Gemini não respondeu');
}

const PROVIDER_CALLS = {
  claude: callClaudeJson,
  gemini: callGeminiJson,
  openai: callOpenAIJson,
};

export async function generateStructured({ preferred = 'claude', fallback = true, ...options }) {
  const env = options.env || process.env;
  const availability = getAiAvailability(env);
  const order = getProviderOrder(preferred, env);
  const errors = [];

  for (const provider of order) {
    if (!availability[provider]) continue;
    // A OpenAI não recebe imagens por este caminho.
    if (provider === 'openai' && options.imageDataUrl) continue;
    try {
      return await PROVIDER_CALLS[provider]({ ...options, env });
    } catch (error) {
      errors.push(`${provider}: ${error instanceof Error ? error.message : 'falha desconhecida'}`);
      if (!fallback) break;
    }
  }

  throw new Error(errors.join(' | ') || 'Nenhum provedor de IA configurado');
}

/** Remove chaves de API de mensagens de erro antes de registrá-las. */
export function redactSecrets(message) {
  return String(message ?? '')
    .replace(/AIza[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/sk-[A-Za-z0-9_-]{16,}/g, '[REDACTED]');
}

export async function recordAiRun(prisma, userId, feature, result, status = 'success', metadata = {}) {
  if (!prisma?.execucaoIA || !userId) return;
  try {
    await prisma.execucaoIA.create({
      data: {
        usuarioId: userId,
        recurso: feature,
        provedor: result?.provider || 'local',
        modelo: result?.model || 'local-rules-v2',
        status,
        tokensEntrada: result?.usage?.inputTokens || null,
        tokensSaida: result?.usage?.outputTokens || null,
        latenciaMs: result?.latencyMs || null,
        metadata: JSON.stringify(metadata).slice(0, 4000),
      },
    });
  } catch (error) {
    console.warn('Não foi possível registrar a execução de IA:', error instanceof Error ? error.message : error);
  }
}
