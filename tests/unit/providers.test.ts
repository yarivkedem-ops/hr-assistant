import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createAIProvider,
  redactForAI,
  supportedIntents,
  type AIRequestContext,
} from '@hr/ai-providers';
import { hrisCapabilities, notSupported } from '@hr/hris';

const ctx: AIRequestContext = { correlationId: 'corr-test-0001', locale: 'en' };

describe('redactForAI', () => {
  it.each([
    ['mail me at dana.synthetic@example.test', 'dana.synthetic@', '[EMAIL]'],
    ['call 050-123-4567', '050-123-4567', '[PHONE]'],
    ['call +972 52 123 4567', '52 123 4567', '[PHONE]'],
    ['my id is 123456782', '123456782', '[ID_NUMBER]'],
    ['card 4111 1111 1111 1111', '4111', '[CARD_OR_ACCOUNT]'],
    ['iban IL62 0108 0000 0009 9999 999', '0108', '[IBAN]'],
    ['token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_part-1', 'eyJhbGci', '[TOKEN]'],
  ])('masks %j', (input, leaked, marker) => {
    const out = redactForAI(input);
    expect(out).not.toContain(leaked);
    expect(out).toContain(marker);
  });

  it('keeps ordinary text and dates intact', () => {
    expect(redactForAI('I want leave from 2027-01-12 to 2027-01-16')).toBe(
      'I want leave from 2027-01-12 to 2027-01-16',
    );
  });
});

describe('MockAIProvider (via factory)', () => {
  const ai = createAIProvider('mock');

  it('is the mock provider', () => {
    expect(ai.name).toBe('mock');
  });

  it.each([
    ['I want vacation between 12 and 16 January', 'leave.request'],
    ['אני רוצה חופשה בין 12 ל-16 בינואר', 'leave.request'],
    ['what is my leave balance?', 'leave.balance'],
    ['מה היתרה שלי', 'leave.balance'],
    ['can I get a salary raise?', 'out_of_scope'],
    ['אני רוצה קידום', 'out_of_scope'],
    ['what is the remote work policy', 'knowledge.question'],
    ['hello there', 'unknown'],
  ])('classifies %j as %s deterministically', async (text, intent) => {
    const a = await ai.classifyIntent(redactForAI(text), ctx);
    const b = await ai.classifyIntent(redactForAI(text), ctx);
    expect(a.intent).toBe(intent);
    expect(b).toEqual(a);
    expect(supportedIntents).toContain(a.intent);
  });

  it('returns no extraction unless a fixture matches the schema', async () => {
    const schema = z.object({ startDate: z.string() });
    expect(await ai.extractStructuredFields(redactForAI('anything'), schema, ctx)).toEqual({
      status: 'no_extraction',
    });
  });

  it('refuses to answer without an approved source', async () => {
    expect(await ai.generateGroundedAnswer(redactForAI('q'), [], ctx)).toEqual({
      status: 'refused',
      reason: 'no_approved_source',
    });
  });

  it('answers extractively with a citation when a source is provided', async () => {
    const res = await ai.generateGroundedAnswer(
      redactForAI('q'),
      [{ sourceId: 'kb-sample-1', title: 'Sample', text: redactForAI('SAMPLE policy text') }],
      ctx,
    );
    expect(res).toMatchObject({ status: 'answered', citations: ['kb-sample-1'] });
  });
});

describe('MockAIProvider fixtures', () => {
  it('returns fixtures validated by the caller schema', async () => {
    const { MockAIProvider } = await import('../../src/ai-providers/mock/mock-ai-provider');
    const input = redactForAI('leave 2027-01-12 to 2027-01-16');
    const ai = new MockAIProvider(
      new Map([[input, { startDate: '2027-01-12', endDate: '2027-01-16' }]]),
    );
    const schema = z.object({ startDate: z.string(), endDate: z.string() });
    expect(await ai.extractStructuredFields(input, schema, ctx)).toEqual({
      status: 'extracted',
      fields: { startDate: '2027-01-12', endDate: '2027-01-16' },
    });
    expect(await ai.extractStructuredFields(input, z.object({ other: z.number() }), ctx)).toEqual({
      status: 'no_extraction',
    });
  });
});

describe('HRIS contract skeleton', () => {
  it('reports unsupported operations explicitly', () => {
    expect(notSupported()).toEqual({ ok: false, error: 'not_supported', retryable: false });
  });

  it('declares the Guide §5 capability set', () => {
    expect(hrisCapabilities).toEqual(
      expect.arrayContaining([
        'identity.resolve',
        'leave.balances.read',
        'leave.request.create',
        'onboarding.read',
      ]),
    );
  });
});
