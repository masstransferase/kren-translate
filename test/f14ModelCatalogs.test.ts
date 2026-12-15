import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  commands: { executeCommand: vi.fn() },
  env: { remoteName: undefined },
  workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) },
  Uri: { joinPath: (...parts: unknown[]) => parts },
  window: { showWarningMessage: vi.fn() }
}));

import { KrenResultsViewProvider } from '../src/resultsView.js';
import { geminiModelCatalog } from '../src/providers/geminiModels.js';
import { PANEL_SETTINGS_FIXTURE } from './support/panelSettingsFixture.js';

/**
 * F14 step 4, VS Code side (I129, owner report 2026-12-14), acceptance tests written by the
 * coordinator before the build.
 *
 * The owner pressed Refresh beside a Model field and every Model list in the panel showed the
 * new Gemini models; after Developer: Reload Window every list was back to the two built-in
 * models, because refreshed lists lived only in the panel's memory. A failed refresh also
 * replaced the list with the built-in models. The list also offered Gemini Robotics-ER 2
 * Preview and Nano Banana models, which are not chat models.
 *
 * Required: each refreshed list is stored through `writeModelCatalog(catalog, models)` and
 * restored at start through `readModelCatalogs()` (the extension backs both with
 * `context.globalState`); a refresh that fails resolves `undefined` and changes nothing; the
 * Gemini text list leaves out every model core's `isGeminiNonChatModel` names, by identifier
 * or by display name.
 */

type Option = { id: string; displayName: string };
type Catalogs = Partial<Record<'gemini' | 'geminiLive' | 'openai' | 'groq' | 'anthropic' | 'geminiImage', Option[]>>;

function panel(stored?: Catalogs) {
  const written: Array<[string, Option[]]> = [];
  const actions = {
    notify: vi.fn(), copy: vi.fn(), details: vi.fn(), replace: vi.fn(), copyText: vi.fn(),
    replaceText: vi.fn(), applyGrammarChoices: vi.fn(), manageGrammarIssue: vi.fn(),
    readAloudText: vi.fn(), stopReadAloud: vi.fn(), clear: vi.fn(),
    loadUserDictionary: vi.fn(), saveUserDictionaryEntry: vi.fn(),
    deleteUserDictionaryEntry: vi.fn(), deleteUserDictionaryEntries: vi.fn(),
    previewUserDictionaryPurge: vi.fn(), confirmUserDictionaryPurge: vi.fn(),
    previewUserDictionaryImport: vi.fn(), applyUserDictionaryImport: vi.fn(),
    exportUserDictionary: vi.fn(), regenerateUserDictionaryEntry: vi.fn(),
    readSelectedEditorPassage: vi.fn(), generateTutor: vi.fn(), transcribeTutorAudio: vi.fn(),
    runTutorTool: vi.fn(), updateSetting: vi.fn(), updateTutorVoiceSetting: vi.fn(),
    runCommand: vi.fn(), rerunOperation: vi.fn(), log: vi.fn(),
    settings: vi.fn(() => ({ ...PANEL_SETTINGS_FIXTURE, tutorProvider: 'gemini', tutorProfile: 'standard' })),
    refreshGeminiModels: vi.fn(), refreshGeminiLiveModels: vi.fn(), refreshProModels: vi.fn(),
    refreshOpenAIModels: vi.fn(), refreshGroqModels: vi.fn(), refreshAnthropicModels: vi.fn(),
    refreshGeminiImageModels: vi.fn(), refreshReadAloudVoices: vi.fn(),
    readTutorPreferences: vi.fn(() => undefined), writeTutorPreferences: vi.fn(),
    readModelCatalogs: vi.fn(() => stored),
    writeModelCatalog: vi.fn(async (catalog: string, models: Option[]) => { written.push([catalog, models]); })
  };
  const provider = new KrenResultsViewProvider(actions as never, {} as never);
  const webview = { cspSource: 'test', html: '', asWebviewUri: () => ({ toString: () => '' }), postMessage: vi.fn(async (_message: unknown) => true) };
  const internals = provider as unknown as { activeScreen: string; view: unknown; handleMessage(message: unknown): Promise<void> };
  internals.view = { webview };
  return { provider, internals, actions, webview, written };
}
const tutorModelOptions = (html: string) => load(html)('[data-model-preset="tutor.model"] option')
  .map((_index, element) => load(element)('option').attr('value')).get();

