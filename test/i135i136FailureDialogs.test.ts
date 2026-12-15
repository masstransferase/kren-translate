import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  window: {
    showInformationMessage: vi.fn(async () => undefined),
    showWarningMessage: vi.fn(async () => undefined),
    showErrorMessage: vi.fn(async () => undefined)
  },
  commands: { executeCommand: vi.fn(async () => undefined) },
  Uri: { joinPath: (...parts: unknown[]) => ({ toString: () => parts.join('/') }) },
  workspace: {
    getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
    onDidChangeConfiguration: () => ({ dispose() {} })
  }
}));

import { ProviderError } from '../src/errors.js';
import type { UpdateFixTarget } from '../src/environmentCheck.js';
import { KREN_SECRET_KEYS, runKrenOperation, type KrenRuntime } from '../src/operations.js';
import { ProviderExhaustionState } from '../src/languageModelSwitching.js';
import { GeminiProvider } from '../src/providers/gemini.js';
import {
  centeredProviderError,
  missingCredentialsOf,
  presentRequestFailure,
  recordedRequestOutcome,
  showMissingCredentialNotice
} from '../src/requestCenter.js';
import { KrenResultsViewProvider } from '../src/resultsView.js';
import { PANEL_SETTINGS_FIXTURE } from './support/panelSettingsFixture.js';
import { mountedPanel } from './support/mountedPanel.js';

function extensionHost(names: string[], overrides: Record<string, unknown> = {}) {
  const source = ts.createSourceFile('extension.ts', readFileSync('src/extension.ts', 'utf8'), ts.ScriptTarget.Latest, true);
  const functions = names.map(name => {
    const node = source.statements.find(item => ts.isFunctionDeclaration(item) && item.name?.text === name);
    if (!node) throw new Error(`Missing host function ${name}`);
    return node.getText(source);
  }).join('\n');
  const values: Record<string, unknown> = {};
  const config = {
    get: (key: string, fallback: unknown) => values[key] ?? fallback,
    inspect: vi.fn(() => ({})),
    update: vi.fn(async (key: string, value: unknown) => { values[key] = value; })
  };
  const document = { uri: { toString: () => 'test-document' }, version: 1, getText: () => 'Original text.' };
  const selection = { isEmpty: false, start: 0, end: 14 };
  const resultsView = {
    showSettings: vi.fn(async (_target?: UpdateFixTarget) => undefined),
    showCredentials: vi.fn(async () => undefined),
    setResult: vi.fn(),
    showResult: vi.fn(async () => undefined),
    showUserDictionaryGenerationFailure: vi.fn(async () => undefined),
    showUserDictionaryDraft: vi.fn(async () => undefined),
    panelVisible: true
  };
  const scope = {
    console, setTimeout, clearTimeout, AbortController, Error, Promise,
    lastResult: undefined, resultRequestGeneration: 0, resultsView,
    vscode: {
      workspace: { getConfiguration: () => config },
      ProgressLocation: { Window: 1 },
      Range: class { constructor(..._args: unknown[]) {} },
      env: { clipboard: { readText: async () => 'Original text.' } },
      window: {
        activeTextEditor: { document, selections: [selection] },
        showQuickPick: vi.fn(async () => ({ operation: 'rewrite' })),
        withProgress: vi.fn(async (_options: unknown, run: (p: unknown, t: unknown) => unknown) =>
          run({}, { onCancellationRequested: () => ({ dispose() {} }) }))
      },
      commands: { executeCommand: vi.fn(async () => undefined) }
    },
    runOperationWithProgress: vi.fn(async () => { throw new Error('unused'); }),
    runKrenOperation: vi.fn(async () => { throw new Error('unused'); }),
    runGrammarOperation: vi.fn(async () => { throw new Error('unused'); }),
    generateUserDictionaryDraft: vi.fn(async () => { throw new Error('unused'); }),
    userDictionaryService: { list: vi.fn(async () => []) },
    normalizeUserDictionaryTerm: (text: string) => text.trim().toLowerCase(),
    smartWordCaptureSentence: () => undefined,
    extensionRuntime: () => ({}),
    explicitTextSubmission: (text: string) => ({ text }),
    notify: vi.fn(),
    reportAbort: () => false,
    stopSharedReadAloud: vi.fn(),
    shouldCopyRewriteToClipboard: () => false,
    describeClipboardDecision: () => 'decision',
    outputChannel: { appendLine: vi.fn() },
    progressTitle: () => 'KREN',
    clipboardPreview: (text: string) => text,
    ALL_REWRITE_VARIANTS_ID: 'all',
    REWRITE_VARIANT_LIST: [],
    GRAMMAR_SMART_DEFAULT: true,
    errorMessage: (error: unknown) => error instanceof Error ? error.message : String(error),
    ProviderError,
    missingCredentialsOf,
    showMissingCredentialNotice,
    recordedRequestOutcome,
    presentRequestFailure,
    ...overrides
  };
  const context = vm.createContext(scope);
  vm.runInContext(ts.transpile(functions, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }), context);
  return { scope: context as any, resultsView, values };
}

