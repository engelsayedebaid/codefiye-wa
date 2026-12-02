import type {
  AiProviderId,
  AutoReplyLanguage,
  AutoReplyPersonality,
  AutoReplyRule,
  AutoReplyStatus,
  AutoReplyVariables,
  BroadcastPace,
  CouponDiscountType,
  CouponRedemptionStatus,
  DesiredState,
  MessageDirection,
  MessageStatus,
  MessageType,
  OutboundContent,
  PaymentDetails,
  OnlinePaymentStatus,
  XPayMode,
  SendingWindow,
  SessionStatus,
  SyncChatStatus,
  SyncLogCode,
  SyncLogLevel,
  SyncLogParams,
  SyncPauseReason,
  SyncStatus,
  TemplateCategory,
  TemplateParts,
  VerificationStatus,
} from '@wa/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  date,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

export type UserRole = 'user' | 'admin';
export type UserStatus = 'active' | 'suspended';

export const users = pgTable(
  'users',
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text(),
    email: text().notNull().unique(),
    /** scrypt, see apps/api/src/lib/passwords.ts. Null for users created by `pnpm bootstrap`. */
    passwordHash: text(),
    /** `admin` = platform operator: sees every account, activates plans, suspends users (`/api/admin`). */
    role: text().$type<UserRole>().notNull().default('user'),
    /** Deprecated, derived from `role` so readers deployed before it keep working; drop in a later migration. */
    isAdmin: boolean().generatedAlwaysAs(sql`role = 'admin'`),
    /** `suspended`: every request of the user's workspaces is refused with 403 until an admin reactivates. */
    status: text().$type<UserStatus>().notNull().default('active'),
    suspendedAt: timestamp({ withTimezone: true }),
    suspendedReason: text(),
    /** E.164 (`+201012345678`). Unique among verified numbers only, so an unverified claim can't block the owner. */
    phone: text(),
    phoneVerifiedAt: timestamp({ withTimezone: true }),
    /**
     * Authenticator-app (TOTP) secret, AES-256-GCM encrypted (apps/api/src/lib/totp.ts). Set by the
     * setup step; two-factor is on only once `totpEnabledAt` is set (a code was confirmed).
     */
    totpSecret: text(),
    totpEnabledAt: timestamp({ withTimezone: true }),
    /**
     * When the user skipped authenticator setup. One skip, for 48 hours; after that the setup
     * screen is mandatory and another skip is refused. Cleared when two-factor is turned on.
     */
    totpSkippedAt: timestamp({ withTimezone: true }),
    /** Last accepted 30 s step, so a code can't be replayed within its window. */
    totpLastStep: bigint({ mode: 'number' }),
    /** SHA-256 of the unused single-use recovery codes. */
    recoveryCodes: text().array().notNull().default(sql`'{}'::text[]`),
    /** Profile picture: a square image the dashboard shrinks to 256 px before upload, served at /api/account/avatar. */
    avatar: bytea(),
    avatarMimetype: text(),
    /** When the picture last changed: it versions the picture's URL, so browsers keep it cached until it changes. */
    avatarUpdatedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check('users_role_check', sql`${t.role} in ('user', 'admin')`),
    check('users_status_check', sql`${t.status} in ('active', 'suspended')`),
    uniqueIndex('users_verified_phone_idx').on(t.phone).where(sql`${t.phoneVerifiedAt} is not null`),
  ],
);

/** The billing account; owns sessions and API keys. */
export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid().primaryKey().defaultRandom(),
    ownerId: uuid().references(() => users.id, { onDelete: 'set null' }),
    name: text().notNull(),
    planId: text().notNull().default('trial'),
    trialEndsAt: timestamp({ withTimezone: true }),
    /** End of a paid plan set by an admin; null = no expiry. After it, sending stops with 402. */
    planExpiresAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.ownerId)],
);

export type VerificationPurpose = 'register' | 'phone' | 'login' | 'reset';

/**
 * Pending phone verifications. `register` holds a signup until its code is confirmed (the user,
 * workspace and trial are created only then); `phone` adds or changes the number of an existing
 * user; `login` is the phone step of a login (`login_attempts`); `reset` proves the phone before a
 * forgotten password is replaced. Only an HMAC of the code is stored (apps/api/src/lib/otp.ts).
 */
export const phoneVerifications = pgTable(
  'phone_verifications',
  {
    id: uuid().primaryKey().defaultRandom(),
    purpose: text().$type<VerificationPurpose>().notNull(),
    userId: uuid().references(() => users.id, { onDelete: 'cascade' }),
    phone: text().notNull(),
    /** Signup details, kept until the code is confirmed (`register` only). */
    email: text(),
    name: text(),
    passwordHash: text(),
    lang: text().notNull().default('ar'),
    codeHash: text().notNull(),
    attempts: integer().notNull().default(0),
    sends: integer().notNull().default(1),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    lastSentAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    consumedAt: timestamp({ withTimezone: true }),
    ip: text(),
    createdAt: createdAt(),
  },
  (t) => [
    check('phone_verifications_purpose_check', sql`${t.purpose} in ('register', 'phone', 'login', 'reset')`),
    index().on(t.expiresAt),
    index().on(t.userId),
  ],
);

/**
 * A dashboard login in progress (apps/api/src/routes/account.ts): password checked, then the code
 * sent to the phone, then the authenticator code. The session cookie is issued only at the end. The
 * client holds the attempt by a secret token (only its SHA-256 is stored).
 */
