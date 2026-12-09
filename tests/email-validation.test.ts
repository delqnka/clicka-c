import { describe, expect, it } from 'vitest';
import { inspectEmail, suggestEmailCorrection, normalizeEmail } from '@/lib/email-validation';

describe('inspectEmail', () => {
  it('accepts well-formed addresses on real domains', () => {
    expect(inspectEmail('dr.v.aleksandrova@gmail.com').status).toBe('ok');
    expect(inspectEmail('someone@googlemail.com').status).toBe('ok');
    expect(inspectEmail('client@abv.bg').status).toBe('ok');
    expect(inspectEmail('client@mail.bg').status).toBe('ok');
    expect(inspectEmail('user@yahoo.co.uk').status).toBe('ok');
  });

  it('flags the exact Vanya case: gmail.bg → gmail.com', () => {
    expect(inspectEmail('dr.v.aleksandrova@gmail.bg')).toEqual({
      status: 'likely_typo',
      suggestion: 'dr.v.aleksandrova@gmail.com',
      domain: 'gmail.bg',
    });
    expect(suggestEmailCorrection('dr.valeksandrova@gmail.bg')).toBe('dr.valeksandrova@gmail.com');
  });

  it('catches common gmail domain typos', () => {
    for (const bad of ['gmail.con', 'gmial.com', 'gmai.com', 'gmaill.com', 'gmail.co', 'gmail.cm']) {
      expect(suggestEmailCorrection(`x@${bad}`)).toBe('x@gmail.com');
    }
  });

  it('catches typos for other major providers', () => {
    expect(suggestEmailCorrection('x@hotmai.com')).toBe('x@hotmail.com');
    expect(suggestEmailCorrection('x@yahoo.con')).toBe('x@yahoo.com');
    expect(suggestEmailCorrection('x@outlok.com')).toBe('x@outlook.com');
    expect(suggestEmailCorrection('x@abv.com')).toBe('x@abv.bg');
  });

  it('does not flag legitimate provider country domains', () => {
    expect(inspectEmail('x@hotmail.co.uk').status).toBe('ok');
    expect(inspectEmail('x@hotmail.fr').status).toBe('ok');
    expect(inspectEmail('x@yahoo.co.uk').status).toBe('ok');
  });

  it('normalizes case and whitespace before inspecting', () => {
    expect(normalizeEmail('  Dr.V.Aleksandrova@GMAIL.BG ')).toBe('dr.v.aleksandrova@gmail.bg');
    expect(suggestEmailCorrection('  Dr.V.Aleksandrova@GMAIL.BG ')).toBe('dr.v.aleksandrova@gmail.com');
  });

  it('reports empty and malformed addresses distinctly', () => {
    expect(inspectEmail('').status).toBe('empty');
    expect(inspectEmail('   ').status).toBe('empty');
    expect(inspectEmail('not-an-email').status).toBe('invalid');
    expect(inspectEmail('foo@bar').status).toBe('invalid');
  });

  it('returns no suggestion for good addresses', () => {
    expect(suggestEmailCorrection('ok@gmail.com')).toBeNull();
    expect(suggestEmailCorrection('')).toBeNull();
  });
});
