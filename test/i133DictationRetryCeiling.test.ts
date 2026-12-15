import { describe, expect, it, vi } from 'vitest';

// I133 (2026-12-14): Gemini dictation honors Google's RetryInfo delay up to 60 seconds, never longer.
const { waits } = vi.hoisted(() => ({ waits: [] as number[] }));
vi.mock('@kren/core/retry', async (original) => ({
  ...(await original<typeof import('@kren/core/retry')>()),
  waitForRetry: vi.fn(async (milliseconds: number) => { waits.push(milliseconds); })
}));
import { transcribeGeminiAudio } from '../src/providers/gemini.js';

const limited = (delay: string) => ({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [
  { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', quotaValue: '10' }] },
  { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: delay }] } });
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('I133 Gemini dictation retry ceiling', () => {
  it.each([['3600s', 60_000], ['47.125s', 47_125]])('waits at most 60 s when Google asks for %s', async (delay, expected) => {
    waits.length = 0;
    let count = 0;
    const fetcher = vi.fn(async () => (count += 1) < 2 ? reply(429, limited(delay))
      : reply(200, { candidates: [{ content: { parts: [{ text: 'After the wait.' }] } }] }));
    await expect(transcribeGeminiAudio('credential', Uint8Array.from([1, 2, 3, 4]), new AbortController().signal, 2, fetcher as typeof fetch))
      .resolves.toBe('After the wait.');
    expect(waits).toEqual([expected]);
  });
});