export const loginAttempts = pgTable(
  'login_attempts',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    tokenHash: text().notNull(),
    remember: boolean().notNull().default(true),
    ip: text(),
    userAgent: text(),
    /** Null when the phone step was skipped (no verified number, or the code channel is down). */
    phoneVerificationId: uuid().references(() => phoneVerifications.id, { onDelete: 'set null' }),
    phoneVerifiedAt: timestamp({ withTimezone: true }),
    totpVerifiedAt: timestamp({ withTimezone: true }),
    totpAttempts: integer().notNull().default(0),
    completedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.userId), index().on(t.expiresAt)],
);

/** Fixed-window counters for brute-force and abuse limits (login, signup, OTP), shared by every API instance. */
export const throttles = pgTable(
  'throttles',
  {
    key: text().primaryKey(),
    hits: integer().notNull(),
    resetAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index().on(t.resetAt)],
);

/** Append-only record of operator actions (suspend, reactivate, delete, plan changes). No FKs: it outlives its targets. */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    actorId: uuid(),
    actorEmail: text(),
    action: text().notNull(),
    targetType: text().notNull(),
    targetId: text(),
    /** Human-readable target at the time (e.g. the email), since the row may be gone later. */
    targetLabel: text(),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    ip: text(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.createdAt), index().on(t.targetType, t.targetId)],
);

/**
 * What a user did on the platform, for the admin's activity view (apps/api/src/lib/activity.ts):
 * sign-ups, logins (and failed ones), logouts, page views and dashboard actions. `user_id` is null for
 * a failed login on an unknown account. Pruned after 180 days.
 */
export type UserEventType = 'signup' | 'login' | 'login_failed' | 'logout' | 'password_reset' | 'page' | 'action';

export const userEvents = pgTable(
  'user_events',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    userId: uuid().references(() => users.id, { onDelete: 'cascade' }),
    type: text().$type<UserEventType>().notNull(),
    ip: text(),
    userAgent: text(),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.userId, t.createdAt), index().on(t.createdAt), index().on(t.type, t.createdAt)],
);

/**
 * Time spent in the dashboard. While a tab is visible and in use it pings every minute; pings less
 * than 5 minutes apart extend the user's open visit, a longer silence starts a new one. So a visit
 * is "came in at `started_at`, left at `last_seen_at`", and `active_seconds` the time in between
 * that was actually spent (at most a minute per ping).
 */
export const userVisits = pgTable(
  'user_visits',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The dashboard login (console key) the visit started on. */
    keyId: uuid(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    activeSeconds: integer().notNull().default(0),
    pageViews: integer().notNull().default(0),
    entryPath: text(),
    lastPath: text(),
    ip: text(),
    userAgent: text(),
  },
  (t) => [index().on(t.userId, t.lastSeenAt), index().on(t.startedAt), index().on(t.lastSeenAt)],
);

export type PlanRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

/**
 * Operator-created discount coupons (`LAUNCH30`, `RAMADAN50`, …). Codes are stored uppercase and
 * unique; `discountBasis` holds an integer percent (`1..100`) or USD cents (`fixed_usd`).
 */
export const coupons = pgTable(
  'coupons',
  {
    id: uuid().primaryKey().defaultRandom(),
    code: text().notNull(),
    description: text(),
    discountType: text().$type<CouponDiscountType>().notNull(),
    /** `1..100` when `discountType = 'percent'`; USD cents when `discountType = 'fixed_usd'`. */
    discountBasis: integer().notNull(),
    /** Empty array = valid on every priced plan; otherwise restricted to the listed plan IDs. */
    allowedPlans: text().array().notNull().default(sql`'{}'::text[]`),
    minMonths: integer().notNull().default(1),
    maxRedemptions: integer(),
    maxPerWorkspace: integer().default(1),
    firstPurchaseOnly: boolean().notNull().default(false),
    allowOnSale: boolean().notNull().default(true),
    startsAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }),
    enabled: boolean().notNull().default(true),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('coupons_code_idx').on(t.code),
    index().on(t.enabled, t.createdAt),
    check('coupons_discount_type_check', sql`${t.discountType} in ('percent', 'fixed_usd')`),
    check('coupons_discount_basis_check', sql`${t.discountBasis} > 0`),
  ],
);

/**
 * A customer's request to move to a plan. Payment is collected outside the platform for now
 * (bank transfer, wallets); an admin approves the request, which activates the plan.
 */
export const planRequests = pgTable(
  'plan_requests',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    planId: text().notNull(),
    status: text().$type<PlanRequestStatus>().notNull().default('pending'),
    /** How long the customer is paying for; the admin's approval defaults to it. */
    months: integer().notNull().default(1),
    /** How the customer paid (method + sender details); null for requests made before payments existed. */
    payment: jsonb().$type<PaymentDetails>(),
    /** Screenshot of the transfer, as uploaded (shrunk by the dashboard). */
    proofMimetype: text(),
    proof: bytea(),
    /** Optional coupon applied to this request (kept denormalized so history survives coupon deletion). */
    couponId: uuid().references(() => coupons.id, { onDelete: 'set null' }),
    couponCode: text(),
    couponDiscountUsdCents: integer(),
    couponDiscountEgp: integer(),
    /** From the customer, e.g. a payment reference. */
    note: text(),
    /** From the admin, e.g. why a request was rejected. */
    adminNote: text(),
    decidedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    decidedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.workspaceId),
    index().on(t.status, t.createdAt),
    // At most one pending request per workspace, even under concurrent submits.
    uniqueIndex('plan_requests_one_pending_idx').on(t.workspaceId).where(sql`${t.status} = 'pending'`),
  ],
);

