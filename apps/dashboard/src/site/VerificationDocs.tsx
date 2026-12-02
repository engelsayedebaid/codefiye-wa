import {
  ArrowUpRight,
  Ban,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Clock,
  KeyRound,
  Layers,
  LifeBuoy,
  Lightbulb,
  Link2,
  Lock,
  Mail,
  MessageCircle,
  Repeat,
  Send,
  Server,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Timer,
  Zap,
} from '../icons';
import { type ReactNode, useState } from 'react';
import { sessionHint } from '../api';
import { BRAND } from '../brand';
import { useI18n } from '../i18n';
import { Link } from '../router';
import { buttonClass, CopyField, cx, delay, flip } from '../ui';
import { CodeBlock, CODE_LANGS, type CodeLang, LangTabs, Rich } from './doc-kit';
import { Arrow, SiteFooter, SiteHeader } from './SiteChrome';
import { useActiveSection } from './TocNav';

const origin = typeof window !== 'undefined' ? window.location.origin : 'https://api.example.com';
const START_URL = `${origin}/api/v1/verification/whatsapp/start`;

const START_RESPONSE = `{
  "success": true,
  "data": {
    "verificationId": "5d3f1c8e-2a74-4b6f-9d0e-71c0a4b13f22",
    "status": "pending",
    "token": "CF-83K9X2AB1C",
    "whatsappUrl": "https://wa.me/201022448868?text=VERIFY%20CF-83K9X2AB1C",
    "message": "VERIFY CF-83K9X2AB1C",
    "expiresAt": "2026-12-01T12:15:00.000Z"
  }
}`;

const STATUS_RESPONSE = `{
  "success": true,
  "data": {
    "verificationId": "5d3f1c8e-2a74-4b6f-9d0e-71c0a4b13f22",
    "status": "verified",
    "requestedPhoneNumber": "+201012345678",
    "phoneNumber": "+201012345678",
    "metadata": { "orderId": "1042" },
    "failureReason": null,
    "createdAt": "2026-12-01T12:00:00.000Z",
    "expiresAt": "2026-12-01T12:15:00.000Z",
    "verifiedAt": "2026-12-01T12:02:41.000Z"
  }
}`;

const WEBHOOK_PAYLOAD = `{
  "event": "whatsapp.verification.verified",
  "workspaceId": "b1f0c6a3-8a52-4c39-9e71-6f3a2d9c4e10",
  "verificationId": "5d3f1c8e-2a74-4b6f-9d0e-71c0a4b13f22",
  "status": "verified",
  "phoneNumber": "+201012345678",
  "requestedPhoneNumber": "+201012345678",
  "metadata": { "orderId": "1042" },
  "createdAt": "2026-12-01T12:00:00.000Z",
  "expiresAt": "2026-12-01T12:15:00.000Z",
  "verifiedAt": "2026-12-01T12:02:41.000Z",
  "sentAt": "2026-12-01T12:02:42.103Z"
}`;

function getExample(lang: CodeLang): string {
  switch (lang) {
    case 'nodejs':
      return `const BASE = '${origin}';
const KEY = process.env.WA_API_KEY; // was_…

// 1. Start: returns the id and a ready wa.me link
const res = await fetch(\`\${BASE}/api/v1/verification/whatsapp/start\`, {
  method: 'POST',
  headers: {
    Authorization: \`Bearer \${KEY}\`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    phoneNumber: '+201012345678', // optional
    metadata: { orderId: '1042' },
  }),
});
const { data } = await res.json();

// Show data.whatsappUrl to the customer (the message is pre-filled)
sendToCustomer(data.whatsappUrl);

// 2. Poll until the status is final
for (let i = 0; i < 60; i++) {
  const poll = await fetch(
    \`\${BASE}/api/v1/verification/whatsapp/status/\${data.verificationId}\`,
    { headers: { Authorization: \`Bearer \${KEY}\` } },
  );
  const { data: v } = await poll.json();
  if (v.status !== 'pending') {
    console.log(v.status, v.phoneNumber); // "verified" "+201012345678"
    break;
  }
  await new Promise((r) => setTimeout(r, 3000));
}`;

    case 'php':
      return `<?php
$base = '${origin}';
$key  = getenv('WA_API_KEY'); // was_…

$ch = curl_init("$base/api/v1/verification/whatsapp/start");
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => [
        "Authorization: Bearer $key",
        'Content-Type: application/json',
    ],
    CURLOPT_POSTFIELDS => json_encode([
        'phoneNumber' => '+201012345678', // optional
        'metadata' => ['orderId' => '1042'],
    ]),
]);
$data = json_decode(curl_exec($ch), true)['data'];

// Show $data['whatsappUrl'] to the customer, then poll:
do {
    sleep(3);
    $ch = curl_init("$base/api/v1/verification/whatsapp/status/{$data['verificationId']}");
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER => ["Authorization: Bearer $key"],
    ]);
    $v = json_decode(curl_exec($ch), true)['data'];
} while ($v['status'] === 'pending');

echo $v['status'] . ' ' . $v['phoneNumber'];`;

    case 'python':
      return `import os, time, requests

base = "${origin}"
key = os.environ["WA_API_KEY"]  # was_...
headers = {"Authorization": f"Bearer {key}"}

res = requests.post(
    f"{base}/api/v1/verification/whatsapp/start",
    headers=headers,
    json={"phoneNumber": "+201012345678", "metadata": {"orderId": "1042"}},
)
data = res.json()["data"]

# Show data["whatsappUrl"] to the customer, then poll:
while True:
    time.sleep(3)
    v = requests.get(
        f"{base}/api/v1/verification/whatsapp/status/{data['verificationId']}",
        headers=headers,
    ).json()["data"]
    if v["status"] != "pending":
        print(v["status"], v["phoneNumber"])  # verified +201012345678
        break`;

    case 'flutter':
      return `import 'dart:convert';
import 'package:http/http.dart' as http;

const base = '${origin}';
const key = 'was_YOUR_API_KEY';

Future<Map<String, dynamic>> start() async {
  final res = await http.post(
    Uri.parse('$base/api/v1/verification/whatsapp/start'),
    headers: {'Authorization': 'Bearer $key', 'Content-Type': 'application/json'},
    body: jsonEncode({
      'phoneNumber': '+201012345678', // optional
      'metadata': {'orderId': '1042'},
    }),
  );
  return jsonDecode(res.body)['data'];
}

Future<Map<String, dynamic>> status(String id) async {
  final res = await http.get(
    Uri.parse('$base/api/v1/verification/whatsapp/status/$id'),
    headers: {'Authorization': 'Bearer $key'},
  );
  return jsonDecode(res.body)['data'];
}

// Show data['whatsappUrl'] to the customer, then poll status()
// every 3 seconds until it is no longer 'pending'.`;

    case 'curl':
      return `# 1. Start
curl -X POST ${origin}/api/v1/verification/whatsapp/start \\
  -H "Authorization: Bearer was_YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "phoneNumber": "+201012345678",
    "metadata": { "orderId": "1042" }
  }'

# 2. Read the status with the verificationId from the response
curl ${origin}/api/v1/verification/whatsapp/status/VERIFICATION_ID \\
  -H "Authorization: Bearer was_YOUR_API_KEY"`;
  }
}

