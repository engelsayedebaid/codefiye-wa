import { describe, expect, it } from 'vitest';
import {
  extractVerificationToken,
  formatVerificationToken,
  isValidVerificationWebhookUrl,
  maskVerifiedPhone,
  normalizeVerificationToken,
  verificationMessage,
  verificationPlanLimits,
  verificationWebhookPayload,
  whatsappDeepLink,
  VERIFICATION_ALPHABET,
  VERIFICATION_TOKEN_LENGTH,
  VERIFICATION_WEBHOOK_EVENT,
  VERIFICATION_WEBHOOK_TEST_EVENT,
} from '../src/verification';

describe('verification tokens', () => {
  it('reads a token however it was typed', () => {
    const canonical = formatVerificationToken('83K9X2AB1C');
    expect(canonical).toBe('CF-83K9X2AB1C');
    for (const typed of ['VERIFY CF-83K9X2AB1C', 'cf83k9x2ab1c', 'CF 83K9 X2AB1C', '  verify cf-83k9x2ab1c  ', 'CF-83k9x2ab1c']) {
      expect(extractVerificationToken(typed), typed).toBe(canonical);
    }
    // The characters Crockford says people confuse still find the same token.
    expect(extractVerificationToken('VERIFY CF-83K9X2ABIC')).toBe(canonical);
    expect(extractVerificationToken('VERIFY CF-83K9X2AB1O')).toBe('CF-83K9X2AB10');
    expect(extractVerificationToken('VERIFY CF-83K9X2AB1U')).toBe('CF-83K9X2AB1V');
  });

  it('reads the characters Crockford says people confuse', () => {
    // I and L are 1, O is 0, U is V.
    expect(normalizeVerificationToken('CF-IIIIIIIIII')).toBe('CF-1111111111');
    expect(normalizeVerificationToken('CF-OOOOOOOOOO')).toBe('CF-0000000000');
    expect(normalizeVerificationToken('CF-UUUUUUUUUU')).toBe('CF-VVVVVVVVVV');
    expect(normalizeVerificationToken('cf-83k9x2ab1c')).toBe('CF-83K9X2AB1C');
  });

  it('finds nothing when there is no token', () => {
    for (const text of [null, undefined, '', 'hello', 'CF-', 'CF-83K9X2AB1', '83K9X2AB1C']) {
      expect(extractVerificationToken(text as string | null | undefined), String(text)).toBeNull();
    }
  });

  it('ignores a token buried past the first 512 characters', () => {
    expect(extractVerificationToken(`${'x'.repeat(600)} CF-83K9X2AB1C`)).toBeNull();
  });

  it('refuses a body with a character outside the alphabet', () => {
    expect(normalizeVerificationToken('CF-83K9X2AB1I')).toBe('CF-83K9X2AB11');
    expect(normalizeVerificationToken('CF-83K9X2AB1U')).toBe('CF-83K9X2AB1V');
    // The punctuation is dropped, so the body is one character short.
    expect(normalizeVerificationToken('CF-83K9X2AB1!')).toBeNull();
  });

  it('formats a message a person recognises in a chat list', () => {
    expect(verificationMessage('CF-83K9X2AB1C')).toBe('VERIFY CF-83K9X2AB1C');
  });

  it('builds a wa.me link, and refuses a number that is not one', () => {
    expect(whatsappDeepLink('+201012345678', 'CF-83K9X2AB1C')).toBe('https://wa.me/201012345678?text=VERIFY%20CF-83K9X2AB1C');
    expect(whatsappDeepLink('+20 101 234 5678', 'CF-83K9X2AB1C')).toBe('https://wa.me/201012345678?text=VERIFY%20CF-83K9X2AB1C');
    for (const bad of ['', 'abc', '0123456', '+0123456789', '123']) {
      expect(whatsappDeepLink(bad, 'CF-83K9X2AB1C'), bad).toBeNull();
    }
  });

  it('keeps the alphabet free of the characters people mistype', () => {
    expect(VERIFICATION_ALPHABET).toHaveLength(32);
    expect(VERIFICATION_TOKEN_LENGTH).toBe(10);
    for (const c of 'ILOU') expect(VERIFICATION_ALPHABET).not.toContain(c);
  });
});

describe('verification plan limits', () => {
  it('gives every plan a cap and never sells one', () => {
    for (const plan of ['trial', 'basic', 'pro', 'plus', 'business', 'enterprise']) {
      const limits = verificationPlanLimits(plan);
      expect(limits.daily).toBeGreaterThan(0);
      expect(limits.pending).toBeGreaterThan(0);
      expect(limits.ttlSeconds).toBeGreaterThanOrEqual(120);
    }
    expect(verificationPlanLimits('unlimited').daily).toBeNull();
    // An unknown plan falls back to the trial's, never to "no limit".
    expect(verificationPlanLimits('nope').daily).toBe(verificationPlanLimits('trial').daily);
  });
});

describe('masking', () => {
  it('keeps the country code and the last three digits', () => {
    expect(maskVerifiedPhone('+201012345678')).toBe('+2010••••678');
    expect(maskVerifiedPhone(null)).toBeNull();
    expect(maskVerifiedPhone('123')).toBe('123');
  });
});

describe('verification webhooks', () => {
  it('accepts only a plain public http(s) URL', () => {
    expect(isValidVerificationWebhookUrl('https://example.com/hooks/wa')).toBe(true);
    expect(isValidVerificationWebhookUrl('http://example.com:8080/hook')).toBe(true);
    for (const bad of ['', 'ftp://example.com', 'javascript:alert(1)', 'https://user:pass@example.com', 'not a url']) {
      expect(isValidVerificationWebhookUrl(bad), bad).toBe(false);
    }
  });

  it('builds one documented body for a real delivery and for the test button', () => {
    const verifiedAt = new Date('2026-12-01T12:00:00.000Z');
    const real = verificationWebhookPayload({
      workspaceId: 'ws_1',
      verificationId: 'v_1',
      phoneNumber: '+201012345678',
      requestedPhoneNumber: null,
      metadata: { order: '42' },
      createdAt: verifiedAt,
      expiresAt: verifiedAt,
      verifiedAt,
    });
    expect(real.event).toBe(VERIFICATION_WEBHOOK_EVENT);
    expect(real.status).toBe('verified');
    expect(real.verifiedAt).toBe('2026-12-01T12:00:00.000Z');
    expect(real.metadata).toEqual({ order: '42' });
    expect(typeof real.sentAt).toBe('string');

    const test = verificationWebhookPayload({ workspaceId: 'ws_1', test: true });
    expect(test.event).toBe(VERIFICATION_WEBHOOK_TEST_EVENT);
    expect(test.status).toBe('test');
    expect(test.verificationId).toBeNull();
    expect(test.phoneNumber).toBeNull();
  });
});