/**
 * One online checkout (XPay): created when the customer opens the payment form, settled by XPay's
 * signed webhook (or by asking XPay when the dashboard reports the payment done). A paid row
 * activates the plan and records an approved `plan_requests` row, so the admin's history stays in one place.
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    provider: text().notNull().default('xpay'),
    planId: text().notNull(),
    months: integer().notNull(),
    amountCents: integer().notNull(),
    /** Original amount before coupon, in piastres (null when no coupon was applied). */
    subtotalCents: integer(),
    /** Discount granted by coupon, in piastres (null when no coupon was applied). */
    discountCents: integer(),
    couponId: uuid().references(() => coupons.id, { onDelete: 'set null' }),
    couponCode: text(),
    currency: text().notNull().default('EGP'),
    status: text().$type<OnlinePaymentStatus>().notNull().default('pending'),
    /**
     * The XPay mode the checkout was opened in. Its events are only accepted on that mode's webhook,
     * verified with that mode's secret, and read back with that mode's key. (Rows from before the
     * column existed were made while testing, hence the default.)
     */
    mode: text().$type<XPayMode>().notNull().default('test'),
    /** The provider's checkout session; webhooks are matched on it. */
    sessionId: text(),
    /** Kashier's order (`systemOrderId`) for a payment made through its Direct API (wallet request-to-pay) instead of a session. */
    kashierOrderId: text(),
    /** The provider's payment (XPay PaymentIntent) once the customer paid. */
    providerPaymentId: text(),
    /** Why it failed or needs review (`expired`, `payment_failed`, `amount_mismatch`, …). */
    error: text(),
    /** Refunded in XPay so far, in piastres (from `charge.refunded`). */
    refundedCents: integer().notNull().default(0),
    planRequestId: uuid().references(() => planRequests.id, { onDelete: 'set null' }),
    /** The checkout session as the provider reported it last. */
    raw: jsonb(),
    createdAt: createdAt(),
    paidAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index().on(t.workspaceId, t.createdAt),
    uniqueIndex().on(t.sessionId),
    index().on(t.providerPaymentId),
    check('payments_status_check', sql`${t.status} in ('pending', 'paid', 'failed', 'review', 'refunded')`),
    check('payments_mode_check', sql`${t.mode} in ('test', 'live')`),
  ],
);

/**
 * Tracks each coupon reservation and confirmed redemption. Online checkouts reserve a slot for up to
 * 25 minutes (`expiresAt`) and turn `redeemed` once settled; manual requests hold `reserved` until
 * approved (`redeemed`) or rejected/cancelled (`released`).
 */
export const couponRedemptions = pgTable(
  'coupon_redemptions',
  {
    id: uuid().primaryKey().defaultRandom(),
    couponId: uuid()
      .notNull()
      .references(() => coupons.id, { onDelete: 'cascade' }),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    planId: text().notNull(),
    months: integer().notNull(),
    subtotalUsdCents: integer().notNull(),
    discountUsdCents: integer().notNull(),
    subtotalEgp: integer(),
    discountEgp: integer(),
    finalEgp: integer(),
    status: text().$type<CouponRedemptionStatus>().notNull().default('reserved'),
    paymentId: uuid().references(() => payments.id, { onDelete: 'set null' }),
    planRequestId: uuid().references(() => planRequests.id, { onDelete: 'set null' }),
    expiresAt: timestamp({ withTimezone: true }),
    redeemedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.couponId, t.status),
    index().on(t.workspaceId, t.couponId),
    uniqueIndex().on(t.paymentId),
    uniqueIndex().on(t.planRequestId),
    check('coupon_redemptions_status_check', sql`${t.status} in ('reserved', 'redeemed', 'released')`),
  ],
);

/**
 * Provider events already handled, by their id (XPay keeps an event's id across retries). A
 * redelivered event is acknowledged without running again. Written only after an event was fully
 * handled, so one that failed half-way is processed again when the provider retries it.
 */
export const paymentEvents = pgTable(
  'payment_events',
  {
    provider: text().notNull(),
    eventId: text().notNull(),
    mode: text().$type<XPayMode>().notNull(),
    type: text().notNull(),
    /** The checkout session or charge it was about. */
    objectId: text(),
    /** What handling it did: `paid`, `failed`, `review`, `refunded`, `ignored`, `unknown_session`, … */
    outcome: text().notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.eventId] }), index().on(t.receivedAt)],
);

export type SessionSettings = {
  /** Mark inbound messages as read automatically. */
  autoRead?: boolean;
  /** Reject incoming calls. */
  rejectCalls?: boolean;
};

