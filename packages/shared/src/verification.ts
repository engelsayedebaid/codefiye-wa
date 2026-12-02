/**
 * Inbound ("reverse") WhatsApp verification: the user sends us a token from their own WhatsApp,
 * and the number we trust is the sender's, as WhatsApp reports it. Pure logic only — no I/O, so the
 * dashboard bundle can import it.
 */

export const VERIFICATION_STATUSES = ['pending', 'verified', 'expired', 'failed', 'cancelled'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

/**
 * Crockford's base32 without I, L, O and U: a token read aloud or retyped can't turn into another
 * valid one. 32^10 ≈ 1.1e15 combinations.
 */
export const VERIFICATION_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const VERIFICATION_TOKEN_LENGTH = 10;
export const VERIFICATION_PREFIX = 'CF';
export const VERIFICATION_TTL_MIN_SEC = 120;
export const VERIFICATION_TTL_MAX_SEC = 3600;
export const VERIFICATION_TTL_DEFAULT_SEC = 900;

/** Longest text we look at for a token: a verification message is a line, not an essay. */
export const VERIFICATION_TEXT_MAX = 512;

/** `VERIFY CF-83K9X2AB1C`, `cf83k9x2ab1c`, `CF 83K9 X2AB1C` all count: separators may sit anywhere. */
const TOKEN_RE = new RegExp(
  `${VERIFICATION_PREFIX}[\\s-]*((?:[${VERIFICATION_ALPHABET}ILOU][\\s-]*){${VERIFICATION_TOKEN_LENGTH}})`,
  'i',
);
/** Characters Crockford lets a person confuse: I/L read as 1, O as 0, U as V. */
const CONFUSABLE: Record<string, string> = { I: '1', L: '1', O: '0', U: 'V' };

/** The characters of a typed token, uppercased, separators gone, confusables mapped. */
function compactToken(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .split('')
    .map((c) => CONFUSABLE[c] ?? c)
    .join('');
}

/** A body that is exactly one token, or null. */
function validBody(body: string): string | null {
  if (body.length !== VERIFICATION_TOKEN_LENGTH) return null;
  for (const c of body) if (!VERIFICATION_ALPHABET.includes(c)) return null;
  return body;
}

export type VerificationPlanLimits = {
  /** Verifications a workspace may start per day; null = no cap (internal unlimited plan). */
  daily: number | null;
  /** Pending verifications a workspace may hold at once. */
  pending: number;
  /** Expiry a workspace may not exceed (seconds). */
  ttlSeconds: number;
};

/**
 * Same shape as `otpPlanLimits`, and deliberately generous: a verification request costs nothing to
 * send (the user writes to us), so the cap is there to stop abuse, not to sell a quota.
 */
const VERIFICATION_LIMITS: Record<string, VerificationPlanLimits> = {
  trial: { daily: 50, pending: 3, ttlSeconds: 900 },
  basic: { daily: 300, pending: 5, ttlSeconds: 900 },
  pro: { daily: 1_000, pending: 10, ttlSeconds: 900 },
  plus: { daily: 3_000, pending: 20, ttlSeconds: 900 },
  business: { daily: 8_000, pending: 30, ttlSeconds: 900 },
  enterprise: { daily: 20_000, pending: 50, ttlSeconds: 900 },
  unlimited: { daily: null, pending: 200, ttlSeconds: 900 },
};

export function verificationPlanLimits(planId: string): VerificationPlanLimits {
  return VERIFICATION_LIMITS[planId] ?? VERIFICATION_LIMITS.trial!;
}

/** `83K9X2AB1C` (or any casing) → `CF-83K9X2AB1C`. */
export function formatVerificationToken(body: string): string {
  return `${VERIFICATION_PREFIX}-${body.toUpperCase()}`;
}

/**
 * Reads a token a person typed or pasted: case-insensitive, separators ignored, and the characters
 * Crockford says are ambiguous (I, L, O, U) read as the digit they look like.
 */
export function normalizeVerificationToken(input: string): string | null {
  const compact = compactToken(input);
  const body = validBody(compact.startsWith(VERIFICATION_PREFIX) ? compact.slice(VERIFICATION_PREFIX.length) : compact);
  return body ? formatVerificationToken(body) : null;
}

/**
 * The token inside an incoming message, if there is one. Returns the canonical form, so the hash we
 * look up doesn't depend on how the sender typed it.
 */
export function extractVerificationToken(text: string | null | undefined): string | null {
  if (!text) return null;
  const found = TOKEN_RE.exec(text.slice(0, VERIFICATION_TEXT_MAX));
  if (!found) return null;
  const body = validBody(compactToken(found[1]!));
  return body ? formatVerificationToken(body) : null;
}

/** What the client asks the user to send. Short, unambiguous, easy to recognise in a chat list. */
export function verificationMessage(token: string): string {
  return `VERIFY ${token}`;
}

/**
 * The `wa.me` link that opens WhatsApp with the message pre-filled. `receiverPhone` is E.164 or bare
 * digits; anything that isn't a phone number returns null rather than a broken link.
 */
export function whatsappDeepLink(receiverPhone: string, token: string): string | null {
  const digits = receiverPhone.replace(/[^0-9]/g, '');
  if (!/^[1-9]\d{6,14}$/.test(digits)) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(verificationMessage(token))}`;
}

/**
 * Sent back to someone whose number WhatsApp hides (a LID we can't resolve). We never guess a
 * number, so the person is asked to show it and write again.
 */
export const VERIFICATION_UNRESOLVED_REPLY = {
  ar: 'معلش، واتساب مخفي رقمك عننا فمقدرناش نتأكد من رقمك.\nافتح واتساب ← الإعدادات ← الخصوصية ← رقم الهاتف ← اختر «جهات اتصالي» أو «الكل»، وبعدين ابعت نفس الرسالة تاني.',
  en: "Sorry — WhatsApp hides your number from us, so we couldn't confirm it.\nOpen WhatsApp → Settings → Privacy → Phone number → choose “My contacts” or “Everyone”, then send the same message again.",
} as const;

/** A masked number for the dashboard: `+2010••••678`. Short or odd values are returned untouched. */
export function maskVerifiedPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/^\+/, '');
  if (digits.length < 9) return phone;
  return `+${digits.slice(0, 4)}••••${digits.slice(-3)}`;
}

// --- webhooks ------------------------------------------------------------------------------------

/** The event sent to a workspace's webhook when an inbound verification completes. */
export const VERIFICATION_WEBHOOK_EVENT = 'whatsapp.verification.verified';
/** Sent by the dashboard's "Test webhook" button; never produced by a real verification. */
export const VERIFICATION_WEBHOOK_TEST_EVENT = 'whatsapp.verification.test';
/** Attempts before a delivery is given up: the first try plus six retries (up to ~32 hours). */
export const VERIFICATION_WEBHOOK_MAX_ATTEMPTS = 7;
/** Seconds before attempts 2…7: 1m, 5m, 30m, 2h, 6h, 24h. */
export const VERIFICATION_WEBHOOK_RETRY_SECONDS = [60, 300, 1800, 7200, 21600, 86400] as const;
export const VERIFICATION_WEBHOOK_SECRET_PREFIX = 'whsec_';

/**
 * Only http(s), and never a URL with credentials — a receiver's own authentication belongs in the
 * headers they verify, not in a link that ends up in our logs and settings screen.
 */
export function isValidVerificationWebhookUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;
    return Boolean(url.hostname);
  } catch {
    return false;
  }
}

export type VerificationWebhookPayload = {
  event: typeof VERIFICATION_WEBHOOK_EVENT | typeof VERIFICATION_WEBHOOK_TEST_EVENT;
  workspaceId: string;
  verificationId: string | null;
  status: 'verified' | 'test';
  /** The number WhatsApp reported on the message. Null for a test delivery. */
  phoneNumber: string | null;
  requestedPhoneNumber: string | null;
  metadata: Record<string, string>;
  createdAt: string | null;
  expiresAt: string | null;
  verifiedAt: string | null;
  sentAt: string;
};

/** The JSON body a receiver gets. Kept in shared so the API and the docs agree on one shape. */
export function verificationWebhookPayload(input: {
  workspaceId: string;
  verificationId?: string | null;
  phoneNumber?: string | null;
  requestedPhoneNumber?: string | null;
  metadata?: Record<string, string> | null;
  createdAt?: Date | string | null;
  expiresAt?: Date | string | null;
  verifiedAt?: Date | string | null;
  test?: boolean;
}): VerificationWebhookPayload {
  const iso = (value: Date | string | null | undefined) =>
    value == null ? null : typeof value === 'string' ? value : value.toISOString();
  return {
    event: input.test ? VERIFICATION_WEBHOOK_TEST_EVENT : VERIFICATION_WEBHOOK_EVENT,
    workspaceId: input.workspaceId,
    verificationId: input.verificationId ?? null,
    status: input.test ? 'test' : 'verified',
    phoneNumber: input.phoneNumber ?? null,
    requestedPhoneNumber: input.requestedPhoneNumber ?? null,
    metadata: input.metadata ?? {},
    createdAt: iso(input.createdAt),
    expiresAt: iso(input.expiresAt),
    verifiedAt: iso(input.verifiedAt),
    sentAt: new Date().toISOString(),
  };
}
