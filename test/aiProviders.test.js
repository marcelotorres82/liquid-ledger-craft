import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClaudeContent, buildGeminiContents, callClaudeJson, callOpenAIJson, generateStructured,
  getAiAvailability, getAiMode, getClaudeSettings, getGeminiModelCandidates, getProviderOrder, redactSecrets,
} from '../lib/ai/providers.js';

test('informa provedores configurados sem expor chaves', () => {
  assert.deepEqual(getAiAvailability({ AI_PROVIDER_MODE: 'auto', OPENAI_API_KEY: 'secret', GEMINI_API_KEY: '', PERPLEXITY_API_KEY: 'x' }), {
    claude: false, openai: true, gemini: false, perplexity: true,
  });
});

test('o padrão seguro não usa APIs cobradas', () => {
  assert.deepEqual(getAiAvailability({ OPENAI_API_KEY: 'secret', GEMINI_API_KEY: 'gemini', PERPLEXITY_API_KEY: 'x' }), {
    claude: false, openai: false, gemini: true, perplexity: false,
  });
});

test('modo gemini-only impede chamadas OpenAI e Perplexity', () => {
  assert.deepEqual(getAiAvailability({
    AI_PROVIDER_MODE: 'gemini-only', OPENAI_API_KEY: 'secret', GEMINI_API_KEY: 'gemini', PERPLEXITY_API_KEY: 'pplx',
  }), { claude: false, openai: false, gemini: true, perplexity: false });
});

test('prepara recibo multimodal para o Gemini sem alterar a imagem', () => {
  const contents = buildGeminiContents('Leia o recibo', 'Extraia o total', 'data:image/png;base64,YWJj');
  assert.equal(contents[0].parts[1].inlineData.mimeType, 'image/png');
  assert.equal(contents[0].parts[1].inlineData.data, 'YWJj');
});

test('tenta um modelo Gemini estável quando o modelo configurado falha', () => {
  assert.deepEqual(getGeminiModelCandidates({ GEMINI_MODEL: 'gemini-3.6-flash' }), [
    'gemini-3.6-flash',
    'gemini-2.5-flash',
  ]);
});

test('interpreta saída estruturada da Responses API', async () => {
  let requestBody;
  const result = await callOpenAIJson({
    instructions: 'teste', input: 'entrada', userId: 1,
    schemaName: 'test_schema',
    schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' } }, required: ['ok'] },
    env: { OPENAI_API_KEY: 'test-key', OPENAI_MODEL: 'test-model', AI_TIMEOUT_MS: '1000' },
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return { ok: true, json: async () => ({ model: 'test-model', output: [{ content: [{ type: 'output_text', text: '{"ok":true}' }] }], usage: { input_tokens: 5, output_tokens: 2 } }) };
    },
  });
  assert.equal(result.data.ok, true);
  assert.equal(requestBody.store, false);
  assert.equal(requestBody.text.format.strict, true);
  assert.equal(typeof requestBody.safety_identifier, 'string');
});

test('com ANTHROPIC_API_KEY o padrão é Claude com Gemini de reserva', () => {
  const env = { ANTHROPIC_API_KEY: 'k', GEMINI_API_KEY: 'g', OPENAI_API_KEY: 'o', PERPLEXITY_API_KEY: 'p' };
  assert.equal(getAiMode(env), 'claude-first');
  assert.deepEqual(getAiAvailability(env), { claude: true, openai: false, gemini: true, perplexity: false });
  assert.deepEqual(getProviderOrder('gemini', env), ['claude', 'gemini']);
});

test('modo claude-only não usa outros provedores', () => {
  const env = { AI_PROVIDER_MODE: 'claude-only', ANTHROPIC_API_KEY: 'k', GEMINI_API_KEY: 'g' };
  assert.deepEqual(getProviderOrder('claude', env), ['claude']);
  assert.equal(getAiAvailability(env).gemini, false);
});

test('gemini-only ignora a chave da Anthropic', () => {
  const env = { AI_PROVIDER_MODE: 'gemini-only', ANTHROPIC_API_KEY: 'k', GEMINI_API_KEY: 'g' };
  assert.equal(getAiAvailability(env).claude, false);
  assert.deepEqual(getProviderOrder('claude', env), ['gemini']);
});

test('configuração do Claude usa padrões seguros e rejeita esforço inválido', () => {
  assert.deepEqual(getClaudeSettings({}), { model: 'claude-opus-5-5', effort: 'low', maxTokens: 16000, timeoutMs: 25000 });
  assert.equal(getClaudeSettings({ ANTHROPIC_EFFORT: 'turbo' }).effort, 'low');
  assert.equal(getClaudeSettings({ ANTHROPIC_MODEL: 'claude-sonnet-5-5' }).model, 'claude-sonnet-5-5');
});

test('prepara recibo como bloco de imagem para o Claude', () => {
  const content = buildClaudeContent('Extraia o total', 'data:image/png;base64,YWJj');
  assert.deepEqual(content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YWJj' } });
  assert.equal(content[1].text, 'Extraia o total');
  assert.throws(() => buildClaudeContent('x', 'data:text/html;base64,YWJj'));
});

function fakeClaudeClient(response, capture = {}) {
  return { beta: { messages: { parse: async (params) => { capture.params = params; return response; } } } };
}

test('chama o Claude com saída estruturada, fallback e identificador opaco', async () => {
  const capture = {};
  const result = await callClaudeJson({
    instructions: 'teste', input: 'entrada', userId: 42,
    schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' } }, required: ['ok'] },
    env: { ANTHROPIC_EFFORT: 'medium' },
    client: fakeClaudeClient({
      stop_reason: 'end_turn', model: 'claude-opus-5-5', parsed_output: { ok: true },
      usage: { input_tokens: 10, output_tokens: 3 },
    }, capture),
  });
  assert.equal(result.provider, 'claude');
  assert.equal(result.data.ok, true);
  assert.deepEqual(result.usage, { inputTokens: 10, outputTokens: 3 });
  assert.equal(capture.params.fallbacks, 'default');
  assert.deepEqual(capture.params.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(capture.params.output_config.effort, 'medium');
  assert.equal(capture.params.output_config.format.type, 'json_schema');
  assert.equal(capture.params.system, 'teste');
  assert.match(capture.params.metadata.user_id, /^[a-f0-9]{64}$/);
  assert.equal(capture.params.thinking, undefined);
});

test('recusa do Claude vira erro para acionar a reserva', async () => {
  await assert.rejects(() => callClaudeJson({
    instructions: 'x', input: 'y', schema: { type: 'object', properties: {}, additionalProperties: false },
    env: {}, client: fakeClaudeClient({ stop_reason: 'refusal', stop_details: { category: 'cyber' }, parsed_output: null }),
  }), /recusou/);
});

test('sem chaves de API, generateStructured informa que não há provedor', async () => {
  await assert.rejects(
    () => generateStructured({
      preferred: 'claude', instructions: 'x', input: 'y', schema: { type: 'object', properties: {} },
      env: { AI_PROVIDER_MODE: 'claude-first' },
    }),
    /Nenhum provedor de IA configurado/,
  );
});

test('remove chaves de API das mensagens de erro', () => {
  const text = redactSecrets('falha AIzaSyABCDEF123 e sk-ant-api03-xyz_123 e sk-proj-abcdefghijklmnop1234');
  assert.equal(text.includes('AIza'), false);
  assert.equal(text.includes('sk-ant'), false);
  assert.equal(text.includes('sk-proj'), false);
});