const NODE_SIGNATURE = `import crypto from 'node:crypto';
import express from 'express';

const app = express();
const SECRET = process.env.WA_WEBHOOK_SECRET; // whsec_…

// Raw body: re-serialising req.body would change the bytes and break the signature.
app.post('/webhooks/wa', express.raw({ type: 'application/json' }), (req, res) => {
  const timestamp = req.get('x-wa-timestamp') ?? '';
  const signature = req.get('x-wa-signature') ?? '';
  const body = req.body.toString('utf8');

  const expected = 'sha256=' + crypto
    .createHmac('sha256', SECRET)
    .update(\`\${timestamp}.\${body}\`)
    .digest('hex');

  const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) < 300;
  const same =
    signature.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));

  if (!fresh || !same) return res.status(401).send('bad signature');

  const event = JSON.parse(body);
  if (event.event === 'whatsapp.verification.verified') {
    // event.phoneNumber is the verified number
  }
  res.sendStatus(200);
});`;

const PHP_SIGNATURE = `<?php
$secret    = getenv('WA_WEBHOOK_SECRET'); // whsec_…
$body      = file_get_contents('php://input');
$timestamp = $_SERVER['HTTP_X_WA_TIMESTAMP'] ?? '';
$signature = $_SERVER['HTTP_X_WA_SIGNATURE'] ?? '';

$expected = 'sha256=' . hash_hmac('sha256', $timestamp . '.' . $body, $secret);
$fresh    = abs(time() - (int) $timestamp) < 300;

if (! $fresh || ! hash_equals($expected, $signature)) {
    http_response_code(401);
    exit;
}

$event = json_decode($body, true);
if (($event['event'] ?? '') === 'whatsapp.verification.verified') {
    // $event['phoneNumber'] is the verified number
}
http_response_code(200);`;

const PYTHON_SIGNATURE = `import hashlib, hmac, os, time
from flask import Flask, request, abort

app = Flask(__name__)
SECRET = os.environ["WA_WEBHOOK_SECRET"].encode()  # whsec_…

@app.post("/webhooks/wa")
def wa_webhook():
    body = request.get_data()  # raw bytes, not request.json
    timestamp = request.headers.get("X-WA-Timestamp", "")
    signature = request.headers.get("X-WA-Signature", "")

    expected = "sha256=" + hmac.new(
        SECRET, f"{timestamp}.".encode() + body, hashlib.sha256
    ).hexdigest()

    fresh = abs(time.time() - int(timestamp or 0)) <= 300
    if not fresh or not hmac.compare_digest(expected, signature):
        abort(401)

    event = request.get_json()
    # event["phoneNumber"] is the verified number
    return "", 200`;

const SIG_LANGS: { id: CodeLang; label: string }[] = [
  { id: 'nodejs', label: 'Node.js' },
  { id: 'php', label: 'PHP' },
  { id: 'python', label: 'Python' },
];

function getSignature(lang: CodeLang): string {
  if (lang === 'php') return PHP_SIGNATURE;
  if (lang === 'python') return PYTHON_SIGNATURE;
  return NODE_SIGNATURE;
}

const METHOD_TINT: Record<string, string> = {
  POST: 'bg-good/12 text-good',
  GET: 'bg-info/12 text-info',
  PATCH: 'bg-warning/12 text-warning',
};

function Head({ kicker, title, lead, center }: { kicker: string; title: string; lead?: string; center?: boolean }) {
  return (
    <div className={center ? 'mx-auto max-w-3xl text-center' : 'max-w-3xl'}>
      <p className="vx-eyebrow">{kicker}</p>
      <h2 className="mt-5 text-[clamp(1.9rem,3.6vw,2.9rem)] leading-[1.06] font-extrabold text-balance text-ink">{title}</h2>
      {lead && (
        <p className={cx('mt-4 max-w-2xl text-base leading-relaxed text-muted', center && 'mx-auto')}>
          <Rich text={lead} />
        </p>
      )}
    </div>
  );
}

function SubHead({ title, lead }: { title: string; lead?: string }) {
  return (
    <div className="max-w-2xl">
      <h3 className="text-xl font-semibold text-ink sm:text-2xl">{title}</h3>
      {lead && (
        <p className="mt-2 text-sm leading-relaxed text-muted">
          <Rich text={lead} />
        </p>
      )}
    </div>
  );
}

function Fold({
  title,
  lead,
  children,
  open,
  variant = 'paper',
}: {
  title: ReactNode;
  lead?: string;
  children: ReactNode;
  open?: boolean;
  variant?: 'paper' | 'ink';
}) {
  return (
    <details
      className={cx(
        'group overflow-hidden',
        variant === 'paper' ? 'site-card' : 'rounded-[1.75rem] border border-line bg-card/30',
      )}
      open={open}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 text-sm font-semibold sm:px-6 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">{title}</span>
        <ChevronDown className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180" />
      </summary>
      <div className="border-t border-line px-5 py-5 sm:px-6">
        {lead && (
          <p className="mb-4 text-sm leading-relaxed text-muted">
            <Rich text={lead} />
          </p>
        )}
        {children}
      </div>
    </details>
  );
}

