import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * I130 (owner, 2026-12-14): "In the VS code upper center menu, I don't have 'read aloud'. Add and
 * enable it." The menu is the quick pick titled "KREN: clipboard: ..." that `kren.useClipboard`
 * opens (`executeClipboardLookup` in src/extension.ts). Read Aloud existed only for an editor
 * selection, so the clipboard menu, which acts on the clipboard, had no way to hear it.
 *
 * The quick pick is built from VS Code's API inside the extension, so these assertions read the
 * function's source: the item the reader sees, and the branch that runs when it is chosen.
 */

const source = readFileSync('src/extension.ts', 'utf8');
function functionBody(name: string): string {
  const start = Math.max(source.indexOf(`async function ${name}(`), source.indexOf(`\nfunction ${name}(`));
  expect(start, `${name} not found`).toBeGreaterThan(-1);
  const next = source.indexOf('\nasync function ', start + 1);
  const nextPlain = source.indexOf('\nfunction ', start + 1);
  const end = Math.min(...[next, nextPlain].filter(index => index > -1));
  return source.slice(start, end);
}

describe('I130 Read Aloud in the clipboard menu', () => {
  const menu = functionBody('executeClipboardLookup');

  it('lists a Read Aloud item among the clipboard actions, before the settings items', () => {
    const item = menu.indexOf("label: '$(unmute) Read Aloud'");
    expect(item).toBeGreaterThan(-1);
    expect(item).toBeLessThan(menu.indexOf("'$(settings-gear) Configure Languages'"));
    expect(item).toBeGreaterThan(menu.indexOf("'$(comment-discussion) Explain Meaning or Nuance'"));
    // Added 2026-12-14 (Gemini F14V): the item must reach the clipboard branch, not a command that reads the editor selection.
    expect(menu).toContain("{ label: '$(unmute) Read Aloud', clipboardReadAloud: true as const }");
  });

  it('reads the clipboard text through the same path as the selection command', () => {
    const branch = /if \('clipboardReadAloud' in selected\) \{([\s\S]*?)\n  \}/u.exec(menu)?.[1] ?? '';
    expect(branch).toMatch(/readPassageAloud\(context, rawText\)/u);
    expect(functionBody('executeReadAloudSelection')).toMatch(/readPassageAloud\(context, rawText\)/u);
    const shared = functionBody('readPassageAloud');
    expect(shared).toMatch(/prepareTextForSpeech\(rawText\)/u);
    expect(shared).toMatch(/readAloudText\(context, spokenText\)/u);
  });

  it('says what to do when the clipboard is empty, and keeps the local Windows requirement', () => {
    expect(functionBody('readPassageAloud')).toContain('if (!readAloudAvailable()) return;');
    expect(functionBody('readAloudAvailable')).toContain("process.platform !== 'win32' || vscode.env.remoteName");
    const branch = /if \('clipboardReadAloud' in selected\) \{([\s\S]*?)\n  \}/u.exec(menu)?.[1] ?? '';
    expect(branch).toMatch(/!rawText\.trim\(\)[\s\S]*Copy text first/u);
    // Added 2026-12-14 (Gemini F14V): off local Windows, the reader learns that first, even with an empty clipboard.
    expect(branch).toMatch(/^\s*if \(!readAloudAvailable\(\)\) return;[\s\S]*!rawText\.trim\(\)/u);
  });
});