describe('F14 refreshed model lists survive a reload', () => {
  it('a stored Gemini list is what the Tutor Model list offers after a reload', () => {
    const { provider, internals, webview } = panel({ gemini: [{ id: 'gemini-4-neon', displayName: 'Gemini 4 Neon' }] });
    internals.activeScreen = 'tutor';
    provider.render();
    expect(tutorModelOptions(webview.html)).toContain('gemini-4-neon');
  });

  it.each([
    ['refreshGeminiModels', 'gemini'],
    ['refreshProModels', 'gemini'],
    ['refreshGeminiLiveModels', 'geminiLive'],
    ['refreshOpenAIModels', 'openai'],
    ['refreshGroqModels', 'groq'],
    ['refreshAnthropicModels', 'anthropic'],
    ['refreshGeminiImageModels', 'geminiImage']
  ] as const)('%s stores the refreshed list as %s', async (command, catalog) => {
    const { internals, actions, written } = panel();
    internals.activeScreen = 'settings';
    const models = [{ id: `${catalog}-refreshed`, displayName: 'Refreshed' }];
    actions[command].mockResolvedValue(models);
    await internals.handleMessage({ command });
    await vi.waitFor(() => expect(written).toContainEqual([catalog, models]));
  });

  it.each(['gemini', 'geminiLive', 'openai', 'groq', 'anthropic', 'geminiImage'] as const)(
    'a stored %s list is restored at start', (catalog) => {
      const { actions, provider } = panel({ [catalog]: [{ id: `${catalog}-stored`, displayName: 'Stored' }] });
      expect(actions.readModelCatalogs).toHaveBeenCalled();
      const fields: Record<string, string> = { gemini: 'proModels', geminiLive: 'liveModels', openai: 'openAIModels',
        groq: 'groqModels', anthropic: 'anthropicModels', geminiImage: 'imageModels' };
      const restored = (provider as unknown as Record<string, Option[]>)[fields[catalog]!];
      expect((restored ?? []).map(model => model.id)).toContain(`${catalog}-stored`);
    });

  it('a refresh that fails keeps the list and stores nothing', async () => {
    const stored = [{ id: 'gemini-4-neon', displayName: 'Gemini 4 Neon' }];
    const { provider, internals, actions, webview, written } = panel({ gemini: stored });
    internals.activeScreen = 'tutor';
    actions.refreshGeminiModels.mockResolvedValue(undefined);
    await internals.handleMessage({ command: 'refreshGeminiModels' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(written).toEqual([]);
    provider.render();
    expect(tutorModelOptions(webview.html)).toContain('gemini-4-neon');
  });

  it('the extension backs both actions with globalState and a failed Gemini refresh returns undefined', () => {
    const source = readFileSync('src/extension.ts', 'utf8');
    expect(source).toMatch(/readModelCatalogs: \(\) => context\.globalState\.get/u);
    expect(source).toMatch(/writeModelCatalog: [^\n]*context\.globalState\.update/u);
    const refresh = source.slice(source.indexOf('async function refreshGeminiProfileModels('),
      source.indexOf('\nasync function ', source.indexOf('async function refreshGeminiProfileModels(') + 1));
    expect(refresh).not.toContain('return DEFAULT_PRO_MODELS');
  });

  // Added 2026-12-14 after mutation probes S5 and S8 survived the first version of these tests.
  it.each(['refreshGeminiImageModels', 'refreshGeminiProfileModels', 'refreshLanguageModels', 'refreshGeminiLiveProfileModels'])(
    '%s resolves undefined on failure, never an empty or built-in list', (name) => {
      const source = readFileSync('src/extension.ts', 'utf8');
      const start = source.indexOf(`async function ${name}(`);
      expect(start).toBeGreaterThan(-1);
      const body = source.slice(start, source.indexOf('\nasync function ', start + 1));
      expect(body).not.toMatch(/return \[\];/u);
      expect(body).not.toMatch(/return DEFAULT_/u);
      expect(body).toMatch(/return undefined;/u);
    });

  it('a stored entry without a usable identifier or name is dropped at start', () => {
    const { provider, internals, webview } = panel({ gemini: [
      { id: 'gemini-4-neon', displayName: 'Gemini 4 Neon' },
      { id: '   ', displayName: 'Blank Identifier' },
      { id: 'gemini-4-nameless', displayName: '' },
      { id: 7, displayName: 'Number Identifier' } as unknown as Option
    ] });
    internals.activeScreen = 'tutor';
    provider.render();
    const options = tutorModelOptions(webview.html);
    expect(options).toContain('gemini-4-neon');
    expect(options).not.toContain('');
    expect(options).not.toContain('gemini-4-nameless');
    expect(webview.html).not.toContain('Blank Identifier');
  });
});

describe('F14 the Gemini text list offers chat models only', () => {
  const advertised = (id: string, displayName = id) => ({ name: `models/${id}`, displayName, supportedGenerationMethods: ['generateContent'] });

  it('leaves out robotics, Nano Banana and image models, by identifier or display name', () => {
    const ids = geminiModelCatalog([
      advertised('gemini-4-neon', 'Gemini 4 Neon'),
      advertised('gemini-robotics-er-2-preview', 'Gemini Robotics-ER 2 Preview'),
      advertised('gemini-nano-banana-3', 'Nano Banana 3'),
      advertised('gemini-3.9-flash-preview-0901', 'Nano Banana 2.1'),
      advertised('gemini-4-flash-image', 'Gemini 4 Flash Image')
    ]).text.map(model => model.id);
    expect(ids).toContain('gemini-4-neon');
    for (const id of ['gemini-robotics-er-2-preview', 'gemini-nano-banana-3', 'gemini-3.9-flash-preview-0901', 'gemini-4-flash-image']) {
      expect(ids).not.toContain(id);
    }
  });

  // Added 2026-12-14 after mutation probe S7 survived: each filter must work on its own.
  it('leaves out a non-chat model named only by its identifier', () => {
    const ids = geminiModelCatalog([
      advertised('gemini-4-neon', 'Gemini 4 Neon'),
      advertised('gemini-robotics-er-2-preview', 'Gemini ER 2 Preview')
    ]).text.map(model => model.id);
    expect(ids).toContain('gemini-4-neon');
    expect(ids).not.toContain('gemini-robotics-er-2-preview');
  });

  it('uses the core rule rather than its own list', () => {
    const source = readFileSync('src/providers/geminiModels.ts', 'utf8');
    expect(source).toMatch(/import\s*\{[^}]*\bisGeminiNonChatModel\b[^}]*\}\s*from\s*'@kren\/core'/u);
  });
});
