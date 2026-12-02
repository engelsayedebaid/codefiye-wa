import { DEFAULT_OTP_TEMPLATES } from '@wa/shared';
import {
  ArrowUpRight,
  BadgeCheck,
  BookOpen,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Clock,
  KeyRound,
  LayoutTemplate,
  LifeBuoy,
  Lightbulb,
  ListChecks,
  Mail,
  MessageCircle,
  Rocket,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from '../icons';
import { type ReactNode, useState } from 'react';
import { sessionHint } from '../api';
import { BRAND } from '../brand';
import { useI18n } from '../i18n';
import { Link } from '../router';
import { buttonClass, CopyField, cx, delay, flip } from '../ui';
import { CodeBlock, CODE_LANGS, type CodeLang, LangTabs, Rich } from './doc-kit';
import { Arrow, SiteFooter, SiteHeader } from './SiteChrome';
import { TocFold, useActiveSection } from './TocNav';

const origin = typeof window !== 'undefined' ? window.location.origin : 'https://api.example.com';

const OTP_RESPONSE = `{
  "success": true,
  "data": {
    "msgId": 1042,
    "jid": "201012345678@s.whatsapp.net",
    "status": "queued",
    "code": "482910"
  }
}`;

/** cURL first: it is the fastest way to prove the key and the session work. */
const QUICK_LANGS: { id: CodeLang; label: string }[] = [
  { id: 'curl', label: 'cURL' },
  ...CODE_LANGS.filter((l) => l.id !== 'curl'),
];

function getQuickCode(lang: CodeLang): string {
  switch (lang) {
    case 'curl':
      return `curl -X POST ${origin}/api/send-otp \\
  -H "Authorization: Bearer was_YOUR_SESSION_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "to": "+201012345678",
    "lang": "ar",
    "length": 6
  }'`;

    case 'nodejs':
      return `const response = await fetch('${origin}/api/send-otp', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer was_YOUR_SESSION_API_KEY',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    to: '+201012345678',
    lang: 'ar',
    length: 6,
  }),
});

const result = await response.json();
console.log(result.data.code); // e.g. "482910"`;

    case 'php':
      return `<?php
$ch = curl_init('${origin}/api/send-otp');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => [
        'Authorization: Bearer was_YOUR_SESSION_API_KEY',
        'Content-Type: application/json',
    ],
    CURLOPT_POSTFIELDS => json_encode([
        'to' => '+201012345678',
        'lang' => 'ar',
        'length' => 6,
    ]),
]);

$res = json_decode(curl_exec($ch), true);
$otpCode = $res['data']['code']; // e.g. "482910"`;

    case 'python':
      return `import requests

res = requests.post(
    "${origin}/api/send-otp",
    headers={"Authorization": "Bearer was_YOUR_SESSION_API_KEY"},
    json={
        "to": "+201012345678",
        "lang": "ar",
        "length": 6,
    },
)

data = res.json()["data"]
print("OTP Code:", data["code"])`;

    case 'flutter':
      return `import 'dart:convert';
import 'package:http/http.dart' as http;

final res = await http.post(
  Uri.parse('${origin}/api/send-otp'),
  headers: {
    'Authorization': 'Bearer was_YOUR_SESSION_API_KEY',
    'Content-Type': 'application/json',
  },
  body: jsonEncode({
    'to': '+201012345678',
    'lang': 'ar',
    'length': 6,
  }),
);

final data = jsonDecode(res.body)['data'];
print('OTP Code: \${data['code']}');`;
  }
}

function getFullBackendCode(lang: CodeLang): string {
  switch (lang) {
    case 'nodejs':
      return `import express from 'express';

const app = express();
app.use(express.json());

const WA_API_KEY = process.env.WA_API_KEY; // was_...
const otpStore = new Map(); // phone -> { code, expiresAt }

// Step A: Your website calls this route to send the OTP
app.post('/auth/send-otp', async (req, res) => {
  const { phone } = req.body; // "+201012345678"

  const waRes = await fetch('${origin}/api/send-otp', {
    method: 'POST',
    headers: {
      'Authorization': \`Bearer \${WA_API_KEY}\`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ to: phone, lang: 'ar', length: 6 }),
  });

  const payload = await waRes.json();
  if (!waRes.ok || !payload.success) {
    return res.status(400).json({ error: payload.message });
  }

  // Save the returned code for 5 minutes
  otpStore.set(phone, {
    code: payload.data.code,
    expiresAt: Date.now() + 5 * 60 * 1000,
  });

  res.json({ success: true });
});

// Step B: Your website calls this route when the user enters the code
app.post('/auth/verify-otp', (req, res) => {
  const { phone, code } = req.body;
  const saved = otpStore.get(phone);

  if (!saved || Date.now() > saved.expiresAt) {
    return res.status(400).json({ valid: false, error: 'Code expired' });
  }
  if (saved.code !== String(code).trim()) {
    return res.status(400).json({ valid: false, error: 'Invalid code' });
  }

  otpStore.delete(phone); // Single use
  res.json({ valid: true });
});`;

    case 'php':
      return `<?php
// Laravel Controller Example (routes/api.php -> OtpController)
namespace App\\Http\\Controllers;

use Illuminate\\Http\\Request;
use Illuminate\\Support\\Facades\\Cache;
use Illuminate\\Support\\Facades\\Http;

class OtpController extends Controller
{
    // Step A: Send OTP to user's WhatsApp
    public function sendOtp(Request $request)
    {
        $phone = $request->input('phone'); // "+201012345678"

        $res = Http::withToken(env('WA_API_KEY')) // was_...
            ->post('${origin}/api/send-otp', [
                'to'     => $phone,
                'lang'   => 'ar',
                'length' => 6,
            ]);

        if (! $res->successful()) {
            return response()->json(['error' => 'Failed to send OTP'], 400);
        }

        // Store the returned code in cache for 5 minutes
        $code = $res->json('data.code');
        Cache::put("otp:{$phone}", $code, now()->addMinutes(5));

        return response()->json(['success' => true]);
    }

    // Step B: Verify code entered by the user
    public function verifyOtp(Request $request)
    {
        $phone = $request->input('phone');
        $code  = $request->input('code');

        $saved = Cache::get("otp:{$phone}");
        if (! $saved || $saved !== $code) {
            return response()->json(['valid' => false, 'error' => 'Invalid or expired code'], 422);
        }

        Cache::forget("otp:{$phone}");
        return response()->json(['valid' => true]);
    }
}`;

    case 'python':
      return `import os, time, requests
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI()
WA_API_KEY = os.environ["WA_API_KEY"]  # was_...
otp_store = {}  # phone -> (code, expires_at)

class SendReq(BaseModel):
    phone: str

class VerifyReq(BaseModel):
    phone: str
    code: str

# Step A: Send OTP
@app.post("/auth/send-otp")
def send_otp(body: SendReq):
    res = requests.post(
        "${origin}/api/send-otp",
        headers={"Authorization": f"Bearer {WA_API_KEY}"},
        json={"to": body.phone, "lang": "ar", "length": 6},
    ).json()

    if not res.get("success"):
        raise HTTPException(400, res.get("message", "Send failed"))

    otp_store[body.phone] = (res["data"]["code"], time.time() + 300)
    return {"success": True}

# Step B: Verify OTP
@app.post("/auth/verify-otp")
def verify_otp(body: VerifyReq):
    saved = otp_store.get(body.phone)
    if not saved or time.time() > saved[1] or saved[0] != body.code.strip():
        raise HTTPException(400, "Invalid or expired code")

    otp_store.pop(body.phone, None)
    return {"valid": True}`;

    case 'flutter':
      return `import 'dart:convert';
import 'package:http/http.dart' as http;

// In your Flutter app, call the 2 routes on your backend server:
Future<bool> requestOtp(String phone) async {
  final res = await http.post(
    Uri.parse('https://your-website.com/api/auth/send-otp'),
    headers: {'Content-Type': 'application/json'},
    body: jsonEncode({'phone': phone}),
  );
  return res.statusCode == 200;
}

Future<bool> verifyOtp(String phone, String code) async {
  final res = await http.post(
    Uri.parse('https://your-website.com/api/auth/verify-otp'),
    headers: {'Content-Type': 'application/json'},
    body: jsonEncode({'phone': phone, 'code': code}),
  );
  return res.statusCode == 200;
}`;

    case 'curl':
      return `# Option 1: Let our platform generate a 6-digit code and return it to you
curl -X POST ${origin}/api/send-otp \\
  -H "Authorization: Bearer was_YOUR_SESSION_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"to": "+201012345678", "lang": "ar", "length": 6}'

# Option 2: Generate the code on your own server and pass it in "code"
curl -X POST ${origin}/api/send-otp \\
  -H "Authorization: Bearer was_YOUR_SESSION_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"to": "+201012345678", "lang": "ar", "code": "482910"}'`;
  }
}

/** A single self-contained PHP page: no framework, no build step. */
const PHP_SINGLE_FILE = `<?php
// otp.php — ملف واحد: يرسل رمز واتساب ويتحقق منه.
// 1) بدّل WA_KEY بمفتاح جلستك (was_…)
// 2) ارفع الملف على موقعك وافتحه.
session_start();

const WA_KEY  = 'was_YOUR_KEY_HERE';
const WA_HOST = 'https://wa.codefiye.com';
const WA_TTL  = 300; // صلاحية الرمز: 5 دقائق

function wa_send_otp(string $phone): array
{
    $ch = curl_init(WA_HOST . '/api/send-otp');
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 20,
        CURLOPT_HTTPHEADER => [
            'Authorization: Bearer ' . WA_KEY,
            'Content-Type: application/json',
        ],
        CURLOPT_POSTFIELDS => json_encode([
            'to' => $phone,
            'lang' => 'ar',
            'length' => 6,
        ]),
    ]);
    $body = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return [$status, json_decode((string) $body, true)];
}

$notice = '';
$step = $_POST['step'] ?? 'send';
$saved = $_SESSION['wa_otp'] ?? null;

if ($_SERVER['REQUEST_METHOD'] === 'POST' && $step === 'send') {
    $phone = trim($_POST['phone'] ?? '');
    if (!preg_match('/^\\+[1-9][0-9]{7,14}$/', $phone)) {
        $notice = 'اكتب الرقم بالصيغة الدولية، مثال: +201012345678';
    } else {
        [$status, $json] = wa_send_otp($phone);
        if ($status === 200 && !empty($json['success'])) {
            $_SESSION['wa_otp'] = [
                'phone' => $phone,
                'code' => (string) $json['data']['code'],
                'until' => time() + WA_TTL,
            ];
            $saved = $_SESSION['wa_otp'];
            $step = 'verify';
            $notice = 'أرسلنا الرمز على واتساب — اكتبه بالأسفل.';
        } else {
            $notice = $json['message'] ?? 'تعذّر إرسال الرمز، حاول مرة أخرى.';
        }
    }
}

if ($_SERVER['REQUEST_METHOD'] === 'POST' && $step === 'verify') {
    $entered = preg_replace('/[^0-9]/', '', $_POST['code'] ?? '');

    if (!$saved) {
        $notice = 'لا يوجد رمز مرسل — اطلب رمزاً جديداً.';
        $step = 'send';
    } elseif (time() > $saved['until']) {
        $notice = 'انتهت صلاحية الرمز — اطلب رمزاً جديداً.';
        unset($_SESSION['wa_otp']);
        $saved = null;
        $step = 'send';
    } elseif (!hash_equals($saved['code'], $entered)) {
        $notice = 'الرمز غير صحيح — حاول مرة أخرى.';
    } else {
        unset($_SESSION['wa_otp']);
        $_SESSION['wa_verified'] = $saved['phone']; // ✅ تم تأكيد الرقم
        $step = 'done';
        $notice = 'تم التحقق من ' . $saved['phone'];
    }
}
?>
<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>تحقق رقم واتساب</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #eef5f0; color: #17261d; display: grid; place-items: center; min-height: 100vh; margin: 0; }
    main { background: #fff; padding: 28px; border-radius: 18px; width: min(92vw, 380px); box-shadow: 0 18px 50px rgba(15, 60, 35, .12); }
    h1 { font-size: 20px; margin: 0 0 16px; }
    input, button { width: 100%; box-sizing: border-box; padding: 12px; border-radius: 10px; font-size: 16px; margin-top: 10px; }
    input { border: 1px solid #cfdcd4; }
    button { border: 0; background: #087548; color: #fff; font-weight: 700; cursor: pointer; }
    .note { background: #f1f8f3; border-radius: 10px; padding: 10px; font-size: 14px; }
    .done { color: #087548; font-weight: 700; }
  </style>
</head>
<body>
<main>
  <h1>تحقق من رقم واتساب</h1>
  <?php if ($notice !== ''): ?><p class="note"><?= htmlspecialchars($notice) ?></p><?php endif; ?>

  <?php if ($step === 'send'): ?>
    <form method="post">
      <input type="hidden" name="step" value="send">
      <input name="phone" inputmode="tel" placeholder="+201012345678" required>
      <button>أرسل الرمز على واتساب</button>
    </form>
  <?php elseif ($step === 'verify'): ?>
    <form method="post">
      <input type="hidden" name="step" value="verify">
      <input name="code" inputmode="numeric" maxlength="6" placeholder="482910" required>
      <button>تأكيد الرمز</button>
    </form>
    <form method="post">
      <input type="hidden" name="step" value="send">
      <input type="hidden" name="phone" value="<?= htmlspecialchars($saved['phone']) ?>">
      <button style="background:#e3f0e6;color:#075c3a">أرسل رمزاً جديداً</button>
    </form>
  <?php else: ?>
    <p class="done">✅ الرقم مؤكد: <?= htmlspecialchars($_SESSION['wa_verified']) ?></p>
  <?php endif; ?>
</main>
</body>
</html>`;

function PhoneMock() {
  const { t } = useI18n();
  const p = t.guide.preview;
  return (
    <div className="relative mx-auto w-full max-w-[340px]" aria-hidden>
      <div className="absolute -inset-8 -z-10 rounded-[3rem] bg-brand/10 blur-3xl" />
      <div className="rounded-[2.4rem] border border-line-strong bg-card p-2.5 shadow-[0_36px_90px_-46px_rgb(7_60_38/0.55)]">
        <div className="rounded-[1.9rem] bg-[#e7f3ea] p-4 ring-1 ring-black/5">
          <div className="flex items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#128c7e] text-white">
              <MessageCircle className="size-5" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-[#16382b]">{p.business}</p>
              <p className="text-[11px] text-[#5c7268]">{p.online}</p>
            </div>
            <BadgeCheck className="ms-auto size-5 text-[#128c7e]" />
          </div>
          <p className="mt-5 text-[11px] text-[#5c7268]">{p.caption}</p>
          <div className="mt-2 rounded-2xl rounded-ss-md bg-white p-4 shadow-sm ring-1 ring-black/[0.04]">
            <p className="text-[13px] leading-relaxed text-[#24362f]">{p.codeLabel}</p>
            <p className="mt-2 font-mono text-[2rem] leading-none font-bold tracking-[0.16em] text-[#0b3d29]" dir="ltr">
              482 910
            </p>
            <p className="mt-2 text-[11px] leading-relaxed text-[#5c7268]">{p.note}</p>
            <p className="mt-3 flex items-center justify-end gap-1 text-[10px] text-[#7d948a]">
              {p.time} <CircleCheck className="size-3 text-[#128c7e]" />
            </p>
          </div>
        </div>
      </div>
      <span className="absolute -start-4 top-24 hidden items-center gap-1.5 rounded-full border border-line bg-card px-3 py-1.5 text-[11px] font-semibold text-ink shadow-lg sm:inline-flex">
        <span className="size-1.5 rounded-full bg-good" /> {p.api}
      </span>
      <span className="absolute -end-3 bottom-14 inline-flex items-center gap-1.5 rounded-full border border-brand/30 bg-card px-3 py-1.5 text-[11px] font-semibold text-brand shadow-lg">
        <BadgeCheck className="size-3.5" /> {p.verified}
      </span>
    </div>
  );
}

function StepCard({
  id,
  index,
  title,
  lead,
  time,
  success,
  children,
}: {
  id: string;
  index: number;
  title: ReactNode;
  lead: ReactNode;
  time: string;
  success: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <section id={id} className="scroll-mt-28">
      <div className="site-card overflow-hidden rounded-3xl">
        <header className="border-b border-line bg-linear-to-b from-brand/[0.07] via-brand/[0.02] to-transparent p-6 sm:p-8">
          <div className="flex flex-wrap items-center gap-3">
            <span className="grid size-10 place-items-center rounded-full bg-brand text-base font-bold text-on-brand shadow-[0_10px_24px_-12px_rgb(8_117_72/0.65)]">
              {index}
            </span>
            <span className="text-xs font-semibold text-brand">{t.guide.stepLabel(index)}</span>
            <span className="ms-auto inline-flex items-center gap-1.5 rounded-full border border-line bg-card/80 px-3 py-1 text-[11px] font-medium text-muted">
              <Clock className="size-3.5" /> {time}
            </span>
          </div>
          <h2 className="mt-4 text-2xl font-semibold tracking-tight text-balance sm:text-[1.7rem]">{title}</h2>
          <p className="mt-2.5 max-w-2xl leading-relaxed text-ink-2">{lead}</p>
        </header>
        <div className="p-6 sm:p-8">{children}</div>
        <footer className="flex gap-3 border-t border-brand/20 bg-brand/[0.06] px-6 py-4 sm:px-8">
          <CircleCheck className="mt-0.5 size-5 shrink-0 text-brand" />
          <p className="text-sm leading-relaxed text-ink-2">
            <strong className="font-semibold text-ink">{t.guide.stepSuccess}:</strong> <Rich text={success} />
          </p>
        </footer>
      </div>
    </section>
  );
}

function Fold({ title, lead, children, open }: { title: ReactNode; lead?: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="group site-card overflow-hidden rounded-2xl" open={open}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 text-sm font-semibold sm:px-6 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2.5">
          <ChevronRight className={cx('size-4 text-brand transition-transform group-open:rotate-90', flip)} />
          {title}
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180" />
      </summary>
      <div className="border-t border-line px-5 py-5 sm:px-6">
        {lead && (
          <p className="mb-3 text-sm leading-relaxed text-muted">
            <Rich text={lead} />
          </p>
        )}
        {children}
      </div>
    </details>
  );
}

export function GuidePage() {
  const { t } = useI18n();
  const g = t.guide;
  const signedIn = sessionHint.get();
  const [quickLang, setQuickLang] = useState<CodeLang>('curl');
  const [serverLang, setServerLang] = useState<CodeLang>('php');
  const quickLabel = QUICK_LANGS.find((l) => l.id === quickLang)!.label;
  const serverLabel = CODE_LANGS.find((l) => l.id === serverLang)!.label;

  const toc = [
    { id: 'needs', label: g.toc.needs },
    { id: 'get-key', label: g.toc.key },
    { id: 'send', label: g.toc.send },
    { id: 'verify', label: g.toc.verify },
    { id: 'templates', label: g.toc.templates },
    { id: 'troubleshoot', label: g.toc.troubleshoot },
    { id: 'reference', label: g.toc.params },
    { id: 'faq', label: g.toc.faq },
  ];
  const active = useActiveSection(toc.map((item) => item.id));

  const quickLinks = [
    { href: '/sessions', label: g.links.sessions, icon: Smartphone },
    { href: '/keys', label: g.links.keys, icon: KeyRound },
    { href: '/templates', label: g.links.templates, icon: LayoutTemplate },
  ];

  return (
    <div className="min-h-svh overflow-x-clip bg-bg text-ink">
      <SiteHeader />
      <main id="main">
        <header className="relative isolate overflow-hidden border-b border-line">
          <div aria-hidden className="hero-aura absolute inset-0 -z-10 opacity-80" />
          <div aria-hidden className="site-grid absolute inset-0 -z-10 opacity-60" />
          <div className="mx-auto grid max-w-7xl items-center gap-14 px-4 py-14 sm:px-6 sm:py-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,400px)] lg:gap-16 lg:px-8 lg:py-24">
            <div>
              <p className="animate-fade-up flex flex-wrap items-center gap-2 text-sm text-muted">
                <BookOpen className="size-4" />
                <span>{g.crumb}</span>
                <ChevronRight className={cx('size-3.5 text-faint', flip)} />
                <span className="font-medium text-ink-2">{g.crumbPage}</span>
              </p>

              <div className="animate-fade-up mt-5 flex flex-wrap items-center gap-2" style={delay(40)}>
                <p className="kicker">
                  <Sparkles className="size-3.5 text-brand" />
                  {g.kicker}
                </p>
                <Link
                  href="/guide/whatsapp-verification"
                  className="group inline-flex h-7 items-center gap-1.5 rounded-full border border-brand/40 bg-brand/10 px-2.5 text-xs font-semibold text-brand transition-colors hover:bg-brand/15"
                >
                  <span className="rounded-full bg-brand px-1.5 py-px text-[10px] leading-4 font-bold text-on-brand">{t.plans.newBadge}</span>
                  <ShieldCheck className="size-3.5" />
                  {g.verificationGuide}
                  <Arrow className="size-3" />
                </Link>
              </div>

              <h1 className="animate-fade-up mt-4 max-w-2xl text-4xl leading-[1.12] font-semibold tracking-tight text-balance sm:text-5xl lg:text-[3.35rem]" style={delay(80)}>
                {g.titleLead} <span className="text-brand">{g.titleAccent}</span>
              </h1>

              <p className="animate-fade-up mt-5 max-w-xl text-lg leading-relaxed text-muted" style={delay(120)}>
                {g.subtitle}
              </p>

              <ul className="animate-fade-up mt-6 flex flex-wrap gap-2" style={delay(160)}>
                {g.chips.map((chip) => (
                  <li key={chip} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card/80 px-3 py-1.5 text-xs font-medium text-ink-2 shadow-xs">
                    <CircleCheck className="size-3.5 text-brand" />
                    {chip}
                  </li>
                ))}
              </ul>

              <div className="animate-fade-up mt-8 flex flex-wrap items-center gap-3" style={delay(200)}>
                <Link href={signedIn ? '/dashboard' : '/register'} className={buttonClass('brand', 'lg', 'rounded-xl px-5')}>
                  {signedIn ? g.backDashboard : g.startFree} <Arrow />
                </Link>
                <a href="#get-key" className={buttonClass('outline', 'lg', 'rounded-xl')}>
                  <ListChecks className="size-4 text-muted" />
                  {g.seeSteps}
                </a>
              </div>
              <p className="animate-fade-up mt-3 text-xs text-faint" style={delay(220)}>
                {g.trust}
              </p>

              <div className="animate-fade-up mt-8 max-w-md" style={delay(240)}>
                <p className="mb-2 text-xs font-medium text-muted">{g.endpointLabel}</p>
                <CopyField value={`POST ${origin}/api/send-otp`} />
              </div>
            </div>

            <div className="animate-fade-up" style={delay(180)}>
              <PhoneMock />
            </div>
          </div>
        </header>

        <section className="border-b border-line bg-surface/50">
          <div className="mx-auto max-w-7xl px-4 py-9 sm:px-6 lg:px-8">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <p className="text-xs font-semibold text-brand">{g.flow.kicker}</p>
                <h2 className="mt-1 text-xl font-semibold tracking-tight">{g.flow.title}</h2>
              </div>
              <p className="max-w-lg text-sm leading-relaxed text-muted">{g.flow.subtitle}</p>
            </div>
            <ol className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {g.flow.stages.map((s, i) => (
                <li key={s.title} className="site-card flex h-full flex-col rounded-2xl p-4">
                  <span className="flex items-center gap-2.5">
                    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-brand/10 text-[11px] font-bold text-brand">
                      {i + 1}
                    </span>
                    <span className="text-[11px] font-medium text-muted">{s.actor}</span>
                  </span>
                  <span className="mt-2.5 text-sm font-semibold">
                    <Rich text={s.title} />
                  </span>
                  <span className="mt-1 text-xs leading-relaxed text-muted">
                    <Rich text={s.desc} />
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <div className="mx-auto grid max-w-7xl gap-10 px-4 py-12 sm:px-6 sm:py-16 lg:grid-cols-[236px_minmax(0,1fr)] lg:gap-12 lg:px-8 xl:grid-cols-[236px_minmax(0,1fr)_264px]">
          <aside className="hidden lg:block">
            <div className="sticky top-24 space-y-4">
              <nav aria-label={g.progressTitle} className="site-card rounded-2xl p-4">
                <p className="px-2 text-xs font-semibold text-faint">{g.progressTitle}</p>
                <ol className="mt-3 space-y-0.5">
                  {toc.map((item, i) => {
                    const on = active === item.id;
                    return (
                      <li key={item.id}>
                        <a
                          href={`#${item.id}`}
                          aria-current={on ? 'true' : undefined}
                          className={cx(
                            'flex items-center gap-3 rounded-xl px-2 py-2 text-sm transition-colors',
                            on ? 'bg-brand/10 font-semibold text-ink' : 'text-muted hover:bg-raised hover:text-ink',
                          )}
                        >
                          <span
                            className={cx(
                              'grid size-6 shrink-0 place-items-center rounded-full border text-[11px] font-bold tabular-nums',
                              on ? 'border-brand bg-brand text-on-brand' : 'border-line bg-card text-faint',
                            )}
                          >
                            {i + 1}
                          </span>
                          {item.label}
                        </a>
                      </li>
                    );
                  })}
                </ol>
              </nav>
              <Link href="/guide/whatsapp-verification" className="site-card group block rounded-2xl border-brand/30 bg-brand/[0.04] p-4 transition-colors hover:border-brand/60">
                <span className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-brand">
                  <span className="rounded-full bg-brand px-1.5 py-px text-[10px] leading-4 font-bold text-on-brand">{t.plans.newBadge}</span>
                  <ShieldCheck className="size-3.5" />
                  {g.verificationGuide}
                </span>
                <span className="mt-2 block text-xs leading-relaxed text-muted">{g.verificationGuideText}</span>
                <span className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-semibold text-brand">
                  {g.openGuide} <Arrow className="size-3.5" />
                </span>
              </Link>
              <a href={`mailto:${BRAND.supportEmail}`} className={buttonClass('outline', 'sm', 'w-full rounded-xl')}>
                <Mail className="size-3.5" />
                {g.help.cta}
              </a>
            </div>
          </aside>

          <article className="min-w-0 space-y-8">
            <TocFold title={g.progressTitle} items={toc} active={active} className="lg:hidden" numbered />

            <section id="needs" className="scroll-mt-28">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="text-2xl font-semibold tracking-tight">{g.needs.title}</h2>
                  <p className="mt-1.5 text-sm text-muted">{g.needs.lead}</p>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-brand/10 px-3 py-1 text-xs font-semibold text-brand">
                  <Rocket className="size-3.5" />
                  {g.needs.badge}
                </span>
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                {g.needs.items.map((item, i) => (
                  <div key={item.title} className="site-card rounded-2xl p-4">
                    <span className="grid size-8 place-items-center rounded-xl bg-brand/10 text-brand">
                      {[<Smartphone className="size-4" />, <KeyRound className="size-4" />, <ListChecks className="size-4" />][i]}
                    </span>
                    <p className="mt-3 text-sm font-semibold">{item.title}</p>
                    <p className="mt-1 text-xs leading-relaxed text-muted">{item.text}</p>
                  </div>
                ))}
              </div>
              <p className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-muted">
                <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-brand" />
                {g.needs.note}
              </p>
            </section>

            <StepCard
              id="get-key"
              index={1}
              time={g.meta.step1.time}
              title={g.getKey.title}
              lead={g.getKey.subtitle}
              success={g.meta.step1.success}
            >
              <ol className="space-y-3">
                {g.getKey.steps.map((s, i) => (
                  <li key={s.title} className="flex gap-4 rounded-2xl border border-line bg-surface/40 p-4">
                    <span className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-card font-mono text-sm font-semibold text-brand">
                      {i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-semibold">
                        <Rich text={s.title} />
                      </h3>
                      <p className="mt-1 text-sm leading-relaxed text-muted">
                        <Rich text={s.text} />
                      </p>
                    </div>
                    <Link href={s.href} className="group hidden shrink-0 items-center gap-1.5 self-center text-xs font-semibold text-brand hover:text-brand-strong sm:inline-flex">
                      {s.cta} <Arrow className="size-3.5" />
                    </Link>
                    <Link href={s.href} className="group mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-brand sm:hidden">
                      {s.cta} <Arrow className="size-3.5" />
                    </Link>
                  </li>
                ))}
              </ol>

              <div className="mt-5">
                <Fold title={g.getKey.keyTypesTitle} lead={g.getKey.keyTypesLead}>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {[g.getKey.sessionKey, g.getKey.workspaceKey].map((k, i) => (
                      <div key={k.prefix} className={cx('rounded-2xl border p-4', i === 0 ? 'border-brand/40 bg-brand/[0.05]' : 'border-line bg-card')}>
                        <div className="flex items-center justify-between gap-2">
                          <code className="ltr rounded-md bg-raised px-2 py-0.5 font-mono text-xs font-semibold">{k.prefix}</code>
                          <span className={cx('rounded-full px-2.5 py-0.5 text-[10px] font-medium', i === 0 ? 'bg-brand/12 text-brand' : 'bg-raised text-muted')}>
                            {k.badge}
                          </span>
                        </div>
                        <h4 className="mt-3 text-sm font-semibold">{k.title}</h4>
                        <p className="mt-1 text-xs leading-relaxed text-muted">
                          <Rich text={k.desc} />
                        </p>
                        <pre dir="ltr" className="code-scroll mt-3 overflow-x-auto rounded-lg bg-[#0a0e0d] px-3 py-2.5 font-mono text-[11px] leading-5 text-[#9cdcfe]">
                          {k.header}
                        </pre>
                      </div>
                    ))}
                  </div>
                </Fold>
              </div>
            </StepCard>

            <StepCard
              id="send"
              index={2}
              time={g.meta.step2.time}
              title={g.send.title}
              lead={g.send.text}
              success={g.meta.step2.success}
            >
              <LangTabs value={quickLang} onChange={setQuickLang} langs={QUICK_LANGS} />
              <CodeBlock title={`${quickLabel} — POST ${origin}/api/send-otp`} code={getQuickCode(quickLang)} />
              <p className="mt-4 text-sm font-semibold">{g.send.responseLabel}</p>
              <CodeBlock title="application/json" code={OTP_RESPONSE} />
              <p className="mt-4 flex items-start gap-2 rounded-xl border border-warning/30 bg-warning/[0.06] p-3 text-xs leading-relaxed text-ink-2">
                <Lightbulb className="mt-0.5 size-4 shrink-0 text-warning" />
                <span>
                  <Rich text={g.send.tip} />
                </span>
              </p>
            </StepCard>

            <StepCard
              id="verify"
              index={3}
              time={g.meta.step3.time}
              title={g.verify.title}
              lead={g.verify.text}
              success={g.meta.step3.success}
            >
              <div className="rounded-2xl border border-brand/35 bg-brand/[0.05] p-5">
                <div className="flex items-start gap-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand text-on-brand">
                    <Lightbulb className="size-4.5" />
                  </span>
                  <div>
                    <h3 className="font-semibold">{g.noCode.title}</h3>
                    <p className="mt-1 text-sm leading-relaxed text-muted">{g.noCode.text}</p>
                  </div>
                </div>
                <ol className="mt-4 space-y-2 ps-5 text-sm leading-relaxed text-ink-2 marker:font-semibold marker:text-brand" style={{ listStyleType: 'decimal' }}>
                  {g.noCode.steps.map((s) => (
                    <li key={s}>
                      <Rich text={s} />
                    </li>
                  ))}
                </ol>
                <CodeBlock title={g.noCode.fileTitle} code={PHP_SINGLE_FILE} />
                <p className="mt-3 text-xs leading-relaxed text-muted">
                  <Rich text={g.noCode.note} />
                </p>
              </div>

              <div className="mt-4">
                <Fold title={g.verify.devTitle} lead={g.verify.devLead}>
                  <ul className="space-y-2">
                    {g.verify.routes.map((r) => (
                      <li key={r.path} className="flex flex-col gap-1.5 rounded-xl border border-line bg-surface/40 p-3 sm:flex-row sm:items-start sm:gap-3">
                        <code className="ltr w-fit shrink-0 rounded-md bg-raised px-2 py-0.5 font-mono text-xs font-semibold">{r.path}</code>
                        <p className="text-xs leading-relaxed text-ink-2">
                          <Rich text={r.text} />
                        </p>
                      </li>
                    ))}
                  </ul>
                  <LangTabs value={serverLang} onChange={setServerLang} className="mt-5" />
                  <CodeBlock title={g.verify.codeTitle(serverLabel)} code={getFullBackendCode(serverLang)} />
                </Fold>
              </div>
            </StepCard>

            <StepCard
              id="templates"
              index={4}
              time={g.meta.step4.time}
              title={g.templates.title}
              lead={g.templates.subtitle}
              success={g.meta.step4.success}
            >
              <ol className="space-y-2 ps-5 text-sm leading-relaxed text-ink-2 marker:font-semibold marker:text-brand" style={{ listStyleType: 'decimal' }}>
                {g.templates.steps.map((s) => (
                  <li key={s}>
                    <Rich text={s} />
                  </li>
                ))}
              </ol>
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                <div className="site-card rounded-2xl p-4">
                  <p className="text-xs font-medium text-muted">{g.templates.defaultArLabel}</p>
                  <pre dir="rtl" className="mt-2 font-sans text-sm leading-relaxed whitespace-pre-line text-ink">
                    {DEFAULT_OTP_TEMPLATES.ar}
                  </pre>
                </div>
                <div className="site-card rounded-2xl border-brand/40 p-4">
                  <p className="text-xs font-medium text-muted">{g.templates.customLabel}</p>
                  <pre className="mt-2 font-sans text-sm leading-relaxed whitespace-pre-line text-ink">{g.templates.customExample}</pre>
                </div>
              </div>
              <Link href="/templates" className="group mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:text-brand-strong">
                {g.templates.openTemplates} <Arrow className="size-3.5" />
              </Link>
            </StepCard>

            <section id="troubleshoot" className="scroll-mt-28">
              <div className="flex items-end justify-between gap-3">
                <div>
                  <h2 className="text-2xl font-semibold tracking-tight">{g.troubleshoot.title}</h2>
                  <p className="mt-1.5 text-sm text-muted">{g.troubleshoot.lead}</p>
                </div>
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {g.other.errors.map((e) => (
                  <div key={e.code} className="site-card flex h-full flex-col rounded-2xl p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="ltr rounded-md bg-raised px-2 py-0.5 font-mono text-[11px] font-bold text-ink">{e.code}</span>
                      <span className="text-xs font-semibold text-ink-2">{e.status}</span>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-muted">
                      <Rich text={e.desc} />
                    </p>
                  </div>
                ))}
              </div>
            </section>

            <section id="reference" className="scroll-mt-28">
              <h2 className="text-2xl font-semibold tracking-tight">{g.reference.title}</h2>
              <p className="mt-1.5 text-sm text-muted">{g.reference.lead}</p>
              <div className="mt-4 space-y-3">
                <Fold title={g.reference.fields} open>
                  <h3 className="text-sm font-semibold">
                    <Rich text={g.params.reqTitle} />
                  </h3>
                  <div className="table-stack mt-2 overflow-hidden rounded-xl border border-line">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-line bg-surface/60 text-xs text-muted">
                          <th className="px-4 py-2.5 text-start font-medium">{g.params.colField}</th>
                          <th className="px-4 py-2.5 text-start font-medium">{g.params.colType}</th>
                          <th className="px-4 py-2.5 text-start font-medium">{g.params.colReq}</th>
                          <th className="px-4 py-2.5 text-start font-medium">{g.params.colDesc}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {g.params.requestRows.map((r) => (
                          <tr key={r.field} className="px-4 align-top">
                            <td data-label={g.params.colField} className="px-4 py-2.5 font-mono text-xs font-semibold">
                              <span className="ltr">{r.field}</span>
                            </td>
                            <td data-label={g.params.colType} className="px-4 py-2.5 font-mono text-xs whitespace-nowrap text-muted">
                              <span className="ltr">{r.type}</span>
                            </td>
                            <td data-label={g.params.colReq} className="px-4 py-2.5 text-xs">
                              {r.req ? <span className="font-medium text-brand">{g.params.required}</span> : <span className="text-muted">{g.params.optional}</span>}
                            </td>
                            <td data-label={g.params.colDesc} className="px-4 py-2.5 text-xs leading-relaxed text-ink-2">
                              <Rich text={r.desc} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <h3 className="mt-5 text-sm font-semibold">
                    <Rich text={g.params.resTitle} />
                  </h3>
                  <div className="table-stack mt-2 overflow-hidden rounded-xl border border-line">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-line bg-surface/60 text-xs text-muted">
                          <th className="px-4 py-2.5 text-start font-medium">{g.params.colField}</th>
                          <th className="px-4 py-2.5 text-start font-medium">{g.params.colType}</th>
                          <th className="px-4 py-2.5 text-start font-medium">{g.params.colDesc}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {g.params.responseRows.map((r) => (
                          <tr key={r.field} className="px-4 align-top">
                            <td data-label={g.params.colField} className="px-4 py-2.5 font-mono text-xs font-semibold">
                              <span className="ltr">{r.field}</span>
                            </td>
                            <td data-label={g.params.colType} className="px-4 py-2.5 font-mono text-xs whitespace-nowrap text-muted">
                              <span className="ltr">{r.type}</span>
                            </td>
                            <td data-label={g.params.colDesc} className="px-4 py-2.5 text-xs leading-relaxed text-ink-2">
                              <Rich text={r.desc} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Fold>

                <Fold title={g.reference.endpoints}>
                  <ul className="space-y-2">
                    {g.other.endpoints.map((e) => (
                      <li key={e.path} className="rounded-xl border border-line bg-surface/40 p-3">
                        <p className="flex flex-wrap items-center gap-2" dir="ltr">
                          <span className="rounded-md bg-good/12 px-2 py-0.5 font-mono text-[11px] font-bold text-good">{e.method}</span>
                          <code className="font-mono text-xs font-semibold break-all">{e.path}</code>
                        </p>
                        <p className="mt-2 text-sm font-semibold">{e.title}</p>
                        <p className="mt-1 text-xs leading-relaxed text-muted">
                          <Rich text={e.desc} />
                        </p>
                      </li>
                    ))}
                  </ul>
                </Fold>

                <Fold title={g.reference.security}>
                  <ul className="space-y-2">
                    {g.other.securityItems.map((s) => (
                      <li key={s.title} className="flex gap-3 rounded-xl border border-line bg-surface/40 p-3">
                        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand" />
                        <div>
                          <p className="text-sm font-semibold">{s.title}</p>
                          <p className="mt-1 text-xs leading-relaxed text-muted">
                            <Rich text={s.text} />
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </Fold>
              </div>
            </section>

            <section id="faq" className="scroll-mt-28">
              <h2 className="text-2xl font-semibold tracking-tight">{g.faq.title}</h2>
              <div className="mt-4 space-y-3">
                {g.faq.items.map((item) => (
                  <Fold key={item.q} title={item.q}>
                    <p className="text-sm leading-relaxed text-ink-2">
                      <Rich text={item.a} />
                    </p>
                  </Fold>
                ))}
              </div>
            </section>

            <section className="site-card overflow-hidden rounded-3xl border-brand/30 bg-brand/[0.05] p-6 sm:p-8">
              <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
                <div className="max-w-xl">
                  <span className="grid size-10 place-items-center rounded-xl bg-brand text-on-brand">
                    <Rocket className="size-5" />
                  </span>
                  <h2 className="mt-3 text-2xl font-semibold tracking-tight">{g.finalCta.title}</h2>
                  <p className="mt-2 text-sm leading-relaxed text-muted">{g.finalCta.text}</p>
                </div>
                <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
                  <Link href={signedIn ? '/dashboard' : '/register'} className={buttonClass('brand', 'lg', 'rounded-xl px-5')}>
                    {signedIn ? g.backDashboard : g.finalCta.primary} <Arrow />
                  </Link>
                  <a href="/docs" target="_blank" rel="noreferrer" className={buttonClass('outline', 'lg', 'rounded-xl')}>
                    <BookOpen className="size-4 text-muted" />
                    {g.finalCta.secondary}
                    <ArrowUpRight className={cx('size-3.5 text-muted', flip)} />
                  </a>
                </div>
              </div>
            </section>
          </article>

          <aside className="hidden xl:block">
            <div className="sticky top-24 space-y-4">
              <div className="site-card rounded-2xl p-5">
                <span className="grid size-9 place-items-center rounded-xl bg-brand/10 text-brand ring-1 ring-brand/20">
                  <LifeBuoy className="size-4.5" />
                </span>
                <p className="mt-3 font-semibold">{g.help.title}</p>
                <p className="mt-1 text-sm leading-relaxed text-muted">{g.help.text}</p>
                <a href={`mailto:${BRAND.supportEmail}`} className={buttonClass('outline', 'sm', 'mt-4 w-full rounded-xl')}>
                  <Mail className="size-3.5" />
                  {g.help.cta}
                </a>
              </div>

              <Link
                href="/guide/whatsapp-verification"
                className="site-card group flex items-center gap-3 rounded-2xl p-4 transition-colors hover:border-brand/50"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand ring-1 ring-brand/20">
                  <ShieldCheck className="size-4.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{g.verificationGuide}</span>
                  <span className="mt-0.5 block text-xs text-muted">{g.openGuide}</span>
                </span>
                <Arrow className="size-4 text-brand" />
              </Link>

              <nav aria-label={g.links.title} className="site-card rounded-2xl p-2">
                <p className="px-3 pt-2 pb-1 text-xs font-semibold text-faint">{g.links.title}</p>
                <a href="/docs" target="_blank" rel="noreferrer" className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-ink-2 transition-colors hover:bg-raised hover:text-ink">
                  <BookOpen className="size-4 text-muted" />
                  <span className="flex-1">{g.links.reference}</span>
                  <ArrowUpRight className={cx('size-3.5 text-faint', flip)} />
                </a>
                {quickLinks.map(({ href, label, icon: Icon }) => (
                  <Link key={href} href={href} className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-ink-2 transition-colors hover:bg-raised hover:text-ink">
                    <Icon className="size-4 text-muted" />
                    {label}
                  </Link>
                ))}
              </nav>
            </div>
          </aside>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