export const sessions = pgTable(
  'sessions',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    /** Linked number in E.164, known after the first successful connection. */
    phone: text(),
    status: text().$type<SessionStatus>().notNull().default('created'),
    desiredState: text().$type<DesiredState>().notNull().default('stopped'),
    /** Worker currently holding the socket; null = unassigned. */
    workerId: text(),
    qr: text(),
    pairingCode: text(),
    lastError: text(),
    settings: jsonb().$type<SessionSettings>().notNull().default({}),
    /** Last time WhatsApp refused to let this number start new chats (error 463); campaigns rest a day after. */
    restrictedAt: timestamp({ withTimezone: true }),
    connectedAt: timestamp({ withTimezone: true }),
    lastSeenAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index().on(t.workspaceId),
    index().on(t.desiredState, t.workerId),
    /** A session's name must be unique per workspace, case-insensitively. */
    uniqueIndex('sessions_workspace_name_unique').on(t.workspaceId, sql`lower(${t.name})`),
  ],
);

/**
 * Baileys auth state, one row per creds blob / signal key. `value` is AES-256-GCM ciphertext
 * (see @wa/provider crypto). Written on nearly every message, so it lives apart from `sessions`.
 */
export const sessionAuth = pgTable(
  'session_auth',
  {
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    type: text().notNull(),
    keyId: text().notNull(),
    value: bytea().notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.type, t.keyId] })],
);

/** Session keys (`session_id` set) and workspace personal access tokens (`session_id` null). Only the SHA-256 is stored. */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    sessionId: uuid().references(() => sessions.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    keyHash: text().notNull().unique(),
    /** First characters of the key, shown in the dashboard to tell keys apart. */
    prefix: text().notNull(),
    /** `console` = a dashboard login token: hidden from the keys list, expires, revoked on logout. */
    scopes: text().array().notNull().default(sql`'{}'::text[]`),
    /** When set, this key may address only that OTP sender pool. */
    otpPoolId: uuid(),
    expiresAt: timestamp({ withTimezone: true }),
    lastUsedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.workspaceId), index().on(t.sessionId)],
);

/**
 * A bulk "ads" campaign sent by an admin from `/ads`: one message (plus its buttons poll) per
 * recipient, spread over the chosen sessions in turn. Progress is read from its `messages` rows.
 */
export const broadcasts = pgTable(
  'broadcasts',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    name: text().notNull(),
    /** The message as composed, `{{placeholders}}` unfilled (each recipient's copy is in `messages`). */
    template: jsonb().$type<TemplateParts>().notNull(),
    /** In rotation order. */
    sessionIds: uuid().array().notNull(),
    /** Recipients sent from one session before switching to the next. */
    rotateEvery: integer().notNull().default(1),
    pace: text().$type<BroadcastPace>().notNull().default('normal'),
    /** Local hours the campaign may send in; null = any time. Kept so the worker can re-plan it. */
    sendingWindow: jsonb().$type<SendingWindow>(),
    /** Recipients queued (after dropping invalid numbers and duplicates). */
    recipients: integer().notNull(),
    cancelledAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.workspaceId, t.createdAt)],
);

/**
 * Numbers that replied "stop" to a campaign (see `optOutReply`): later campaigns of the workspace
 * skip them until they reply "start". Phones in E.164.
 */
export const optOuts = pgTable(
  'opt_outs',
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    phone: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.phone] })],
);

/** Outbound rows double as the per-session send queue (status `queued` → `sending` → …). */
export const messages = pgTable(
  'messages',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    direction: text().$type<MessageDirection>().notNull(),
    remoteJid: text().notNull(),
    waMessageId: text(),
    type: text().$type<MessageType>().notNull(),
    /** Outbound: the OutboundContent to send. Inbound: simplified fields (text, caption, …). */
    content: jsonb().$type<OutboundContent | Record<string, unknown>>().notNull(),
    /** Inbound: the raw WAMessage (BufferJSON-encoded), kept for media decryption. */
    raw: jsonb(),
    status: text().$type<MessageStatus>().notNull(),
    error: text(),
    idempotencyKey: text(),
    attempts: integer().notNull().default(0),
    /** Outbound: not sent before this time (a paced broadcast); null = as soon as possible. */
    notBefore: timestamp({ withTimezone: true }),
    /** Higher is claimed first. OTP jobs use 10; everything else stays 0. */
    priority: integer().notNull().default(0),
    /** When set, a queued row is not sent after this time. */
    expiresAt: timestamp({ withTimezone: true }),
    /** Set for gateway OTP jobs. The code itself is not stored in `content`. */
    otpChallengeId: uuid(),
    broadcastId: uuid().references(() => broadcasts.id, { onDelete: 'set null' }),
    sentAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('messages_queue_idx').on(t.sessionId, t.id).where(sql`${t.status} = 'queued'`),
    index('messages_otp_queue_idx').on(t.sessionId, t.priority, t.id).where(sql`${t.otpChallengeId} is not null and ${t.status} = 'queued'`),
    index().on(t.workspaceId, t.createdAt),
    index().on(t.sessionId, t.createdAt),
    index().on(t.broadcastId).where(sql`${t.broadcastId} is not null`),
    /** A number's recent campaign sends, for its daily cap. */
    index('messages_campaign_sent_idx').on(t.sessionId, t.sentAt).where(sql`${t.broadcastId} is not null`),
    /** A conversation's history, newest first (the chats page). */
    index('messages_chat_idx').on(t.sessionId, t.remoteJid, t.id),
    /** …and by time: synced history arrives after newer messages. */
    index('messages_chat_time_idx').on(t.sessionId, t.remoteJid, t.createdAt, t.id),
    /** A sender's latest WhatsApp name (group senders are named from their own messages). */
    index('messages_inbound_sender_index').on(t.sessionId, sql`(${t.content}->>'from')`, t.id).where(sql`${t.direction} = 'in'`),
    uniqueIndex().on(t.sessionId, t.waMessageId),
    uniqueIndex().on(t.sessionId, t.idempotencyKey),
  ],
);

