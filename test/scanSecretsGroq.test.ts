import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// 2026-12-15 (owner decision A): the scanner knew Google, Anthropic, OpenAI, AWS and GitHub key
// formats but not Groq's, so a Groq key standing alone in a file passed. Groq keys start with
// "gsk_"; third-party scanners give 48 or 52 characters after it, so 40 or more are matched.
// The key is assembled here, so this file never holds a key-shaped string itself.
const scan = (root: string): { failed: boolean; output: string } => {
  try {
    execFileSync(process.execPath, ['tools/scan-secrets.mjs', '--root', root], { encoding: 'utf8', stdio: 'pipe' });
    return { failed: false, output: '' };
  } catch (error) {
    return { failed: true, output: String((error as { stderr: unknown }).stderr) + String((error as { stdout: unknown }).stdout) };
  }
};

describe.skipIf(!existsSync('tools/scan-secrets.mjs'))('secret scan: Groq API keys', () => {
  it.each([48, 52])('catches a bare Groq key of %i characters in a document, without echoing it', length => {
    const root = mkdtempSync(path.join(tmpdir(), 'kren-groq-scan-'));
    const fake = ['gsk', '_', 'Ab1'.repeat(Math.ceil(length / 3)).slice(0, length)].join('');
    try {
      writeFileSync(path.join(root, 'notes.md'), `Pasted by mistake: ${fake}\n`);
      const { failed, output } = scan(root);
      expect(failed).toBe(true);
      expect(output).toContain('Groq API key');
      expect(output).not.toContain(fake);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  // SG1 (Gemini, 2026-12-15): a key glued to an underscore, or holding - or _, was missed.
  const body = (length: number) => 'Ab1'.repeat(Math.ceil(length / 3)).slice(0, length);
  const key = (rest: string) => ['gsk', '_', rest].join('');
  it.each([
    ['after an underscore is blocked', `GROQ_${key(body(52))}`, true],
    ['before an underscore suffix is blocked', `${key(body(52))}_bak`, true],
    ['with - and _ inside is blocked', key(`${body(20)}-${body(10)}_${body(20)}`), true],
    ['with 40 characters is blocked', key(body(40)), true],
    ['with 39 characters passes', key(body(39)), false],
    ['inside a longer word passes', `x${key(body(52))}`, false]
  ])('a Groq key %s', (_name, text, blocked) => {
    const root = mkdtempSync(path.join(tmpdir(), 'kren-groq-scan-'));
    try {
      writeFileSync(path.join(root, 'notes.md'), `${text}\n`);
      expect(scan(root).failed).toBe(blocked);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it('passes text that only names the prefix', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'kren-groq-scan-'));
    try {
      writeFileSync(path.join(root, 'notes.md'), 'Groq keys start with gsk_ and are stored in SecretStorage.\n');
      expect(scan(root).failed).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
