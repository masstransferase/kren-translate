import { describe, expect, it, vi } from 'vitest';
import { load } from 'cheerio';
vi.mock('vscode', () => ({ workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) }, env: {}, commands: {} }));
import { renderKrenResultViewHtml } from '../src/resultViewHtml.js';
import { CLOUDFLARE_TEXT_MODELS, routedModel } from '../src/providers/openAICompatible.js';
import { PANEL_SETTINGS_FIXTURE } from './support/panelSettingsFixture.js';

// I134 (2026-12-14): Cloudflare answers HTTP 410 for the retired models, so neither a saved choice
// nor a saved custom entry may bring one back into the panel or into a request.
const CURRENT = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const RETIRED = ['@cf/meta/llama-3.1-8b-instruct', '@cf/meta/llama-3-8b-instruct', '@hf/nousresearch/hermes-2-pro-mistral-7b',
  '@hf/thebloke/deepseek-coder-6.7b-instruct-awq', '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b'];

describe('I134 retired Cloudflare models in VS Code', () => {
  it('lists only the current Cloudflare text model', () => {
    expect(CLOUDFLARE_TEXT_MODELS).toEqual([CURRENT]);
  });
  it.each(RETIRED)('sends a saved %s as the current model', model => {
    expect(routedModel('cloudflare', model)).toBe(CURRENT);
  });
  it('shows the current model selected and no retired option for a saved retired choice', () => {
    const $ = load(renderKrenResultViewHtml({ cspSource: 'test', nonce: 'test', proModels: [], activeScreen: 'tutor', settings: {
      ...PANEL_SETTINGS_FIXTURE, tutorProvider: 'cloudflare', tutorModel: RETIRED[0]!, customCloudflareModels: [RETIRED[2]!, '@cf/openai/gpt-oss-120b'] } }));
    const select = $('[data-model-preset="tutor.model"]');
    const values = select.find('option').map((_i, el) => $(el).attr('value')).get();
    expect(select.find('option[selected]').attr('value')).toBe(CURRENT);
    for (const model of RETIRED) expect(values).not.toContain(model);
    expect(values).toContain('@cf/openai/gpt-oss-120b');
  });
});