/** Reusable message texts with `{{variable}}` placeholders (OTP codes, order updates, …), per workspace. */
export const messageTemplates = pgTable(
  'message_templates',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** What API callers pass as `template`; unique within the workspace. */
    name: text().notNull(),
    category: text().$type<TemplateCategory>().notNull().default('custom'),
    /** The text; the caption when `imageUrl` is set. */
    body: text().notNull(),
    /** Optional header image: the template is sent as one image-with-caption "card". */
    imageUrl: text(),
    /** Optional tap-to-choose options, sent as a WhatsApp poll titled `buttonsTitle` right after. */
    buttons: text().array(),
    buttonsTitle: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex().on(t.workspaceId, t.name)],
);

/** Liveness of worker processes. A worker whose heartbeat is older than 30s loses its sessions. */
/** Platform-wide key/value settings (feature flags like `features.ads`), toggled by admins at runtime. */
export const settings = pgTable('settings', {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const workers = pgTable('workers', {
  id: text().primaryKey(),
  /** Internal RPC base URL the API calls for live-socket operations. */
  url: text().notNull(),
  capacity: integer().notNull(),
  sessionCount: integer().notNull().default(0),
  startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  heartbeatAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export type User = typeof users.$inferSelect;
export type PhoneVerification = typeof phoneVerifications.$inferSelect;
export type Workspace = typeof workspaces.$inferSelect;
export type PlanRequest = typeof planRequests.$inferSelect;
export type Payment = typeof payments.$inferSelect;
export type Coupon = typeof coupons.$inferSelect;
export type CouponRedemption = typeof couponRedemptions.$inferSelect;
export type MessageTemplate = typeof messageTemplates.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type ApiKey = typeof apiKeys.$inferSelect;
export type Broadcast = typeof broadcasts.$inferSelect;
export type OptOut = typeof optOuts.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Worker = typeof workers.$inferSelect;

/**
 * The admin inbox (`/chats`): one row per conversation of a session. A trigger on `messages`
 * (migration 0010) keeps it current, so every way a message is written — the API, campaigns,
 * inbound, the phone itself — counts. A contact WhatsApp addresses by LID is filed under its phone
 * number when known, with the LID in `alt_jid` (history is read under both).
 */
export const chats = pgTable(
  'chats',
  {
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    jid: text().notNull(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** The LID this contact's messages arrive under, when the chat is filed under the phone number. */
    altJid: text(),
    /** Group subject, or the contact's WhatsApp name (from their latest message). */
    name: text(),
    lastMessageId: bigint({ mode: 'number' }),
    lastMessageAt: timestamp({ withTimezone: true }).notNull(),
    lastInboundAt: timestamp({ withTimezone: true }),
    lastOutboundAt: timestamp({ withTimezone: true }),
    inboundCount: integer().notNull().default(0),
    outboundCount: integer().notNull().default(0),
    /** Inbound messages since the chat was last read (here or on the phone). */
    unreadCount: integer().notNull().default(0),
    pinnedAt: timestamp({ withTimezone: true }),
    archivedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.jid] }),
    index().on(t.sessionId, t.lastMessageAt),
    /** A LID belongs to one conversation: the chat filed under its phone number (see `contactLids`). */
    uniqueIndex().on(t.sessionId, t.altJid).where(sql`${t.altJid} is not null`),
  ],
);

/**
 * Which phone number a LID (WhatsApp's privacy id, `…@lid`) stands for, per session — learnt from
 * Baileys' own mapping store and from messages that carry both. One contact = one chat: the chats
 * trigger files LID-addressed messages under the phone number, and a newly learnt pair merges the
 * LID's chat into the phone number's (migration 0013). Written only under the session's chat lock.
 */
export const contactLids = pgTable(
  'contact_lids',
  {
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    lid: text().notNull(),
    pn: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.lid] }), index().on(t.sessionId, t.pn)],
);

/**
 * Files attached on the chats page, kept until sent: outbound content points at them as
 * `upload:<id>` and the worker reads them from here instead of downloading a URL. Pruned after a few days.
 */
export const mediaUploads = pgTable(
  'media_uploads',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    fileName: text(),
    mimetype: text().notNull(),
    size: integer().notNull(),
    data: bytea().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.createdAt)],
);

/**
 * Names WhatsApp gives a session for its contacts, by address (phone-number JID or LID): the name saved
 * in the phone's address book (synced to linked devices as a contact action, or as a conversation's
 * display name in history) and a business's verified name. A contact's own WhatsApp name (pushName)
 * stays on `chats.name`. Kept apart from chats so a name never creates a conversation; chats read it
 * under both their addresses (`chat_display_name`, migration 0015). Groups don't use it.
 */
export const contactNames = pgTable(
  'contact_names',
  {
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    jid: text().notNull(),
    savedName: text(),
    verifiedName: text(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.jid] })],
);

/**
 * Conversation sync jobs (dashboard `/chats`): one active job per number (`queued`, `running`,
 * `paused`), run by the worker that owns the number. Progress lives here so a job resumes after a
 * disconnect or a worker restart; see apps/worker/src/sync.ts.
 */
