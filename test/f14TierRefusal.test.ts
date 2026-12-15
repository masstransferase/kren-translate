import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => ({ workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) } }));
import { modelUnavailableMessage } from '@kren/core';
import { runKrenOperation, runTutorStructuredRequest, runUserDictionaryCapture, KREN_SECRET_KEYS,
  type KrenRuntime, type TutorLanguageModelRoute } from '../src/operations.js';
import { presentRequestFailure, recordedRequestOutcome } from '../src/requestCenter.js';
import { ProviderExhaustionState } from '../src/languageModelSwitching.js';
import { ProviderError } from '../src/errors.js';
import { GeminiProvider } from '../src/providers/gemini.js';
import { requestStructuredJson } from '../src/providers/structuredJsonTransport.js';
import { requestTutorStructuredJson } from '../src/tutor/generation.js';
import { HttpUserDictionaryProviderTransport } from '../src/userDictionary/capture.js';
import { smartGrammarFailureReason } from '../src/smartGrammar.js';
import { generateSituationPicture } from '../src/providers/situationPicture.js';
import { tutorConversationFailureMessage } from '../src/resultsViewConversation.js';
import { TUTOR_MODELS } from '../src/tutor/thinkingMode.js';
import { PANEL_SETTINGS_FIXTURE } from './support/panelSettingsFixture.js';

/**
 * F14 step 3, VS Code side (I129, owner decisions 1A and 2A, 2026-12-14), acceptance tests
 * written by the coordinator before the build.
 *
 * Google refuses a model the key's tier does not include with HTTP 429 RESOURCE_EXHAUSTED,
 * a free-tier per-day QuotaFailure and "limit: 0". Core 0.46.2 classifies that as
 * `modelUnavailable`. The extension read it as a used-up daily quota: it showed "reached a
 * daily or monthly free limit" and switched to Cloudflare until midnight. Owner decision 1A:
 * every feature, the AI tutor included, stops on that one request, shows core's
 * `modelUnavailableMessage` (an attribution prefix may stand in front of it), does not mark
 * the model as used up, does not switch provider and does not try the fallback model.
 * A positive daily limit is still a used-up quota.
 */

const refusalBody = { error: { code: 429, status: 'RESOURCE_EXHAUSTED',
  message: 'You exceeded your current quota, please check your plan and billing details. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-neon',
  details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{
    quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
    quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] },
  { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '17s' }] } };
const refusal = () => new Response(JSON.stringify(refusalBody), { status: 429 });
const daily = () => new Response(JSON.stringify({ error: { details: [{ '@type': 'google.rpc.QuotaFailure',
  violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaValue: '20' }] }] } }), { status: 429 });