function panelHarness() {
  let html = '';
  const posted: unknown[] = [];
  const actions = {
    settings: () => PANEL_SETTINGS_FIXTURE,
    updateSetting: vi.fn(async () => undefined),
    refreshReadAloudVoices: vi.fn(async () => undefined),
    stopReadAloud: vi.fn(),
    invalidateResultRequests: vi.fn(),
    log: vi.fn(),
    notify: vi.fn()
  };
  const view = new KrenResultsViewProvider(actions as never, { toString: () => 'ext' } as never);
  const webview = {
    cspSource: 'test',
    options: {},
    asWebviewUri: (uri: unknown) => String(uri),
    postMessage: vi.fn(async (message: unknown) => { posted.push(message); return true; }),
    onDidReceiveMessage: () => ({ dispose() {} }),
    get html() { return html; },
    set html(value: string) { html = value; }
  };
  view.resolveWebviewView({
    visible: true,
    webview,
    onDidChangeVisibility: () => ({ dispose() {} }),
    onDidDispose: () => ({ dispose() {} })
  } as never);
  return { view, actions, posted, html: () => html };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('I135: Configure <provider> Model opens the failing feature LLM ROUTING fold', () => {
  const configureActions = [
    ['configureGeminiModel', 'Configure Gemini Model'],
    ['configureGeminiProModel', 'Configure Gemini Paid Model'],
    ['configureOpenAIModel', 'Configure OpenAI Model'],
    ['configureAnthropicModel', 'Configure Anthropic Model'],
    ['configureGroqModel', 'Configure Groq Model'],
    ['configureCloudflareModel', 'Configure Cloudflare Model']
  ] as const;

  it.each(configureActions)('passes the failing feature through %s to resultsView.showSettings', async (action, label) => {
    const popup = vi.fn(async () => label);
    const runtime = extensionHost(
      ['executeLookup', 'routingFeatureFor', 'showLookupError', 'handleLookupErrorSelection', 'isCredentialSetupAction', 'actionLabel', 'runProviderErrorAction'],
      {
        showKrenErrorMessage: popup,
        runOperationWithProgress: vi.fn(async () => {
          throw new ProviderError('Model request failed.', action, false, 410);
        })
      }
    );
    await runtime.scope.executeLookup({}, { set: vi.fn() }, 'rewrite');
    await vi.waitFor(() => expect(runtime.resultsView.showSettings).toHaveBeenCalledOnce());
    expect(runtime.resultsView.showSettings).toHaveBeenCalledWith('rewrite');
  });

  it.each([
    ['translate', 'translation'],
    ['explain', 'explanation'],
    ['rewrite', 'rewrite'],
    ['rewriteMinimal', 'rewrite'],
    ['rewriteFull', 'rewrite'],
    ['englishDictionary', undefined]
  ] as const)('executeLookup(%s) maps its failure action to feature %s', async (operation, expectedFeature) => {
    const popup = vi.fn(async () => 'Configure Cloudflare Model');
    const runtime = extensionHost(
      ['executeLookup', 'routingFeatureFor', 'showLookupError', 'handleLookupErrorSelection', 'isCredentialSetupAction', 'actionLabel', 'runProviderErrorAction'],
      {
        showKrenErrorMessage: popup,
        runOperationWithProgress: vi.fn(async () => {
          throw new ProviderError('Cloudflare request failed (410).', 'configureCloudflareModel', false, 410);
        })
      }
    );
    await runtime.scope.executeLookup({}, { set: vi.fn() }, operation);
    await vi.waitFor(() => expect(runtime.resultsView.showSettings).toHaveBeenCalledOnce());
    expect(runtime.resultsView.showSettings.mock.calls[0]?.[0]).toBe(expectedFeature);
  });

  it('passes feature targets from grammar, userDictionary, rerun, and clipboard failure paths', async () => {
    const popup = vi.fn(async () => 'Configure Gemini Model');
    const names = [
      'checkGrammarRange', 'executeAddToUserDictionary', 'rerunOperation', 'executeClipboardLookup', 'routingFeatureFor',
      'showLookupError', 'handleLookupErrorSelection', 'isCredentialSetupAction', 'actionLabel', 'runProviderErrorAction'
    ];
    const failure = () => new ProviderError('Model unavailable.', 'configureGeminiModel', false, 404);
    const runtime = extensionHost(names, {
      showKrenErrorMessage: popup,
      runGrammarOperation: vi.fn(async () => { throw failure(); }),
      generateUserDictionaryDraft: vi.fn(async () => { throw failure(); }),
      runOperationWithProgress: vi.fn(async () => { throw failure(); }),
      runKrenOperation: vi.fn(async () => { throw failure(); }),
      withKrenProgress: vi.fn(async (_opts: unknown, task: (t?: unknown) => Promise<unknown>) => task())
    });
    runtime.values['userDictionary.enabled'] = true;

    await runtime.scope.checkGrammarRange({}, runtime.scope.vscode.window.activeTextEditor, { start: 0, end: 5 }, true, true);
    await runtime.scope.executeAddToUserDictionary({});
    await runtime.scope.rerunOperation({}, { set: vi.fn() }, 'explain', 'Original text.');
    await runtime.scope.executeClipboardLookup({});

    await vi.waitFor(() => expect(runtime.resultsView.showSettings).toHaveBeenCalledTimes(4));
    expect(runtime.resultsView.showSettings.mock.calls.map(call => call[0])).toEqual([
      'grammar', 'userDictionary', 'explanation', 'rewrite'
    ]);
  });

  it('keeps Settings at the top when showLookupError has no known feature', async () => {
    const popup = vi.fn(async () => 'Configure Cloudflare Model');
    const runtime = extensionHost(
      ['showLookupError', 'handleLookupErrorSelection', 'isCredentialSetupAction', 'actionLabel', 'runProviderErrorAction'],
      { showKrenErrorMessage: popup }
    );
    await runtime.scope.showLookupError(new ProviderError('Cloudflare failed.', 'configureCloudflareModel', false, 410));
    await vi.waitFor(() => expect(runtime.resultsView.showSettings).toHaveBeenCalledOnce());
    expect(runtime.resultsView.showSettings.mock.calls[0]?.[0]).toBeUndefined();
  });

  it('KrenResultsViewProvider.showSettings() without a feature keeps Settings folded at the top', async () => {
    const h = panelHarness();
    try {
      await h.view.showSettings();
      expect(h.html()).not.toContain('data-focus-update-target=');
      const panel = mountedPanel(h.html(), () => {}, {
        state: { openSections: { 'settings-rewrite': false } },
        stateful: true
      });
      expect(panel.query('[data-llm-routing="rewrite"]')?.open).toBe(false);
    } finally {
      h.view.dispose();
    }
  });

  it.each([
    ['translation', '[data-llm-routing="translation"]', 'settings-translation'],
    ['grammar', '[data-llm-routing="grammar"]', 'settings-grammar'],
    ['explanation', '[data-llm-routing="explain"]', 'settings-explain'],
    ['rewrite', '[data-llm-routing="rewrite"]', 'settings-rewrite'],
    ['userDictionary', '[data-llm-routing="userDictionary"]', 'settings-userDictionary'],
    ['tutor', '[data-persist-id="tutor-routing"]', 'tutor-routing']
  ] as const)('KrenResultsViewProvider.showSettings(%s) opens folded ancestors, scrolls, and focuses summary', async (feature, selector, persistId) => {
    const h = panelHarness();
    try {
      await h.view.showSettings(feature);
      const panel = mountedPanel(h.html(), () => {}, {
        state: {
          openSections: {
            [persistId]: false,
            'settings-translation-routing': false,
            'settings-grammar-routing': false,
            'settings-explain-routing': false,
            'settings-userDictionary-routing': false
          }
        },
        stateful: true
      });
      const routing = panel.query(selector)!;
      expect(routing).not.toBeNull();
      expect(routing.open).toBe(true);
      for (let ancestor = routing.parentElement; ancestor; ancestor = ancestor.parentElement) {
        if (ancestor.tagName === 'DETAILS') expect(ancestor.open).toBe(true);
      }
      expect(panel.document.activeElement).toBe(routing.querySelector('summary'));

      // One-shot consumption: a later ordinary render must not carry the focus attribute again.
      h.view.render();
      expect(h.html()).not.toContain('data-focus-update-target=');
    } finally {
      h.view.dispose();
    }
  });
});

describe('I136: one failed Rewrite action shows at most one failure dialog on Cancel, X, or Esc', () => {
  const route = {
    provider: 'cloudflare' as const,
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    geminiProfile: 'standard' as const,
    thinkingOrEffort: 'auto' as const,
    fallbackEnabled: false,
    fallbackModel: '',
    fallbackThinkingOrEffort: 'auto' as const
  };

  it('pressing Cancel on a non-retryable Rewrite failure does not retry or show a second identical dialog', async () => {
    let dialogCalls = 0;
    const popup = vi.fn(async () => {
      dialogCalls += 1;
      return undefined; // Cancel, X, or Esc
    });
    let attempts = 0;
    const runOperationWithProgress = vi.fn(async () => {
      attempts += 1;
      if (attempts > 3) return { kind: 'rewrite', variants: [] };
      throw centeredProviderError(
        new ProviderError('Cloudflare request failed (410).', 'configureCloudflareModel', false, 410),
        route
      );
    });
    const runtime = extensionHost(
      ['executeLookup', 'routingFeatureFor', 'showLookupError', 'handleLookupErrorSelection', 'isCredentialSetupAction', 'actionLabel', 'runProviderErrorAction'],
      { showKrenErrorMessage: popup, runOperationWithProgress }
    );

    await runtime.scope.executeLookup({}, { set: vi.fn() }, 'rewrite');
    // Drain microtasks so the unawaited showKrenErrorMessage.then(...) handler completes.
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    expect(dialogCalls).toBe(1);
    expect(runOperationWithProgress).toHaveBeenCalledTimes(1);
    expect(runtime.resultsView.showSettings).not.toHaveBeenCalled();

    // A later, separate Rewrite action may show the failure dialog again.
    await runtime.scope.executeLookup({}, { set: vi.fn() }, 'rewrite');
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(dialogCalls).toBe(2);
    expect(runOperationWithProgress).toHaveBeenCalledTimes(2);
  });

  it('dismissing a non-retryable credential-setup failure modal with X or Esc does not retry', async () => {
    const popup = vi.fn(async () => undefined);
    const retry = vi.fn(async () => undefined);
    const runtime = extensionHost(
      ['showLookupError', 'handleLookupErrorSelection', 'isCredentialSetupAction', 'actionLabel', 'runProviderErrorAction'],
      { showKrenErrorMessage: popup }
    );
    const error = centeredProviderError(new ProviderError('Invalid key.', 'setGeminiKey', false, 401), {
      ...route,
      provider: 'gemini',
      model: 'gemini-4-neon'
    });
    await runtime.scope.showLookupError(error, retry, true, true, 'rewrite');
    expect(popup).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
  });

  it('Retry Now still invokes retry on a retryable failure, and provider action still opens Settings', async () => {
    const retry = vi.fn(async () => undefined);
    const popupRetry = vi.fn(async () => 'Retry Now');
    const retryHost = extensionHost(
      ['showLookupError', 'handleLookupErrorSelection', 'isCredentialSetupAction', 'actionLabel', 'runProviderErrorAction'],
      { showKrenErrorMessage: popupRetry }
    );
    await retryHost.scope.showLookupError(
      new ProviderError('Temporary overload.', 'configureCloudflareModel', true, 503),
      retry,
      true,
      true,
      'rewrite'
    );
    await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce());
    expect(retryHost.resultsView.showSettings).not.toHaveBeenCalled();

    const popupConfigure = vi.fn(async () => 'Configure Cloudflare Model');
    const configureHost = extensionHost(
      ['showLookupError', 'handleLookupErrorSelection', 'isCredentialSetupAction', 'actionLabel', 'runProviderErrorAction'],
      { showKrenErrorMessage: popupConfigure }
    );
    const configureRetry = vi.fn(async () => undefined);
    await configureHost.scope.showLookupError(
      new ProviderError('Cloudflare request failed (410).', 'configureCloudflareModel', false, 410),
      configureRetry,
      true,
      true,
      'rewrite'
    );
    await vi.waitFor(() => expect(configureHost.resultsView.showSettings).toHaveBeenCalledOnce());
    expect(configureHost.resultsView.showSettings).toHaveBeenCalledWith('rewrite');
    expect(configureRetry).not.toHaveBeenCalled();
  });
});