export const syncJobs = pgTable(
  'sync_jobs',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    status: text().$type<SyncStatus>().notNull().default('queued'),
    pauseReason: text().$type<SyncPauseReason>(),
    chatsTotal: integer().notNull().default(0),
    chatsDone: integer().notNull().default(0),
    chatsFailed: integer().notNull().default(0),
    messagesAdded: integer().notNull().default(0),
    currentJid: text(),
    currentName: text(),
    error: text(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: updatedAt(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('sync_jobs_active_idx').on(t.sessionId).where(sql`${t.status} in ('queued', 'running', 'paused')`),
    index().on(t.sessionId, t.startedAt),
  ],
);

/** The conversations of a sync job, in the order they are synced (newest first), each with its own progress. */
export const syncJobChats = pgTable(
  'sync_job_chats',
  {
    jobId: uuid()
      .notNull()
      .references(() => syncJobs.id, { onDelete: 'cascade' }),
    jid: text().notNull(),
    name: text(),
    position: integer().notNull(),
    status: text().$type<SyncChatStatus>().notNull().default('pending'),
    pages: integer().notNull().default(0),
    added: integer().notNull().default(0),
    attempts: integer().notNull().default(0),
    error: text(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.jobId, t.jid] }), index().on(t.jobId, t.status, t.position)],
);

/** A sync job's log (the live panel), trimmed to its latest lines by the worker. */
export const syncJobLogs = pgTable(
  'sync_job_logs',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    jobId: uuid()
      .notNull()
      .references(() => syncJobs.id, { onDelete: 'cascade' }),
    level: text().$type<SyncLogLevel>().notNull(),
    code: text().$type<SyncLogCode>().notNull(),
    params: jsonb().$type<SyncLogParams>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.jobId, t.id)],
);

/**
 * Ads saved from the ad library (/ads, "ideas board"): a copy of the ad as it was shown, so it stays
 * even after the platform stops serving it. One per workspace × platform × ad.
 */
export const adLibrarySaves = pgTable(
  'ad_library_saves',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    platform: text().notNull(),
    externalId: text().notNull(),
    ad: jsonb().$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.workspaceId, t.platform, t.externalId), index().on(t.workspaceId, t.createdAt)],
);

/**
 * The ad library's searches at its data providers (Apify, SerpApi), kept a day: the same search is
 * not paid twice. A provider that answers slowly (an Apify run) is `running` until its results land.
 */