function Journey() {
  const { t } = useI18n();
  const j = t.verificationDocs.heroCard;

  const connector = (key: string) => (
    <li key={key} aria-hidden className="ms-[1.1rem] my-1.5 h-5 w-px bg-linear-to-b from-line-strong to-brand/50" />
  );

  return (
    <div className="relative">
      <div aria-hidden className="absolute -inset-8 -z-10 rounded-[3rem] bg-brand/[0.08] blur-3xl" />
      <div className="rounded-[2.2rem] border border-line bg-card/40 p-2 shadow-[0_60px_120px_-60px_rgb(0_0_0/0.9)] backdrop-blur-sm">
        <div className="rounded-[1.75rem] bg-bg p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <p className="text-[10px] font-semibold tracking-[0.2em] text-faint uppercase">{j.title}</p>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-good/30 bg-good/10 px-2.5 py-1 text-[10px] font-semibold text-good">
              <span className="size-1.5 rounded-full bg-good shadow-[0_0_0_3px_rgb(52_211_153/0.14)]" />
              {j.live}
            </span>
          </div>

          <ol className="mt-5">
            <li className="flex gap-3.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line bg-raised text-brand">
                <MessageCircle className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-ink">{j.customerTitle}</p>
                  <span className="text-[10px] font-medium text-faint">{j.customerRole}</span>
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">{j.customerText}</p>
                <div className="mt-2.5 flex max-w-[17rem] items-center gap-2 rounded-xl rounded-ss-sm border border-brand/25 bg-brand/[0.07] px-3 py-2">
                  <span className="truncate font-mono text-[11px] font-semibold text-brand" dir="ltr">
                    {j.bubble}
                  </span>
                  <span className="ms-auto shrink-0 text-[9px] text-faint">{j.time}</span>
                </div>
              </div>
            </li>
            {connector('c1')}
            <li className="flex gap-3.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-brand/30 bg-brand/10 text-brand">
                <ShieldCheck className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-ink">{j.platformTitle}</p>
                  <span className="text-[10px] font-medium text-faint">{j.platformRole}</span>
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">{j.platformText}</p>
                <span className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-good/10 px-2.5 py-1 text-[10px] font-semibold text-good">
                  <CheckCircle2 className="size-3" />
                  {j.platformStatus}
                </span>
              </div>
            </li>
            {connector('c2')}
            <li className="flex gap-3.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line bg-raised text-brand">
                <Server className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-ink">{j.serverTitle}</p>
                  <span className="text-[10px] font-medium text-faint">{j.serverRole}</span>
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">{j.serverText}</p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <code className="rounded-lg bg-raised px-2.5 py-1 font-mono text-[10px] text-ink-2" dir="ltr">
                    {j.serverRequest}
                  </code>
                  <span className="rounded-full border border-good/25 bg-good/10 px-2 py-0.5 font-mono text-[9px] font-semibold text-good" dir="ltr">
                    {j.serverStatus}
                  </span>
                </div>
              </div>
            </li>
          </ol>

          <p className="mt-5 flex items-center gap-2 rounded-xl border border-dashed border-line px-3 py-2.5 text-[11px] text-muted">
            <Ban className="size-3.5 shrink-0 text-brand" />
            {j.noOutbound}
          </p>
        </div>
      </div>
    </div>
  );
}