/*
 * Added 2026-12-15 (I135, owner check of 2.0.5): with Gemini 4 Neon on the Free Tier key,
 * Rewrite showed "gemini-4-neon is not available on the Free Tier key. ..." with only OK, so
 * the Configure Gemini Model button never appeared. GeminiProvider built its last failure
 * without an action; Google's tier refusal (HTTP 429, limit 0) reached that line.
 */
describe('I135: a Gemini model refusal keeps its Configure Gemini Model button', () => {
  const tierRefusal = () => new Response(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED',
    message: 'Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-neon',
    details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{
      quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
      quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } }), { status: 429 });
  const runtimeFor = (): KrenRuntime => ({
    getSetting: <T>(key: string, fallback: T) => ({ 'gemini.retry.maxAttempts': 3, 'languageModel.retry.maxAttempts': 3,
      'rewrite.model': 'gemini-4-neon' } as Record<string, unknown>)[key] as T ?? fallback,
    getSecret: async key => key === KREN_SECRET_KEYS.gemini ? 'configured' : undefined,
    beforeGeminiRequest: async () => {}, reserveCloudCharacters: async () => {},
    providerExhaustion: new ProviderExhaustionState(), log: vi.fn(), providerSwitchNotice: vi.fn()
  }) as KrenRuntime;
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each([
    ['configureGeminiModel', 'standard'],
    ['configureGeminiProModel', 'pro']
  ] as const)('GeminiProvider gives a non-retryable HTTP failure the %s action (%s profile)', async (action, _profile) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 400 })));
    const failure = await new GeminiProvider('fixture-key', 'gemini-4-neon', action, undefined, 1)
      .explain({ text: 'x', sourceLanguage: 'en', targetLanguage: 'ko', kind: 'translation', operation: 'explain' } as never,
        new AbortController().signal).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProviderError);
    expect(failure).toMatchObject({ action, retryable: false, status: 400 });
  });

  it('a real Rewrite refused for the Free Tier asks with Configure Gemini Model, which opens Rewrite LLM ROUTING', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => tierRefusal()));
    const rt = runtimeFor();
    const popup = vi.fn(async () => 'Configure Gemini Model'), note = vi.fn();
    const runtime = extensionHost(
      ['executeLookup', 'routingFeatureFor', 'showLookupError', 'handleLookupErrorSelection', 'isCredentialSetupAction', 'actionLabel', 'runProviderErrorAction'],
      { showKrenErrorMessage: popup, notify: note,
        runOperationWithProgress: (_context: unknown, operation: 'rewrite', text: string) =>
          runKrenOperation(rt, operation, { text }, new AbortController().signal) }
    );
    await runtime.scope.executeLookup({}, { set: vi.fn() }, 'rewrite');
    await vi.waitFor(() => expect(runtime.resultsView.showSettings).toHaveBeenCalledOnce());
    expect(note).not.toHaveBeenCalled();
    expect(popup).toHaveBeenCalledOnce();
    expect(popup.mock.calls[0]).toEqual([
      'KREN: gemini-4-neon is not available on the Free Tier key. Choose the Paid profile or another model.',
      'Configure Gemini Model'
    ]);
    expect(runtime.resultsView.showSettings).toHaveBeenCalledWith('rewrite');
  });
});