const signal = () => new AbortController().signal;
async function caught(run: Promise<unknown>): Promise<unknown> {
  try { await run; throw new Error('Expected a request failure.'); } catch (error) { return error; }
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('F14 transports: the four request families', () => {
  const families = ['structured', 'tutor', 'dictionary', 'direct'] as const;
  function invoke(family: typeof families[number], geminiProfile: 'standard' | 'pro' = 'standard'): Promise<unknown> {
    const settings = { provider: 'gemini' as const, model: 'unit-model', apiKey: ['fixture', 'credential'].join('-'),
      accountId: 'unit-account', thinkingOrEffort: 'auto' as const, maxAttempts: 4, geminiProfile };
    const instruction = 'Return the requested object.', input = 'private-input-marker';
    if (family === 'structured') return requestStructuredJson({ ...settings, schema: {}, schemaName: 'kren_rewrite' },
      { instruction, input }, signal(), fetch, 4);
    if (family === 'tutor') return requestTutorStructuredJson(settings,
      { kind: 'lesson', instruction, input, schema: {}, schemaName: 'kren_lesson' }, signal(), fetch);
    if (family === 'dictionary') return new HttpUserDictionaryProviderTransport(settings).generate({ instruction, expression: input, schema: {} }, signal());
    return new GeminiProvider(settings.apiKey, settings.model, geminiProfile === 'pro' ? 'configureGeminiProModel' : 'configureGeminiModel', undefined, 4)
      .explain({ text: input, sourceLanguage: 'en', targetLanguage: 'ko', kind: 'translation', operation: 'explain' }, signal());
  }

  it.each(families)('%s stops after one request with reason modelUnavailable and the core sentence', async family => {
    const fetcher = vi.fn(async () => refusal()); vi.stubGlobal('fetch', fetcher);
    const failure = await caught(invoke(family));
    expect(failure).toBeInstanceOf(ProviderError);
    expect(failure).toMatchObject({ reason: 'modelUnavailable', retryable: false, status: 429 });
    expect((failure as Error).message).toContain(modelUnavailableMessage('unit-model', 'standard'));
    expect((failure as Error).message).not.toContain('private-input-marker');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each(families)('%s on the Paid profile names the Paid key', async family => {
    vi.stubGlobal('fetch', vi.fn(async () => refusal()));
    const failure = await caught(invoke(family, 'pro'));
    expect((failure as Error).message).toContain(modelUnavailableMessage('unit-model', 'pro'));
  });
});

const route: TutorLanguageModelRoute = { provider: 'gemini', model: TUTOR_MODELS.gemini.thorough,
  geminiProfile: 'standard', thinkingOrEffort: 'auto', fallbackEnabled: true,
  fastModel: 'gemini-reader-fast', fallbackModel: 'gemini-fallback', fallbackThinkingOrEffort: 'low' };
const request = { kind: 'lesson' as const, instruction: 'Return JSON.', input: '{}', schema: {}, schemaName: 'probe' };
function runtime(settings: Record<string, unknown> = {}): KrenRuntime {
  // Provider switching is left at its default (on), and Groq and both Gemini keys are set, so a switch would be possible.
  return { getSetting: <T>(key: string, fallback: T) => ({ 'gemini.retry.maxAttempts': 3,
    'languageModel.retry.maxAttempts': 3, ...settings }[key] ?? fallback) as T,
    getSecret: async key => key === KREN_SECRET_KEYS.gemini || key === KREN_SECRET_KEYS.geminiPro || key === KREN_SECRET_KEYS.groq ? 'configured' : undefined,
    beforeGeminiRequest: async () => {}, reserveCloudCharacters: async () => {},
    providerExhaustion: new ProviderExhaustionState(), log: vi.fn(), providerSwitchNotice: vi.fn() };
}
function view(geminiProfile: 'standard' | 'pro' = 'standard') {
  return { actions: { log: vi.fn(), settings: () => ({ ...PANEL_SETTINGS_FIXTURE, tutorProvider: 'gemini', tutorProfile: geminiProfile,
    tutorModel: route.model, tutorFallbackEnabled: true, tutorFallbackModel: route.fallbackModel }) },
    tutorState: { settings: { routing: { ...route, geminiProfile } } } } as unknown as Parameters<typeof tutorConversationFailureMessage>[0];
}

describe('F14 AI tutor', () => {
  it.each(['standard', 'pro'] as const)('%s profile: one request, the core sentence, no switch, no fallback, no exhaustion mark', async geminiProfile => {
    const fetcher = vi.fn(async () => refusal()); vi.stubGlobal('fetch', fetcher);
    const rt = runtime();
    const tutorRoute = { ...route, geminiProfile };
    const failure = await caught(runTutorStructuredRequest(rt, tutorRoute, request, signal()));
    expect(failure).toMatchObject({ reason: 'modelUnavailable', retryable: false });
    expect(fetcher).toHaveBeenCalledOnce();
    const outcome = recordedRequestOutcome(failure);
    expect(outcome?.type).toBe('failed');
    if (outcome?.type !== 'failed') throw new Error('Expected a typed failure.');
    expect(outcome.cause).toBe('modelUnavailable');
    expect(outcome.recovery).toEqual([]);
    expect(outcome.history.map(item => item.route.model)).toEqual([route.model]);
    expect(rt.providerSwitchNotice).not.toHaveBeenCalled();
    expect(rt.providerExhaustion!.isExhausted(tutorRoute)).toBe(false);
    expect(tutorConversationFailureMessage(view(geminiProfile), failure)).toContain(modelUnavailableMessage(route.model, geminiProfile));
    expect(presentRequestFailure(outcome).actions).toEqual(['configureProvider']);
    await caught(runTutorStructuredRequest(rt, tutorRoute, request, signal()));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('a positive daily limit is still a used-up quota (control)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => daily()));
    const failure = await caught(runTutorStructuredRequest(runtime({ 'llm.providerSwitch': false }), { ...route, fallbackEnabled: false }, request, signal()));
    expect(failure).toMatchObject({ reason: 'quotaExhausted' });
  });
});

describe('F14 panel features', () => {
  it.each(['translate', 'rewrite', 'explain', 'userDictionary'] as const)('%s: one request, the core sentence, no switch', async feature => {
    const fetcher = vi.fn(async () => refusal()); vi.stubGlobal('fetch', fetcher);
    const rt = runtime({ translationProvider: 'gemini', 'userDictionary.enabled': true });
    const failure = await caught(feature === 'userDictionary' ? runUserDictionaryCapture(rt, 'ledger', signal())
      : runKrenOperation(rt, feature, { text: 'Hello.' }, signal()));
    expect(failure).toMatchObject({ reason: 'modelUnavailable', retryable: false });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(rt.providerSwitchNotice).not.toHaveBeenCalled();
    const outcome = recordedRequestOutcome(failure);
    if (outcome?.type !== 'failed') throw new Error('Expected a typed failure.');
    expect(outcome.cause).toBe('modelUnavailable');
    expect(outcome.recovery).toEqual([]);
    const attempted = outcome.attemptedRoute;
    expect(attempted?.provider).toBe('gemini');
    expect(presentRequestFailure(outcome).message).toContain(modelUnavailableMessage(attempted!.model, attempted!.geminiProfile ?? 'standard'));
  });

  it('Smart Grammar Check names the unavailable model, not a quota', () => {
    const error = new ProviderError(modelUnavailableMessage('gemini-4-neon', 'standard'), undefined, false, 429,
      'modelUnavailable' as ProviderError['reason']);
    const reason = smartGrammarFailureReason('gemini', error);
    expect(reason).toMatch(/not available/iu);
    expect(reason).not.toMatch(/quota|usage limit/iu);
    expect(reason).toMatch(/so only local findings are shown\.$/u);
  });
});

describe('F14 situation picture', () => {
  // The conversation view pauses pictures with its Paid-key notice when the error detail says limit "0"
  // (resultsViewConversation.ts). Google's real refusal states the zero only in its message text.
  it('a refusal stated only in the message still reports limit 0 to the conversation view', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => refusal()));
    const error = await generateSituationPicture('a room', 'test-key', signal()).catch((value: Error) => value);
    expect((error as Error).message).toContain('"limit":"0"');
    expect((error as Error).message).not.toMatch(/Quota exceeded|generate_content_free_tier/u);
  });
});
