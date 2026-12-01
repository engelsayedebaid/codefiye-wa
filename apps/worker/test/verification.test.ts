import { createDb, generateVerificationToken, hashVerificationToken, runMigrations, type Sql } from '@wa/db';
import { verificationTokenKey } from '@wa/provider';
import type { WaEvent } from '@wa/shared';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleInboundVerification } from '../src/verification';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('inbound verification (worker)', () => {
  let sql: Sql;
  let end: () => Promise<unknown>;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let sessionId: string;
  const key = verificationTokenKey(Buffer.alloc(32, 3));
  const log = pino({ level: 'silent' });
  const events: WaEvent[] = [];

  const publish = async (event: WaEvent) => {
    events.push(event);
    return undefined;
  };

  /** A pending request, with the token the user would have been shown. */
  const pending = async (opts: { phone?: string | null; ttlSec?: number; workspace?: string } = {}) => {
    const token = generateVerificationToken();
    const [row] = await sql<{ id: string }[]>`
      insert into whatsapp_verifications (workspace_id, token_hash, requested_phone_number, expires_at)
      values (${opts.workspace ?? workspaceId}, ${hashVerificationToken(key, token)}, ${opts.phone ?? null},
              now() + make_interval(secs => ${opts.ttlSec ?? 900}))
      returning id`;
    return { id: row!.id, token };
  };

  const run = (over: { text: string | null; from: string; isGroup?: boolean; messageId?: number; workspace?: string; session?: string }) =>
    handleInboundVerification({
      sql,
      sessionId: over.session ?? sessionId,
      workspaceId: over.workspace ?? workspaceId,
      messageId: over.messageId ?? 1,
      from: over.from,
      chatJid: over.from,
      text: over.text,
      isGroup: over.isGroup ?? false,
      encryptionKey: Buffer.alloc(32, 3),
      log,
      publish,
    });

  const row = async (id: string) =>
    (await sql<{ status: string; verified_phone_number: string | null; attempts: number; failure_reason: string | null; consumed_message_id: string | null }[]>`
      select status, verified_phone_number, attempts, failure_reason, consumed_message_id::text
      from whatsapp_verifications where id = ${id}`)[0]!;

  beforeAll(async () => {
    await runMigrations(url!);
    ({ sql, end } = createDb(url!, { max: 3 }));
    const [w] = await sql<{ id: string }[]>`insert into workspaces (name, plan_id) values ('verify-worker-test', 'pro') returning id`;
    workspaceId = w!.id;
    const [o] = await sql<{ id: string }[]>`insert into workspaces (name, plan_id) values ('verify-worker-test-other', 'pro') returning id`;
    otherWorkspaceId = o!.id;
    const [s] = await sql<{ id: string }[]>`
      insert into sessions (workspace_id, name, phone, status, desired_state)
      values (${workspaceId}, 'Receiver', '+201000000001', 'connected', 'running') returning id`;
    sessionId = s!.id;
    await sql`insert into whatsapp_verification_settings (workspace_id, receiver_session_id) values (${workspaceId}, ${sessionId})`;
  });

  afterAll(async () => {
    await sql`delete from workspaces where id in (${workspaceId}, ${otherWorkspaceId})`;
    await sql`delete from throttles where key like 'vf:%'`;
    await end();
  });

  it('verifies the sender of a message carrying the token', async () => {
    const req = await pending({ phone: '+201012345678' });
    events.length = 0;
    const handled = await run({ text: `VERIFY ${req.token}`, from: '201012345678@s.whatsapp.net', messageId: 11 });
    expect(handled).toBe(true);
    const r = await row(req.id);
    expect(r.status).toBe('verified');
    expect(r.verified_phone_number).toBe('+201012345678');
    expect(r.consumed_message_id).toBe('11');
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('whatsapp.verification.completed');
    expect((events[0]!.data as { phoneNumber: string }).phoneNumber).toBe('+201012345678');
  });

  it('is a no-op when the same message arrives twice', async () => {
    const req = await pending();
    events.length = 0;
    await run({ text: req.token, from: '201012345678@s.whatsapp.net', messageId: 12 });
    await run({ text: req.token, from: '201012345678@s.whatsapp.net', messageId: 12 });
    expect(events).toHaveLength(1);
    expect((await row(req.id)).status).toBe('verified');
  });

  it('does not consume a request when the number is not the one requested', async () => {
    const req = await pending({ phone: '+201012345678' });
    await run({ text: req.token, from: '201099999999@s.whatsapp.net', messageId: 13 });
    const after = await row(req.id);
    expect(after.status).toBe('pending');
    expect(after.attempts).toBe(1);
    expect(after.failure_reason).toBe('phone_mismatch');
    // The owner can still verify from the right number.
    await run({ text: req.token, from: '201012345678@s.whatsapp.net', messageId: 14 });
    expect((await row(req.id)).status).toBe('verified');
  });

  it('takes the number from the message when the client named none', async () => {
    const req = await pending();
    await run({ text: `please verify: ${req.token}`, from: '201055555555@s.whatsapp.net', messageId: 15 });
    expect((await row(req.id)).verified_phone_number).toBe('+201055555555');
  });

  it('ignores a token that belongs to another workspace', async () => {
    const req = await pending({ workspace: otherWorkspaceId });
    events.length = 0;
    await run({ text: req.token, from: '201012345678@s.whatsapp.net', messageId: 16 });
    expect((await row(req.id)).status).toBe('pending');
    expect(events).toHaveLength(0);
  });

  it('ignores groups and messages without a token', async () => {
    const req = await pending();
    expect(await run({ text: req.token, from: '120363000000000000@g.us', isGroup: true })).toBe(false);
    expect(await run({ text: 'hello there', from: '201012345678@s.whatsapp.net' })).toBe(false);
    expect((await row(req.id)).status).toBe('pending');
  });

  it('resolves a LID through the pairs the phone taught us', async () => {
    await sql`insert into contact_lids (session_id, lid, pn) values (${sessionId}, '777000111@lid', '201077700011@s.whatsapp.net')
      on conflict do nothing`;
    const req = await pending();
    await run({ text: req.token, from: '777000111@lid', messageId: 17 });
    const r = await row(req.id);
    expect(r.status).toBe('verified');
    expect(r.verified_phone_number).toBe('+201077700011');
  });

  it('never guesses a number it cannot resolve, and explains how to show it', async () => {
    const req = await pending();
    await run({ text: req.token, from: '888000222@lid', messageId: 18 });
    await run({ text: req.token, from: '888000222@lid', messageId: 19 });
    expect((await row(req.id)).status).toBe('pending');
    const replies = await sql<{ n: number }[]>`
      select count(*)::int as n from messages
      where session_id = ${sessionId} and direction = 'out' and content->>'sentFrom' = 'verification'`;
    // One explanation per chat per ten minutes, however many messages arrive.
    expect(replies[0]!.n).toBe(1);
  });

  it('says nothing about a token it does not know', async () => {
    const before = await sql<{ n: number }[]>`
      select count(*)::int as n from messages where session_id = ${sessionId} and content->>'sentFrom' = 'verification'`;
    expect(await run({ text: 'VERIFY CF-ZZZZZZZZZZ', from: '888000333@lid', messageId: 20 })).toBe(false);
    const after = await sql<{ n: number }[]>`
      select count(*)::int as n from messages where session_id = ${sessionId} and content->>'sentFrom' = 'verification'`;
    expect(after[0]!.n).toBe(before[0]!.n);
  });
});
