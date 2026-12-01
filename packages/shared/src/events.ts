import type { Presence } from './chats';
import type { MessageDirection, MessageStatus, MessageType, SessionStatus } from './constants';
import type { SyncLogEntry, SyncProgress } from './sync';

type Base<T extends string, D> = { type: T; workspaceId: string; sessionId: string; data: D };

/** Events published by workers on `wa_events`. Names follow the webhook event names (README §7). */
export type WaEvent =
  | Base<'session.status', { status: SessionStatus; phone: string | null; lastError: string | null }>
  | Base<'qrcode.updated', { qr: string }>
  | Base<'pairing.updated', { code: string }>
  /**
   * `chatJid`: the chat it belongs to (the sender in 1:1 chats, as WhatsApp addressed it — possibly a LID).
   * `chatName`: what the chat is called (a group's subject, a contact's saved/verified name), so a
   * notification can show it without the chat list loaded.
   */
  | Base<'messages.received', { id: number; from: string; type: MessageType; text: string | null; chatJid?: string; pushName?: string | null; chatName?: string | null }>
  /** `waMessageId` comes with `sent`: the page needs it to offer reply, react and edit without a reload. */
  | Base<'messages.update', { id: number; status: MessageStatus; error: string | null; waMessageId?: string }>
  /** A message that didn't arrive through `messages.received`: sent from the phone itself, or queued from the chats page. */
  | Base<'messages.created', { id: number; chatJid: string; direction: MessageDirection; type: MessageType; /** The Idempotency-Key it was sent with, if any. */ ref?: string | null }>
  /** A recipient answered a poll we sent; `selected` is their current choice (empty = withdrawn). */
  | Base<'poll.vote', { id: number; voter: string; selected: string[] }>
  /** A stored message changed in place: its sender edited it or deleted it for everyone, or we deleted it for us (`removed`). */
  | Base<'message.changed', { id: number; chatJid: string; change: 'edited' | 'revoked' | 'removed' }>
  /** What a contact is doing (online, typing…), for chats someone is watching. `lastSeen` in epoch seconds when shared. */
  | Base<'presence.update', { chatJid: string; jid: string; presence: Presence; lastSeen: number | null }>
  /** A chat was read: on the phone, or from another dashboard tab. */
  | Base<'chat.read', { chatJid: string }>
  /** Past messages arrived from the phone (sync): `added` new ones, for one chat or (null) several. */
  | Base<'chats.synced', { chatJid: string | null; added: number; /** Group messages whose sender a sync filled in. */ repaired?: number }>
  /** A conversation sync job moved (status, counters, the conversation in progress). */
  | Base<'sync.progress', SyncProgress>
  /** One line of a sync job's log. */
  | Base<'sync.log', SyncLogEntry & { jobId: string }>
  /**
   * A user sent the verification token from their own WhatsApp: the number is the sender's, as
   * WhatsApp reported it. The dashboard refreshes on this; clients poll the status endpoint.
   */
  | Base<'whatsapp.verification.completed', { verificationId: string; phoneNumber: string; verifiedAt: string }>;

export type WaEventType = WaEvent['type'];

/** Messages sent by the API on `wa_control`. */
export type ControlMessage =
  | { type: 'session.changed'; sessionId: string }
  | { type: 'message.queued'; sessionId: string }
  /** A sync job was started, paused, resumed, cancelled or retried. */
  | { type: 'sync.changed'; sessionId: string }
  /**
   * A worker RPC call relayed through Postgres: the API could not reach the owning worker's URL (it
   * runs on another network, e.g. a dev API with the session on Railway). The owner answers on `wa_rpc`.
   */
  | { type: 'rpc'; sessionId: string; requestId: string; action: string; body: unknown };

/** Payload of `wa_rpc`: the outcome of one relayed call, in the shape the worker's HTTP RPC would answer. */
export type RpcResult = { requestId: string } & ({ ok: true; data: unknown } | { ok: false; status: number; code: string; message: string });