export function VerificationGuidePage() {
  const { t } = useI18n();
  const d = t.verificationDocs;
  const signedIn = sessionHint.get();
  const [codeLang, setCodeLang] = useState<CodeLang>('nodejs');
  const [sigLang, setSigLang] = useState<CodeLang>('nodejs');
  const langLabel = CODE_LANGS.find((l) => l.id === codeLang)!.label;
  const sigLabel = SIG_LANGS.find((l) => l.id === sigLang)!.label;

  const toc = [
    { id: 'flow', label: d.nav.flow },
    { id: 'quickstart', label: d.nav.quickstart },
    { id: 'webhook', label: d.nav.webhook },
    { id: 'security', label: d.nav.security },
    { id: 'reference', label: d.nav.reference },
    { id: 'faq', label: d.nav.faq },
  ];
  const active = useActiveSection(toc.map((item) => item.id));

  const primaryHref = signedIn ? '/verification' : '/register';
  const primaryLabel = signedIn ? d.ctaDashboard : d.ctaStart;

  const webhookIcons = [Link2, Lock, Send, Timer];
  const securityIcons = [MessageCircle, Lock, Zap, Layers, Timer, Ban];

  return (
    <div className="studio-site vx-page min-h-svh overflow-x-clip bg-bg text-ink">
      <SiteHeader />
      <main id="main">
        {/* Hero */}
        <header className="relative isolate overflow-hidden border-b border-line">
          <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
            <div className="absolute -top-48 start-1/2 size-[44rem] -translate-x-1/2 rounded-full bg-brand/[0.12] blur-[130px]" />
            <div className="site-grid absolute inset-0 opacity-40" />
          </div>

          <div className="mx-auto grid max-w-7xl items-center gap-14 px-4 pt-12 pb-14 sm:px-6 lg:grid-cols-[minmax(0,1.02fr)_minmax(0,410px)] lg:gap-16 lg:px-8 lg:pt-16">
            <div>
              <p className="animate-fade-up flex flex-wrap items-center gap-2 text-sm text-muted">
                <BookOpen className="size-4" />
                <Link href="/guide" className="hover:text-ink">
                  {d.crumb}
                </Link>
                <ChevronRight className={cx('size-3.5 text-faint', flip)} />
                <span className="font-medium text-ink-2">{d.crumbPage}</span>
              </p>

              <div className="animate-fade-up mt-6 flex flex-wrap items-center gap-2" style={delay(40)}>
                <span className="inline-flex items-center gap-2 rounded-full border border-brand/30 bg-brand/10 px-3 py-1.5 text-xs font-semibold text-brand">
                  <Sparkles className="size-3.5" />
                  {d.kicker}
                </span>
                <span className="inline-flex items-center gap-2 rounded-full border border-line bg-card/50 px-3 py-1.5 text-xs font-medium text-muted">
                  <Ban className="size-3.5 text-brand" />
                  {d.kickerAccent}
                </span>
              </div>

              <h1
                className="animate-fade-up mt-6 max-w-[19ch] text-[clamp(2.4rem,5vw,4.1rem)] leading-[1.02] font-extrabold tracking-[-0.045em] text-balance text-ink"
                style={delay(80)}
              >
                <span className="block">{d.titleLead}</span>
                <span className="mt-2 block text-brand">{d.titleAccent}</span>
              </h1>

              <p className="animate-fade-up mt-5 max-w-xl text-lg leading-relaxed text-muted" style={delay(120)}>
                {d.subtitle}
              </p>

              <ul className="animate-fade-up mt-5 flex flex-wrap gap-2" style={delay(160)}>
                {d.chips.map((chip) => (
                  <li
                    key={chip}
                    className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card/50 px-3 py-1.5 text-xs font-medium text-ink-2"
                  >
                    <CircleCheck className="size-3.5 text-brand" />
                    {chip}
                  </li>
                ))}
              </ul>

              <div className="animate-fade-up mt-8 flex flex-wrap items-center gap-3" style={delay(200)}>
                <Link href={primaryHref} className={buttonClass('brand', 'lg', 'rounded-full px-5')}>
                  {primaryLabel} <Arrow />
                </Link>
                <a href="#quickstart" className={buttonClass('outline', 'lg', 'rounded-full')}>
                  <CircleCheck className="size-4 text-brand" />
                  {d.ctaSteps}
                </a>
                <Link href="/guide" className="inline-flex items-center gap-1.5 px-1 text-sm font-medium text-muted transition-colors hover:text-ink">
                  <BookOpen className="size-4" />
                  {d.ctaOtp}
                </Link>
              </div>

              <p className="animate-fade-up mt-3 text-xs leading-relaxed text-faint" style={delay(220)}>
                {d.trust}
              </p>

              <div className="animate-fade-up mt-8 max-w-2xl" style={delay(240)}>
                <p className="mb-2 text-[11px] font-semibold tracking-[0.16em] text-faint uppercase">{d.endpointLabel}</p>
                <CopyField value={`POST ${START_URL}`} />
              </div>
            </div>

            <div className="animate-fade-up" style={delay(180)}>
              <Journey />
            </div>
          </div>

          <div className="mx-auto max-w-7xl px-4 pb-10 sm:px-6 lg:px-8">
            <dl className="grid grid-cols-3 gap-4 border-t border-line pt-6 sm:gap-8">
              {d.stats.map((s) => (
                <div key={s.label} className="min-w-0">
                  <dt className="sr-only">{s.label}</dt>
                  <dd>
                    <span className="block text-2xl font-bold text-ink tabular-nums sm:text-3xl" dir="ltr">
                      {s.value}
                    </span>
                    <span className="mt-1 block text-[11px] leading-snug text-faint sm:text-xs">{s.label}</span>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </header>

        {/* In-page navigation */}
        <div className="sticky top-[4.25rem] z-30 border-b border-line bg-bg/85 backdrop-blur-md lg:top-[4.75rem]">
          <div className="mx-auto flex max-w-7xl items-center gap-2 px-4 py-2.5 sm:px-6 lg:px-8">
            <nav aria-label={d.tocTitle} className="flex flex-1 items-center gap-0.5 overflow-x-auto">
              {toc.map((item, i) => {
                const on = active === item.id;
                return (
                  <a
                    key={item.id}
                    href={`#${item.id}`}
                    aria-current={on ? 'location' : undefined}
                    className={cx(
                      'inline-flex shrink-0 items-center gap-2 rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors',
                      on ? 'bg-brand/12 text-ink' : 'text-muted hover:bg-raised hover:text-ink',
                    )}
                  >
                    <span className={cx('font-mono text-[10px] font-semibold', on ? 'text-brand' : 'text-faint')}>{String(i + 1).padStart(2, '0')}</span>
                    {item.label}
                  </a>
                );
              })}
            </nav>
            <Link href={primaryHref} className={buttonClass('brand', 'sm', 'hidden shrink-0 rounded-full px-4 sm:inline-flex')}>
              {primaryLabel}
            </Link>
          </div>
        </div>

        {/* The idea */}
        <section id="flow" className="scroll-mt-36">
          <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
            <Head kicker={d.flow.kicker} title={d.flow.title} lead={d.flow.lead} />

            <ol className="mt-10 grid gap-px overflow-hidden rounded-3xl border border-line bg-line md:grid-cols-3">
              {d.flow.steps.map((s, i) => (
                <li key={s.title} className="relative overflow-hidden bg-bg p-6 transition-colors hover:bg-card sm:p-8">
                  <span aria-hidden className="vx-ghost">
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <p className="text-[11px] font-semibold tracking-[0.16em] text-brand uppercase">{s.actor}</p>
                  <h3 className="mt-2 text-xl font-semibold text-ink">{s.title}</h3>
                  <p className="mt-2 max-w-[34ch] text-sm leading-relaxed text-muted">
                    <Rich text={s.text} />
                  </p>
                </li>
              ))}
            </ol>

            <p className="mt-5 flex items-start gap-2.5 rounded-2xl border border-brand/25 bg-brand/[0.05] px-4 py-3.5 text-sm leading-relaxed text-ink-2">
              <Lightbulb className="mt-0.5 size-4 shrink-0 text-brand" />
              <span>
                <Rich text={d.flow.note} />
              </span>
            </p>

            <div className="mt-14">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h3 className="text-xl font-semibold text-ink sm:text-2xl">{d.flow.compare.title}</h3>
                <p className="max-w-md text-sm leading-relaxed text-muted">{d.flow.compare.lead}</p>
              </div>

              <div className="mt-5 grid items-stretch gap-3 lg:grid-cols-[1fr_auto_1fr]">
                <div className="rounded-3xl border border-line bg-card/20 p-5 sm:p-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-ink-2">{d.flow.compare.oldTitle}</p>
                    <span className="rounded-full bg-raised px-2.5 py-1 text-[10px] font-medium text-faint">{d.flow.compare.oldTag}</span>
                  </div>
                  <ul className="mt-4 space-y-2.5">
                    {d.flow.compare.oldPoints.map((point) => (
                      <li key={point} className="flex items-start gap-2.5 text-sm leading-relaxed text-muted">
                        <span className="mt-2 size-1.5 shrink-0 rounded-full bg-faint" />
                        {point}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="hidden items-center justify-center lg:flex">
                  <span className="grid size-10 place-items-center rounded-full border border-line bg-card text-brand">
                    <Arrow className="size-4" />
                  </span>
                </div>

                <div className="relative overflow-hidden rounded-3xl border border-brand/30 bg-brand/[0.06] p-5 sm:p-6">
                  <div aria-hidden className="absolute -end-12 -top-12 size-36 rounded-full bg-brand/10 blur-2xl" />
                  <div className="relative flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-ink">{d.flow.compare.newTitle}</p>
                    <span className="rounded-full bg-brand px-2.5 py-1 text-[10px] font-bold text-on-brand">{d.flow.compare.newTag}</span>
                  </div>
                  <ul className="relative mt-4 space-y-2.5">
                    {d.flow.compare.newPoints.map((point) => (
                      <li key={point} className="flex items-start gap-2.5 text-sm leading-relaxed text-ink-2">
                        <CircleCheck className="mt-0.5 size-4 shrink-0 text-brand" />
                        {point}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Quickstart */}
        <section id="quickstart" className="vx-paper scroll-mt-36 border-y border-line">
          <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
            <Head kicker={d.quick.kicker} title={d.quick.title} lead={d.quick.lead} />

            <ol className="mt-10 grid gap-4 md:grid-cols-3">
              {d.quick.steps.map((s, i) => (
                <li key={s.label} className="flex flex-col rounded-3xl border border-line bg-card p-6 shadow-[0_26px_50px_-46px_rgb(10_42_29/0.55)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="grid size-9 place-items-center rounded-full bg-ink font-mono text-xs font-bold text-bg">{String(i + 1).padStart(2, '0')}</span>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-raised px-2.5 py-1 text-[10px] font-medium text-muted">
                      <Clock className="size-3" />
                      {s.time}
                    </span>
                  </div>
                  <h3 className="mt-5 text-lg font-semibold text-ink">{s.label}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted">
                    <Rich text={s.lead} />
                  </p>
                  <p className="mt-auto flex items-start gap-2 border-t border-line pt-4 text-xs leading-relaxed text-ink-2">
                    <CircleCheck className="mt-0.5 size-4 shrink-0 text-brand" />
                    <span>
                      <Rich text={s.success} />
                    </span>
                  </p>
                </li>
              ))}
            </ol>

            <div className="mt-12 grid gap-8 lg:grid-cols-[minmax(0,1.06fr)_minmax(0,0.94fr)] lg:gap-10">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-lg font-semibold text-ink">{d.quick.requestTitle}</h3>
                  <LangTabs value={codeLang} onChange={setCodeLang} />
                </div>
                <CodeBlock title={d.quick.codeTitle(langLabel)} code={getExample(codeLang)} />

                <div className="mt-10">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-lg font-semibold text-ink">{d.quick.resultTitle}</h3>
                    <span className="text-xs font-semibold text-muted">
                      <Rich text={d.quick.responseLabel} />
                    </span>
                  </div>
                  <CodeBlock title="application/json" code={START_RESPONSE} />
                </div>

                <p className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-muted">
                  <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-brand" />
                  <span>
                    <Rich text={d.quick.tip} />
                  </span>
                </p>
              </div>

              <div className="min-w-0">
                <div className="overflow-hidden rounded-3xl border border-line bg-card">
                  <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
                    <p className="text-xs font-semibold text-ink">{d.quick.linkTitle}</p>
                    <span className="font-mono text-[10px] text-faint" dir="ltr">
                      wa.me
                    </span>
                  </div>
                  <div className="bg-[#e7f0e6] p-4">
                    <div className="mx-auto max-w-xs">
                      <div className="flex items-center gap-2.5">
                        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[#128c7e] text-white">
                          <MessageCircle className="size-4" />
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-[#16382b]">{d.heroCard.customerRole} · WhatsApp</p>
                          <p className="text-[10px] text-[#5c7268]">{d.quick.openHint}</p>
                        </div>
                      </div>
                      <div className="mt-3 rounded-xl rounded-ss-sm bg-white px-3 py-2.5 shadow-sm">
                        <p className="font-mono text-[11px] font-semibold text-[#0b3d29]" dir="ltr">
                          {d.heroCard.bubble}
                        </p>
                        <p className="mt-1 flex items-center justify-end gap-1 text-[9px] text-[#7d948a]">
                          {d.heroCard.time}
                          <CheckCircle2 className="size-2.5 text-[#128c7e]" />
                        </p>
                      </div>
                      <div className="mt-2.5 flex items-center justify-between gap-2 rounded-full bg-[#128c7e] px-3 py-2 text-[11px] font-semibold text-white">
                        <span className="truncate">{d.quick.openHint}</span>
                        <Send className="size-3.5 shrink-0" />
                      </div>
                    </div>
                  </div>
                  <p className="px-4 py-3 text-[11px] leading-relaxed text-muted">
                    <Rich text={d.quick.linkNote} />
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Webhook */}
        <section id="webhook" className="scroll-mt-36 border-b border-line bg-surface/40">
          <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
            <Head kicker={d.webhook.kicker} title={d.webhook.title} lead={d.webhook.lead} />

            <div className="mt-9 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {d.webhook.cards.map((card, i) => {
                const Icon = webhookIcons[i]!;
                return (
                  <div key={card.title} className="rounded-2xl border border-line bg-card/30 p-5">
                    <span className="grid size-9 place-items-center rounded-xl border border-line bg-raised text-brand">
                      <Icon className="size-4" />
                    </span>
                    <h3 className="mt-4 text-sm font-semibold text-ink">{card.title}</h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-muted">
                      <Rich text={card.text} />
                    </p>
                  </div>
                );
              })}
            </div>

            <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl border border-brand/25 bg-brand/[0.05] px-4 py-3 text-xs leading-relaxed text-ink-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-brand">
                <Zap className="size-3.5" />
                {d.webhook.eventTitle}
              </span>
              <span className="min-w-0 flex-1">
                <Rich text={d.webhook.eventText} />
              </span>
            </p>

            <div className="mt-14 grid gap-10 lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1.18fr)] lg:gap-12">
              <div>
                <ol className="space-y-4">
                  {d.webhook.steps.map((step, i) => (
                    <li key={step} className="flex gap-3.5">
                      <span className="grid size-7 shrink-0 place-items-center rounded-full border border-line bg-card font-mono text-[11px] font-bold text-brand">
                        {i + 1}
                      </span>
                      <p className="pt-1 text-sm leading-relaxed text-ink-2">
                        <Rich text={step} />
                      </p>
                    </li>
                  ))}
                </ol>

                <div className="mt-6 rounded-2xl border border-line bg-bg p-4">
                  <p className="text-[10px] font-semibold tracking-[0.16em] text-faint uppercase">Endpoint</p>
                  <code className="mt-2 block font-mono text-xs break-all text-brand" dir="ltr">
                    POST https://your-server.com/webhooks/wa
                  </code>
                </div>
              </div>

              <div className="min-w-0 rounded-3xl border border-line bg-card/20 p-5 sm:p-6">
                <SubHead title={d.payload.title} lead={d.payload.lead} />
                <p className="mt-6 text-xs font-semibold text-muted">{d.payload.headersTitle}</p>
                <dl className="mt-2 grid gap-1.5 sm:grid-cols-2">
                  {d.payload.headers.map((header) => (
                    <div
                      key={header.name}
                      className="flex items-center justify-between gap-2 rounded-lg border border-line bg-bg/60 px-2.5 py-1.5"
                    >
                      <dt className="truncate font-mono text-[10px] font-semibold text-ink-2" dir="ltr">
                        {header.name}
                      </dt>
                      <dd className="truncate font-mono text-[10px] text-faint" dir="ltr">
                        {header.value}
                      </dd>
                    </div>
                  ))}
                </dl>
                <CodeBlock title="application/json" code={WEBHOOK_PAYLOAD} />
                <p className="mt-3 text-xs leading-relaxed text-muted">
                  <Rich text={d.payload.note} />
                </p>
                <p className="mt-1.5 text-xs leading-relaxed text-faint">
                  <Rich text={d.payload.testNote} />
                </p>
              </div>
            </div>

            <div className="mt-16">
              <SubHead title={d.signature.title} lead={d.signature.lead} />
              <p className="mt-4 flex items-start gap-3 rounded-2xl border border-warning/40 bg-warning/[0.06] px-4 py-3.5 text-sm leading-relaxed text-ink-2">
                <Lock className="mt-0.5 size-4 shrink-0 text-warning" />
                <span>
                  <Rich text={d.signature.warning} />
                </span>
              </p>

              <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1.18fr)] lg:gap-12">
                <ol className="space-y-3">
                  {d.signature.steps.map((step, i) => (
                    <li key={step} className="flex gap-3 text-sm leading-relaxed text-ink-2">
                      <span className="grid size-6 shrink-0 place-items-center rounded-full border border-line bg-card font-mono text-[10px] font-bold text-brand">
                        {i + 1}
                      </span>
                      <span className="pt-0.5">
                        <Rich text={step} />
                      </span>
                    </li>
                  ))}
                </ol>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs font-semibold text-muted">{d.signature.samplesTitle}</p>
                    <LangTabs value={sigLang} onChange={setSigLang} langs={SIG_LANGS} />
                  </div>
                  <CodeBlock title={sigLabel} code={getSignature(sigLang)} />
                </div>
              </div>
            </div>

            <div className="mt-14 rounded-3xl border border-line bg-card/25 p-6 sm:p-8">
              <SubHead title={d.retries.title} lead={d.retries.lead} />
              <ol className="mt-6 flex flex-wrap gap-2">
                {d.retries.rows.map((row) => (
                  <li key={row.attempt} className="inline-flex items-center gap-2 rounded-full border border-line bg-bg px-3 py-1.5 text-[11px]">
                    <span className="font-mono font-bold text-brand">{row.attempt}</span>
                    <span className="text-muted">{row.when}</span>
                  </li>
                ))}
              </ol>
              <p className="mt-4 flex items-start gap-2.5 text-xs leading-relaxed text-faint">
                <Repeat className="mt-0.5 size-3.5 shrink-0 text-brand" />
                <span>
                  <Rich text={d.retries.giveUp} /> <Rich text={d.retries.testNote} />
                </span>
              </p>
            </div>
          </div>
        </section>

        {/* Security */}
        <section id="security" className="scroll-mt-36">
          <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
            <Head kicker={d.security.kicker} title={d.security.title} lead={d.security.lead} />

            <ul className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {d.security.items.map((item, i) => {
                const Icon = securityIcons[i]!;
                return (
                  <li key={item.title} className="rounded-2xl border border-line bg-card/25 p-5">
                    <span className="grid size-9 place-items-center rounded-xl border border-line bg-raised text-brand">
                      <Icon className="size-4" />
                    </span>
                    <h3 className="mt-4 text-sm font-semibold text-ink">{item.title}</h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-muted">
                      <Rich text={item.text} />
                    </p>
                  </li>
                );
              })}
            </ul>

            <div className="mt-8">
              <Fold title={d.security.limitsTitle} variant="ink">
                <p className="mb-4 text-sm leading-relaxed text-muted">
                  <Rich text={d.security.limitsText} />
                </p>
                <div className="table-stack overflow-hidden rounded-xl border border-line">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line bg-surface/60 text-xs text-muted">
                        <th className="px-4 py-2.5 text-start font-medium">{d.security.colPlan}</th>
                        <th className="px-4 py-2.5 text-start font-medium">{d.security.colDaily}</th>
                        <th className="px-4 py-2.5 text-start font-medium">{d.security.colPending}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {d.security.planRows.map((row) => (
                        <tr key={row.plan}>
                          <td data-label={d.security.colPlan} className="px-4 py-2.5 font-semibold">
                            {row.plan}
                          </td>
                          <td data-label={d.security.colDaily} className="px-4 py-2.5 text-xs">
                            {row.daily}
                          </td>
                          <td data-label={d.security.colPending} className="px-4 py-2.5 text-xs">
                            {row.pending}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Fold>
            </div>
          </div>
        </section>

        {/* Reference */}
        <section id="reference" className="vx-paper scroll-mt-36 border-y border-line">
          <div className="mx-auto max-w-5xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
            <Head kicker={d.reference.kicker} title={d.reference.title} lead={d.reference.lead} />

            <div className="mt-9 space-y-3">
              <Fold title={d.endpoints.title} lead={d.endpoints.lead}>
                <div className="table-stack overflow-hidden rounded-xl border border-line">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line bg-surface/60 text-xs text-muted">
                        <th className="px-4 py-2.5 text-start font-medium">{d.endpoints.colMethod}</th>
                        <th className="px-4 py-2.5 text-start font-medium">{d.endpoints.colPath}</th>
                        <th className="px-4 py-2.5 text-start font-medium">{d.endpoints.colDesc}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {d.endpoints.rows.map((row) => (
                        <tr key={row.method + row.path} className="align-top">
                          <td data-label={d.endpoints.colMethod} className="px-4 py-3 whitespace-nowrap">
                            <span className={cx('rounded-md px-2 py-0.5 font-mono text-[11px] font-bold', METHOD_TINT[row.method] ?? 'bg-raised text-muted')}>
                              {row.method}
                            </span>
                          </td>
                          <td data-label={d.endpoints.colPath} className="px-4 py-3 font-mono text-xs font-semibold">
                            <span className="ltr break-all">{row.path}</span>
                          </td>
                          <td data-label={d.endpoints.colDesc} className="px-4 py-3 text-xs leading-relaxed text-ink-2">
                            <Rich text={row.desc} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-4 text-sm leading-relaxed text-muted">
                  <Rich text={d.endpoints.scopeNote} />
                </p>
              </Fold>

              <Fold title={d.start.title} lead={d.start.lead}>
                <h4 className="text-xs font-semibold text-muted">{d.start.fieldsTitle}</h4>
                <div className="table-stack mt-2 overflow-hidden rounded-xl border border-line">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line bg-surface/60 text-xs text-muted">
                        <th className="px-4 py-2.5 text-start font-medium">{d.start.colField}</th>
                        <th className="px-4 py-2.5 text-start font-medium">{d.start.colType}</th>
                        <th className="px-4 py-2.5 text-start font-medium">{d.start.colReq}</th>
                        <th className="px-4 py-2.5 text-start font-medium">{d.start.colDesc}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {d.start.fields.map((row) => (
                        <tr key={row.field} className="align-top">
                          <td data-label={d.start.colField} className="px-4 py-3 font-mono text-xs font-semibold">
                            <span className="ltr">{row.field}</span>
                          </td>
                          <td data-label={d.start.colType} className="px-4 py-3 font-mono text-xs whitespace-nowrap text-muted">
                            <span className="ltr">{row.type}</span>
                          </td>
                          <td data-label={d.start.colReq} className="px-4 py-3 text-xs">
                            {row.req ? (
                              <span className="font-medium text-brand">{d.start.required}</span>
                            ) : (
                              <span className="text-muted">{d.start.optional}</span>
                            )}
                          </td>
                          <td data-label={d.start.colDesc} className="px-4 py-3 text-xs leading-relaxed text-ink-2">
                            <Rich text={row.desc} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <p className="mt-6 text-xs font-semibold text-muted">{d.start.responseTitle}</p>
                <CodeBlock title="application/json" code={START_RESPONSE} />
                <p className="mt-3 text-sm leading-relaxed text-muted">
                  <Rich text={d.start.note} />
                </p>
              </Fold>

              <Fold title={d.status.title} lead={d.status.lead}>
                <div className="grid gap-3 sm:grid-cols-3">
                  {[
                    { title: d.status.pollTitle, text: d.status.pollText },
                    { title: d.status.sseTitle, text: d.status.sseText },
                    { title: d.status.webhookTitle, text: d.status.webhookText },
                  ].map((card) => (
                    <div key={card.title} className="rounded-xl border border-line bg-surface/40 p-4">
                      <p className="text-sm font-semibold text-ink">{card.title}</p>
                      <p className="mt-1.5 text-xs leading-relaxed text-muted">
                        <Rich text={card.text} />
                      </p>
                    </div>
                  ))}
                </div>
                <p className="mt-4 text-sm leading-relaxed text-ink-2">
                  <Rich text={d.status.cancelText} />
                </p>
                <p className="mt-6 text-xs font-semibold text-muted">{d.status.responseTitle}</p>
                <CodeBlock title="application/json" code={STATUS_RESPONSE} />
              </Fold>

              <Fold title={d.statuses.title} lead={d.statuses.lead}>
                <div className="table-stack overflow-hidden rounded-xl border border-line">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line bg-surface/60 text-xs text-muted">
                        <th className="px-4 py-2.5 text-start font-medium">{d.statuses.colStatus}</th>
                        <th className="px-4 py-2.5 text-start font-medium">{d.statuses.colMeaning}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {d.statuses.rows.map((row) => (
                        <tr key={row.status} className="align-top">
                          <td data-label={d.statuses.colStatus} className="px-4 py-3 whitespace-nowrap">
                            <code className="ltr rounded-md bg-raised px-2 py-0.5 font-mono text-xs font-semibold">{row.status}</code>
                          </td>
                          <td data-label={d.statuses.colMeaning} className="px-4 py-3 text-xs leading-relaxed text-ink-2">
                            <Rich text={row.text} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Fold>

              <Fold title={d.retries.title} lead={d.retries.lead}>
                <div className="table-stack overflow-hidden rounded-xl border border-line">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line bg-surface/60 text-xs text-muted">
                        <th className="px-4 py-2.5 text-start font-medium">{d.retries.colAttempt}</th>
                        <th className="px-4 py-2.5 text-start font-medium">{d.retries.colWhen}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {d.retries.rows.map((row) => (
                        <tr key={row.attempt}>
                          <td data-label={d.retries.colAttempt} className="px-4 py-2.5 font-mono text-xs font-semibold">
                            {row.attempt}
                          </td>
                          <td data-label={d.retries.colWhen} className="px-4 py-2.5 text-xs">
                            {row.when}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-4 text-sm leading-relaxed text-muted">
                  <Rich text={d.retries.giveUp} /> <Rich text={d.retries.testNote} />
                </p>
              </Fold>

              <Fold title={d.errors.title} lead={d.errors.lead}>
                <div className="table-stack overflow-hidden rounded-xl border border-line">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line bg-surface/60 text-xs text-muted">
                        <th className="px-4 py-2.5 text-start font-medium">{d.errors.colStatus}</th>
                        <th className="px-4 py-2.5 text-start font-medium">{d.errors.colCode}</th>
                        <th className="px-4 py-2.5 text-start font-medium">{d.errors.colMeaning}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {d.errors.rows.map((row) => (
                        <tr key={row.code + row.status} className="align-top">
                          <td data-label={d.errors.colStatus} className="px-4 py-3 font-mono text-xs font-semibold whitespace-nowrap">
                            {row.status}
                          </td>
                          <td data-label={d.errors.colCode} className="px-4 py-3 font-mono text-xs text-muted">
                            <span className="ltr break-all">{row.code}</span>
                          </td>
                          <td data-label={d.errors.colMeaning} className="px-4 py-3 text-xs leading-relaxed text-ink-2">
                            <Rich text={row.text} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Fold>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="vx-paper scroll-mt-36 border-b border-line">
          <div className="mx-auto max-w-5xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
            <Head kicker={d.faq.kicker} title={d.faq.title} />
            <div className="mt-8 grid gap-3 md:grid-cols-2">
              {d.faq.items.map((item) => (
                <Fold key={item.q} title={item.q}>
                  <p className="text-sm leading-relaxed text-ink-2">
                    <Rich text={item.a} />
                  </p>
                </Fold>
              ))}
            </div>
          </div>
        </section>

        {/* Closing */}
        <section className="relative isolate overflow-hidden">
          <div aria-hidden className="hero-aura pointer-events-none absolute inset-0 -z-10 opacity-60" />
          <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
            <div className="relative isolate overflow-hidden rounded-[2rem] border border-brand/25 bg-brand/[0.06] px-6 py-10 sm:px-10 sm:py-14">
              <div aria-hidden className="absolute -end-24 -top-24 -z-10 size-72 rounded-full bg-brand/15 blur-[100px]" />
              <div className="flex flex-col gap-8 lg:flex-row lg:items-center lg:justify-between">
                <div className="max-w-xl">
                  <p className="vx-eyebrow">{d.kicker}</p>
                  <h2 className="mt-4 text-[clamp(1.9rem,3.4vw,2.75rem)] leading-[1.08] font-extrabold text-balance text-ink">{d.finalCta.title}</h2>
                  <p className="mt-3 text-base leading-relaxed text-muted">{d.finalCta.text}</p>
                </div>
                <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
                  <Link href={primaryHref} className={buttonClass('brand', 'lg', 'rounded-full px-6')}>
                    {signedIn ? d.ctaDashboard : d.finalCta.primary} <Arrow />
                  </Link>
                  <Link href="/guide" className={buttonClass('outline', 'lg', 'rounded-full')}>
                    <BookOpen className="size-4 text-muted" />
                    {d.finalCta.secondary}
                  </Link>
                </div>
              </div>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="rounded-2xl border border-line bg-card/25 p-6">
                <span className="grid size-9 place-items-center rounded-xl bg-brand/10 text-brand ring-1 ring-brand/20">
                  <LifeBuoy className="size-4.5" />
                </span>
                <p className="mt-3 font-semibold text-ink">{d.help.title}</p>
                <p className="mt-1 text-sm leading-relaxed text-muted">{d.help.text}</p>
                <a href={`mailto:${BRAND.supportEmail}`} className={buttonClass('outline', 'sm', 'mt-4 rounded-full')}>
                  <Mail className="size-3.5" />
                  {d.help.cta}
                </a>
              </div>

              <nav aria-label={d.links.title} className="rounded-2xl border border-line bg-card/25 p-2">
                <p className="px-3 pt-2 pb-1 text-xs font-semibold text-faint">{d.links.title}</p>
                <a
                  href="/docs"
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-ink-2 transition-colors hover:bg-raised hover:text-ink"
                >
                  <BookOpen className="size-4 text-muted" />
                  <span className="flex-1">{d.links.reference}</span>
                  <ArrowUpRight className={cx('size-3.5 text-faint', flip)} />
                </a>
                <Link href="/guide" className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-ink-2 transition-colors hover:bg-raised hover:text-ink">
                  <KeyRound className="size-4 text-muted" />
                  {d.links.otpGuide}
                </Link>
                <Link href="/verification" className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-ink-2 transition-colors hover:bg-raised hover:text-ink">
                  <Smartphone className="size-4 text-muted" />
                  {d.links.dashboard}
                </Link>
              </nav>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