export const adLibraryCache = pgTable('ad_library_cache', {
  key: text().primaryKey(),
  provider: text().notNull(),
  status: text().$type<'running' | 'ready' | 'failed'>().notNull(),
  runId: text(),
  ads: jsonb().$type<Record<string, unknown>[]>().notNull().default([]),
  error: text(),
  fetchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export type Chat = typeof chats.$inferSelect;
export type MediaUpload = typeof mediaUploads.$inferSelect;

/**
 * The AI providers the auto-reply agent can answer with (admins only, one row per provider).
 * The model and the base URL are the admin's choice. API keys are now managed separately in
 * ai_provider_keys for multi-key support.
 */
export const aiProviders = pgTable('ai_providers', {
  /** The provider's id (`anthropic`, `openai`, `gemini`, `groq`, `mistral`, `custom`). */
  id: text().primaryKey(),
  enabled: boolean().notNull().default(false),
  /** A custom provider's OpenAI-compatible base URL (e.g. a local server). */
  baseUrl: text(),
  /** The model this provider answers with by default. */
  model: text(),
  updatedAt: updatedAt(),
});

/**
 * Multiple API keys per AI provider, with health tracking and usage statistics.
 * Keys are encrypted at rest (AES-256-GCM, see @wa/provider's crypto).
 */
export const aiProviderKeys = pgTable('ai_provider_keys', {
  id: uuid().primaryKey().defaultRandom(),
  /** The provider this key belongs to. */
  providerId: text().notNull().references(() => aiProviders.id, { onDelete: 'cascade' }),
  /** A label to identify this key (e.g. "Production Key 1", "Dev Key"). */
  label: text().notNull(),
  /** The encrypted API key. */
  apiKey: bytea().notNull(),
  /** Whether this key is currently enabled. */
  enabled: boolean().notNull().default(true),
  /** Priority for selection (lower = higher priority). */
  priority: integer().notNull().default(0),
  /** Custom model override for this key. */
  model: text(),
  /** Custom base URL override for this key. */
  baseUrl: text(),
  /** Total requests made with this key. */
  totalRequests: integer().notNull().default(0),
  /** Successful requests. */
  successRequests: integer().notNull().default(0),
  /** Failed requests. */
  failedRequests: integer().notNull().default(0),
  /** Last error message. */
  lastError: text(),
  /** When this key is temporarily unavailable (rate limit cooldown). */
  cooldownUntil: timestamp({ withTimezone: true }),
  /** Circuit breaker state: 'closed' (normal), 'open' (failing), 'half-open' (testing). */
  circuitState: text().$type<'closed' | 'open' | 'half-open'>().notNull().default('closed'),
  /** When the circuit breaker was last opened. */
  circuitOpenedAt: timestamp({ withTimezone: true }),
  /** Consecutive failures before circuit opened. */
  consecutiveFailures: integer().notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index().on(t.providerId, t.priority, t.enabled),
  index().on(t.cooldownUntil),
  index().on(t.circuitState),
]);

/**
 * One number's auto-reply agent: what it says, which provider answers, and when it stays quiet.
 * A row exists only for the numbers an admin switched on; the rest fall back to the defaults
 * (see `DEFAULT_AUTO_REPLY_SETTINGS`).
 */
export const autoReplySettings = pgTable('auto_reply_settings', {
  sessionId: uuid()
    .primaryKey()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  workspaceId: uuid()
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  enabled: boolean().notNull().default(false),
  /** Which built-in personality it speaks with; `custom` = the prompt below. */
  personality: text().$type<AutoReplyPersonality>().notNull().default('sales'),
  /** The admin's own prompt, used when the personality is `custom`. */
  systemPrompt: text().notNull().default(''),
  providerId: text().$type<AiProviderId>().notNull().default('anthropic'),
  model: text().notNull().default(''),
  /** Used when the first provider fails; null = no fallback. */
  fallbackProviderId: text().$type<AiProviderId>(),
  fallbackModel: text().notNull().default(''),
  temperature: real().notNull().default(0.7),
  maxTokens: integer().notNull().default(800),
  /** The pause before the answer goes out (a human typing), in ms. */
  delayMinMs: integer().notNull().default(1_500),
  delayMaxMs: integer().notNull().default(4_000),
  /** Answer only inside the business hours below. */
  businessHoursOnly: boolean().notNull().default(false),
  hoursStart: integer().notNull().default(9),
  hoursEnd: integer().notNull().default(18),
  /** The time zone the hours are in (e.g. Africa/Cairo). */
  timezone: text().notNull().default('Africa/Cairo'),
  /** How many answers one conversation may get; 0 = no limit. */
  maxReplies: integer().notNull().default(6),
  /** Numbers (E.164 or a JID) that are never answered. */
  ignoreList: text().array().notNull().default(sql`'{}'::text[]`),
  /** Canned answers for certain words. */
  rules: jsonb().$type<AutoReplyRule[]>().notNull().default([]),
  /** `auto` answers in the contact's language. */
  language: text().$type<AutoReplyLanguage>().notNull().default('auto'),
  /** What the prompts may refer to ({{business_name}}, {{pricing}}, …). */
  variables: jsonb().$type<AutoReplyVariables>().notNull().default(sql`'{}'::jsonb`),
  /** Where a summary of each conversation goes (E.164); empty = no summaries. */
  summaryPhone: text().notNull().default(''),
  /** How long a conversation stays quiet before it is summarized, in minutes. */
  summaryIdleMinutes: integer().notNull().default(10),
  updatedAt: updatedAt(),
});

/**
 * The conversation summaries sent to the number's `summary_phone`: one row per conversation up to
 * its last inbound message, so a summary is never sent twice (the unique key is the claim) and a
 * conversation that goes on later gets a new one.
 */
export const autoReplySummaries = pgTable(
  'auto_reply_summaries',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    chatJid: text().notNull(),
    /** The last inbound message the summary covers. */
    lastMessageId: bigint({ mode: 'number' }).notNull(),
    status: text().$type<'pending' | 'sent' | 'failed'>().notNull().default('pending'),
    summary: text().notNull().default(''),
    /** The outbound message that carried it. */
    messageId: bigint({ mode: 'number' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.sessionId, t.chatJid, t.lastMessageId), index().on(t.sessionId, t.createdAt)],
);

/**
 * What the agent did: one row per answer, and one per message it stayed quiet about. The activity
 * log and the analytics read it; a failed answer keeps its reason so the admin can see why.
 */
export const autoReplyLog = pgTable(
  'auto_reply_log',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** The inbound message that triggered it. */
    messageId: bigint({ mode: 'number' }),
    chatJid: text().notNull(),
    provider: text().notNull().default(''),
    model: text().notNull().default(''),
    language: text().$type<'ar' | 'en'>().notNull().default('ar'),
    /** The answer that was sent. */
    reply: text().notNull().default(''),
    status: text().$type<AutoReplyStatus>().notNull(),
    /** Why it was skipped, or why it failed. */
    reason: text(),
    /** How long the model took, in ms. */
    latencyMs: integer(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.sessionId, t.id),
    index().on(t.workspaceId, t.createdAt),
    index().on(t.status, t.createdAt),
  ],
);

/** One workspace's set of business-owned sessions used for OTP. Not shared across workspaces. */
export const otpSenderPools = pgTable(
  'otp_sender_pools',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    status: text().$type<'active' | 'paused' | 'archived'>().notNull().default('active'),
    isDefault: boolean().notNull().default(false),
    codeLength: integer().notNull().default(6),
    ttlSeconds: integer().notNull().default(300),
    maxAttempts: integer().notNull().default(5),
    resendCooldownSec: integer().notNull().default(60),
    maxSends: integer().notNull().default(5),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index().on(t.workspaceId),
    uniqueIndex('otp_sender_pools_one_default').on(t.workspaceId).where(sql`${t.isDefault} = true and ${t.status} <> 'archived'`),
  ],
);

export const otpSenderPoolMembers = pgTable(
  'otp_sender_pool_members',
  {
    poolId: uuid()
      .notNull()
      .references(() => otpSenderPools.id, { onDelete: 'cascade' }),
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** `draining`: no new OTP jobs; queued ones for this session may finish. */
    membership: text().$type<'active' | 'draining'>().notNull().default('active'),
    enabled: boolean().notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.poolId, t.sessionId] }), index().on(t.sessionId)],
);

