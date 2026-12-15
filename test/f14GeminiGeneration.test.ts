import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { geminiModelCatalog } from '../src/providers/geminiModels.js';

/**
 * F14 step 2 acceptance tests (I129, 2026-12-14), written by the coordinator before the build.
 *
 * Google names Gemini 4 models without a minor number (`gemini-4-neon`, `gemini-4-hydrogen`),
 * and the Model list read a generation only from dotted names (`gemini-3.8-flash`). An undotted
 * name therefore never raised the version floor, so once a newer generation appears the list
 * keeps series two generations old. Core 0.46.2 exports `geminiModelGeneration` as the one
 * rule for this; the panel's list must use it rather than keep its own pattern.
 */

const advertised = (id: string, methods: string[] = ['generateContent']) => ({
  name: `models/${id}`,
  displayName: id,
  supportedGenerationMethods: methods
});

describe('F14 the VS Code Gemini Model list reads generations through core', () => {
  it('keeps no copy of the dotted generation pattern and imports the core rule', () => {
    // Relative to apps/vscode, as the other tests here read files; this project compiles to CommonJS.
    const source = readFileSync('src/providers/geminiModels.ts', 'utf8');
    expect(source).not.toContain('gemini-(\\d+)\\.(\\d+)-');
    expect(source).toMatch(/import\s*\{[^}]*\bgeminiModelGeneration\b[^}]*\}\s*from\s*'@kren\/core'/u);
  });

  it('drops an unprotected series two generations behind an undotted newest one', () => {
    const catalog = geminiModelCatalog([
      advertised('gemini-5-future'),
      advertised('gemini-4-neon'),
      advertised('gemini-3.9-flash')
    ]);
    const ids = catalog.text.map((model) => model.id);
    expect(ids).toContain('gemini-5-future');
    expect(ids).toContain('gemini-4-neon');
    expect(ids).not.toContain('gemini-3.9-flash');
  });

  it('drops an undotted series two generations behind the newest', () => {
    // Added 2026-12-14 after probe V2 survived: the survivor check must read undotted names too.
    const ids = geminiModelCatalog([
      advertised('gemini-6-future'),
      advertised('gemini-5-future'),
      advertised('gemini-4-neon')
    ]).text.map((model) => model.id);
    expect(ids).toEqual(expect.arrayContaining(['gemini-6-future', 'gemini-5-future']));
    expect(ids).not.toContain('gemini-4-neon');
  });

  it('keeps the series one generation behind the newest', () => {
    const ids = geminiModelCatalog([
      advertised('gemini-4-neon'),
      advertised('gemini-4-hydrogen'),
      advertised('gemini-3.9-flash')
    ]).text.map((model) => model.id);
    expect(ids).toEqual(expect.arrayContaining(['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.9-flash']));
  });

  it('keeps a stored model of an old generation', () => {
    const ids = geminiModelCatalog(
      [advertised('gemini-5-future'), advertised('gemini-3.9-flash')],
      { textStoredIds: ['gemini-3.9-flash'] }
    ).text.map((model) => model.id);
    expect(ids).toContain('gemini-3.9-flash');
  });

  it('applies the same floor to the Live list', () => {
    const live = ['bidiGenerateContent'];
    const ids = geminiModelCatalog([
      advertised('gemini-5-live', live),
      advertised('gemini-4-live', live),
      advertised('gemini-3.9-live', live)
    ]).live.map((model) => model.id);
    expect(ids).toEqual(expect.arrayContaining(['gemini-5-live', 'gemini-4-live']));
    expect(ids).not.toContain('gemini-3.9-live');
  });
});