/**
 * A customer OTP challenge. `code_hash` is an HMAC. `delivery_ciphertext` is AES-GCM of the
 * message text and is cleared once delivery reaches a terminal state.
 */
export const otpChallenges = pgTable(
  'otp_challenges',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    poolId: uuid().references(() => otpSenderPools.id, { onDelete: 'set null' }),
    sessionId: uuid().references(() => sessions.id, { onDelete: 'set null' }),
    phone: text().notNull(),
    purpose: text().notNull(),
    lang: text().notNull().default('ar'),
    codeHash: text().notNull(),
    deliveryCiphertext: bytea(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    attempts: integer().notNull().default(0),
    maxAttempts: integer().notNull().default(5),
    sends: integer().notNull().default(1),
    maxSends: integer().notNull().default(5),
    resendCooldownSec: integer().notNull().default(60),
    lastSentAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    consumedAt: timestamp({ withTimezone: true }),
    verifyStatus: text().$type<'open' | 'verified' | 'expired' | 'locked'>().notNull().default('open'),
    deliveryStatus: text().$type<'queued' | 'processing' | 'sent' | 'delivered' | 'failed' | 'expired' | 'uncertain'>().notNull().default('queued'),
    /** True once provider.send has been called. Blocks reroute. */
    sendStarted: boolean().notNull().default(false),
    idempotencyKey: text(),
    messageId: bigint({ mode: 'number' }),
    failure: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index().on(t.workspaceId, t.createdAt),
    index().on(t.poolId, t.createdAt),
    uniqueIndex('otp_challenges_idem_idx').on(t.workspaceId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
  ],
);

/** Atomic daily OTP admissions per workspace. */
export const otpUsageDaily = pgTable(
  'otp_usage_daily',
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    day: date().notNull(),
    admitted: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.day] })],
);

/**
 * One workspace's inbound verification setup: which number receives the tokens, how long a token
 * lives, and whether a sender whose number WhatsApp hides is told how to show it.
 * `receiver_session_id` is the number the `wa.me` link points at; the sender is matched on the
 * workspace, not on this number, so changing it does not strand a pending request.
 */
export const whatsappVerificationSettings = pgTable('whatsapp_verification_settings', {
  workspaceId: uuid()
    .primaryKey()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  receiverSessionId: uuid().references(() => sessions.id, { onDelete: 'set null' }),
  enabled: boolean().notNull().default(true),
  ttlSeconds: integer().notNull().default(900),
  replyOnUnresolved: boolean().notNull().default(true),
  /** Where a completed verification is POSTed, when the workspace configured one. */
  webhookUrl: text(),
  /** AES-256-GCM sealed with `verificationWebhookKey`; the API only shows it once, at creation. */
  webhookSecret: text(),
  /** The last delivery attempt, for the settings screen: HTTP status, when, and what went wrong. */
  webhookLastStatus: integer(),
  webhookLastAt: timestamp({ withTimezone: true }),
  webhookLastError: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * An inbound verification request. Only an HMAC of the token is stored, so a database leak can't be
 * replayed into a verification. `requested_phone_number` is what the client claims (nullable);
 * `verified_phone_number` is always the number WhatsApp reported for the message that arrived.
 * `consumed_message_id` makes a redelivered message a no-op.
 */
export const whatsappVerifications = pgTable(
  'whatsapp_verifications',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    tokenHash: text().notNull().unique(),
    requestedPhoneNumber: text(),
    verifiedPhoneNumber: text(),
    status: text().$type<VerificationStatus>().notNull().default('pending'),
    metadata: jsonb().$type<Record<string, string>>().notNull().default({}),
    /** The number the link pointed at when the request was made. */
    receiverSessionId: uuid().references(() => sessions.id, { onDelete: 'set null' }),
    /** The session that actually received the message (they may differ after a receiver change). */
    sessionId: uuid().references(() => sessions.id, { onDelete: 'set null' }),
    consumedMessageId: bigint({ mode: 'number' }),
    /** A safe, internal reason: `phone_mismatch`, `sender_unresolved`, … Never message content. */
    failureReason: text(),
    /** Messages from other numbers that carried this token (a mismatch is not consumed). */
    attempts: integer().notNull().default(0),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    verifiedAt: timestamp({ withTimezone: true }),
    consumedAt: timestamp({ withTimezone: true }),
    cancelledAt: timestamp({ withTimezone: true }),
    /** Webhook delivery: attempts so far, when the next one is due, and whether it landed. */
    webhookAttempts: integer().notNull().default(0),
    /** Set when the verification completes and a webhook is configured; null = nothing to send. */
    webhookNextAt: timestamp({ withTimezone: true }),
    webhookDeliveredAt: timestamp({ withTimezone: true }),
    webhookLastError: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index().on(t.workspaceId, t.createdAt),
    index().on(t.workspaceId, t.status, t.expiresAt),
    index().on(t.status, t.expiresAt),
    index().on(t.webhookNextAt),
  ],
);

export type WhatsappVerification = typeof whatsappVerifications.$inferSelect;
export type WhatsappVerificationSettings = typeof whatsappVerificationSettings.$inferSelect;

export type AiProvider = typeof aiProviders.$inferSelect;
export type AutoReplySettingsRow = typeof autoReplySettings.$inferSelect;
export type AutoReplyLogRow = typeof autoReplyLog.$inferSelect;
