import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import { useI18n } from '../i18n';
import { CircleCheck, Clock, Inbox, MessageCircle, Send, ShieldCheck, Smartphone, X } from '../icons';
import { qk } from '../queries';
import type { Session } from '../types';
import { Badge, Button, buttonClass, Card, CopyField, cx, EmptyState, ErrorNote, Field, LoadError, Loading, PageHeader, Phone, Select, SuccessNote, TONES, type Tone } from '../ui';

type Status = 'pending' | 'verified' | 'expired' | 'failed' | 'cancelled';

type WebhookSettings = {
  url: string | null;
  hasSecret: boolean;
  lastStatus: number | null;
  lastAt: string | null;
  lastError: string | null;
};

type Settings = {
  enabled: boolean;
  ttlSeconds: number;
  replyOnUnresolved: boolean;
  webhook: WebhookSettings;
  receiver: { id: string; name: string; phone: string | null; status: string; connected: boolean } | null;
};

type Limits = { daily: number | null; pending: number; ttlSeconds: number };

type Overview = {
  stats: { total: number; verified: number; pending: number; expired: number; failed: number; cancelled: number; today: number; successRate: number };
  settings: Settings;
  limits: Limits;
};

type LogRow = {
  verificationId: string;
  status: Status;
  requestedPhoneNumber: string | null;
  /** Masked by the server: the log is a list, not a place to read numbers out of. */
  phoneMasked: string | null;
  metadata: Record<string, string>;
  failureReason: string | null;
  createdAt: string;
  verifiedAt: string | null;
};

type StartResult = { verificationId: string; status: 'pending'; token: string; whatsappUrl: string; message: string; expiresAt: string };

const TONE: Record<Status, Tone> = {
  pending: 'progress',
  verified: 'good',
  expired: 'neutral',
  failed: 'critical',
  cancelled: 'warning',
};

const TTL_CHOICES = [120, 300, 600, 900, 1800, 3600];

export function VerificationPage() {
  const { t, fmt } = useI18n();
  const v = t.verification;
  const queryClient = useQueryClient();

  const overview = useQuery({ queryKey: [...qk.verification, 'overview'], queryFn: ({ signal }) => api<Overview>('/api/v1/verification/whatsapp/overview', { signal }) });
  const logs = useQuery({ queryKey: [...qk.verification, 'logs'], queryFn: ({ signal }) => api<{ logs: LogRow[] }>('/api/v1/verification/whatsapp/logs', { signal }) });
  const sessions = useQuery({ queryKey: qk.sessions, queryFn: ({ signal }) => api<Session[]>('/api/whatsapp-sessions', { signal }) });

  const settings = overview.data?.settings;
  const limits = overview.data?.limits;

  // Settings form, seeded from the server and re-seeded after every save.
  const [receiverId, setReceiverId] = useState('');
  const [ttl, setTtl] = useState('900');
  const [enabled, setEnabled] = useState(true);
  const [replyUnresolved, setReplyUnresolved] = useState(true);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSecret, setWebhookSecret] = useState<string | null>(null);
  const [webhookResult, setWebhookResult] = useState<{ ok: boolean; status: number | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!settings) return;
    setReceiverId(settings.receiver?.id ?? '');
    setTtl(String(settings.ttlSeconds));
    setEnabled(settings.enabled);
    setReplyUnresolved(settings.replyOnUnresolved);
    setWebhookUrl(settings.webhook.url ?? '');
  }, [settings]);

  const [phone, setPhone] = useState('');
  const [started, setStarted] = useState<StartResult | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: qk.verification });

  const save = useMutation({
    mutationFn: (opts?: { rotate?: boolean }) =>
      api<{ settings: Settings; webhookSecret?: string }>('/api/v1/verification/whatsapp/settings', {
        method: 'PATCH',
        body: {
          receiverSessionId: receiverId || null,
          ttlSeconds: Number(ttl),
          enabled,
          replyOnUnresolved: replyUnresolved,
          webhookUrl: webhookUrl.trim() || null,
          ...(opts?.rotate ? { rotateWebhookSecret: true } : {}),
        },
      }),
    onSuccess: (res) => {
      setError(null);
      setNotice(v.saved);
      if (res.webhookSecret) setWebhookSecret(res.webhookSecret);
      setWebhookResult(null);
      refresh();
    },
    onError: (err) => {
      setNotice(null);
      setError(errorMessage(err));
    },
  });

  const testWebhook = useMutation({
    mutationFn: () =>
      api<{ ok: boolean; status: number | null; error: string | null }>('/api/v1/verification/whatsapp/webhook/test', { method: 'POST' }),
    onSuccess: (res) => {
      setError(null);
      setNotice(null);
      setWebhookResult(res);
      refresh();
    },
    onError: (err) => {
      setWebhookResult(null);
      setError(errorMessage(err));
    },
  });

  const start = useMutation({
    mutationFn: () =>
      api<StartResult>('/api/v1/verification/whatsapp/start', {
        method: 'POST',
        body: { ...(phone.trim() ? { phoneNumber: phone.trim() } : {}), ...(limits ? { ttlSeconds: Math.min(Number(ttl), limits.ttlSeconds) } : {}) },
      }),
    onSuccess: (row) => {
      setError(null);
      setNotice(null);
      setStarted(row);
      setActiveId(row.verificationId);
      refresh();
    },
    onError: (err) => {
      setStarted(null);
      setActiveId(null);
      setError(errorMessage(err));
    },
  });

  const cancel = useMutation({
    mutationFn: (id: string) => api(`/api/v1/verification/whatsapp/cancel/${id}`, { method: 'POST' }),
    onSuccess: () => {
      setStarted(null);
      setActiveId(null);
      refresh();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  // One open request is watched while it is pending, so the page turns green the moment the message
  // arrives (the SSE event does the same for anyone else watching this page).
  const active = useQuery({
    queryKey: [...qk.verification, 'active', activeId ?? ''],
    queryFn: ({ signal }) => api<{ verificationId: string; status: Status; phoneNumber: string | null; failureReason: string | null }>(
      `/api/v1/verification/whatsapp/status/${activeId}`,
      { signal },
    ),
    enabled: Boolean(activeId),
    refetchInterval: (q) => (q.state.data?.status === 'pending' ? 3_000 : false),
  });

  const status = active.data?.status ?? started?.status ?? null;
  useEffect(() => {
    if (active.data && active.data.status !== 'pending') refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.data?.status]);

  const receiverOptions = (sessions.data ?? []).map((s) => ({
    value: s.id,
    label: (
      <span className="flex min-w-0 items-center gap-2">
        <Smartphone className="size-3.5 shrink-0 text-muted" />
        <span className="min-w-0 truncate">{s.name}</span>
        <span className="ltr shrink-0 text-xs text-muted">{s.phoneNumber ?? '—'}</span>
      </span>
    ),
  }));

  const ttlOptions = TTL_CHOICES.filter((sec) => !limits || sec <= limits.ttlSeconds).map((sec) => ({
    value: String(sec),
    label: sec < 60 ? v.seconds(sec) : v.minutes(Math.round(sec / 60)),
  }));

  if (overview.isError) return <LoadError error={overview.error} onRetry={() => void overview.refetch()} retrying={overview.isFetching} />;
  if (!overview.data) return <Loading className="py-24" />;

  const stats = overview.data.stats;
  const rows = logs.data?.logs ?? [];
  const canStart = Boolean(settings?.receiver?.connected) && settings?.enabled !== false;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <PageHeader title={v.title} description={v.description} />

      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {notice ? <SuccessNote>{notice}</SuccessNote> : null}

      {!settings?.receiver ? (
        <Card title={v.setupTitle} description={v.setupText} bodyClassName="space-y-4">
          <Select value={receiverId} onChange={setReceiverId} options={receiverOptions} label={v.receiver} aria-label={v.receiver} />
          <Button variant="brand" loading={save.isPending} disabled={!receiverId} onClick={() => save.mutate()}>
            {v.save}
          </Button>
        </Card>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={v.stats.verified} value={fmt.number.format(stats.verified)} icon={<CircleCheck className="size-4" />} tone="good" />
        <Stat label={v.stats.pending} value={fmt.number.format(stats.pending)} icon={<Clock className="size-4" />} tone="progress" />
        <Stat label={v.stats.today} value={fmt.number.format(stats.today)} icon={<ShieldCheck className="size-4" />} tone="info" />
        <Stat label={v.stats.successRate} value={`${Math.round(stats.successRate * 100)}%`} icon={<ShieldCheck className="size-4" />} tone="neutral" />
      </div>

      <Card title={v.receiverTitle} description={v.receiverText} bodyClassName="grid gap-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Select value={receiverId} onChange={setReceiverId} options={receiverOptions} label={v.receiver} aria-label={v.receiver} />
            {settings?.receiver ? (
              <p className="flex items-center gap-2 text-xs text-muted">
                <span className={cx('size-1.5 rounded-full', settings.receiver.connected ? 'bg-good' : 'bg-warning')} />
                {settings.receiver.connected ? v.connected : v.offline}
              </p>
            ) : null}
          </div>
          <Select value={ttl} onChange={setTtl} options={ttlOptions} label={v.ttl} aria-label={v.ttl} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Check label={v.enabledLabel} text={v.enabledText} checked={enabled} onChange={setEnabled} />
          <Check label={v.replyLabel} text={v.replyText} checked={replyUnresolved} onChange={setReplyUnresolved} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted">
            {v.limits(limits?.daily === null || limits?.daily === undefined ? v.unlimited : fmt.number.format(limits.daily), limits?.pending ?? 0)}
          </p>
          <Button variant="brand" loading={save.isPending} onClick={() => save.mutate()}>
            {v.save}
          </Button>
        </div>
      </Card>

      <Card title={v.webhook.title} description={v.webhook.text} bodyClassName="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <Field
            label={v.webhook.url}
            placeholder="https://example.com/webhooks/wa"
            className="ltr"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            inputMode="url"
            autoComplete="url"
          />
          <Button variant="brand" loading={save.isPending} onClick={() => save.mutate()}>
            {v.save}
          </Button>
        </div>
        <p className="text-xs leading-5 text-muted">{v.webhook.urlHint}</p>

        {webhookSecret ? (
          <div className="space-y-2 rounded-2xl border border-brand/40 bg-brand/5 p-4">
            <p className="text-sm font-medium">{v.webhook.secretOnce}</p>
            <CopyField value={webhookSecret} />
          </div>
        ) : settings?.webhook.hasSecret ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted">{v.webhook.secret}:</span>
            <code className="ltr rounded-md bg-raised px-2 py-1 font-mono text-xs">whsec_••••••••</code>
            <Button variant="outline" size="sm" loading={save.isPending} disabled={!webhookUrl.trim()} onClick={() => save.mutate({ rotate: true })}>
              {v.webhook.rotate}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted">{v.webhook.secretMissing}</p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="outline"
            icon={<Send className="size-4" />}
            loading={testWebhook.isPending}
            disabled={!settings?.webhook.url}
            onClick={() => testWebhook.mutate()}
          >
            {v.webhook.test}
          </Button>
          <a href="/guide/whatsapp-verification" target="_blank" rel="noreferrer" className="text-sm font-medium text-brand hover:text-brand-strong">
            {v.webhook.docs}
          </a>
          <span className="text-xs text-muted">
            {settings?.webhook.lastAt
              ? settings.webhook.lastStatus !== null && settings.webhook.lastStatus < 300
                ? v.webhook.lastOk(settings.webhook.lastStatus, fmt.timeAgo(settings.webhook.lastAt))
                : v.webhook.lastFailed(settings.webhook.lastError ?? '—', fmt.timeAgo(settings.webhook.lastAt))
              : v.webhook.never}
          </span>
        </div>
        {webhookResult ? (
          webhookResult.ok ? (
            <SuccessNote>{v.webhook.testOk(webhookResult.status ?? 200)}</SuccessNote>
          ) : (
            <ErrorNote>{v.webhook.testFailed(webhookResult.error ?? '—')}</ErrorNote>
          )
        ) : null}
      </Card>

      <Card title={v.tryTitle} description={v.tryText} bodyClassName="grid gap-5">
        <form
          className="grid gap-3"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            start.mutate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <Field
              label={v.phoneLabel}
              placeholder="+201012345678"
              className="ltr"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              inputMode="tel"
              autoComplete="tel"
            />
            <Button type="submit" variant="brand" icon={<MessageCircle className="size-4" />} loading={start.isPending} disabled={!canStart}>
              {v.start}
            </Button>
          </div>
          <p className="text-xs leading-5 text-muted">{v.phoneHint}</p>
        </form>

        {!canStart ? <p className="text-sm text-muted">{settings?.enabled === false ? v.disabledHint : v.noReceiverHint}</p> : null}

        {started ? (
          <div className="space-y-4 rounded-2xl border border-line bg-raised/30 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-medium">
                {v.token}
                <Badge tone={TONE[status ?? 'pending']}>{v.status[status ?? 'pending']}</Badge>
              </span>
              <span className="flex items-center gap-1 text-xs text-muted">
                <Clock className="size-3.5" />
                {v.expires(fmt.timeAgo(started.expiresAt))}
              </span>
            </div>
            <CopyField value={started.message} />
            {settings?.receiver?.phone ? (
              <p className="text-xs text-muted">
                {v.opensOn} <span className="ltr font-mono text-ink-2">{settings.receiver.phone}</span>
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <a href={started.whatsappUrl} target="_blank" rel="noreferrer" className={buttonClass('brand', 'md', 'gap-2')}>
                <MessageCircle className="size-4" />
                {v.openWhatsapp}
              </a>
              <Button variant="outline" icon={<X className="size-4" />} loading={cancel.isPending} onClick={() => cancel.mutate(started.verificationId)}>
                {v.cancel}
              </Button>
            </div>
            {status === 'verified' ? (
              <SuccessNote>
                {v.verifiedAs} <Phone value={active.data?.phoneNumber ?? null} />
              </SuccessNote>
            ) : null}
            {status === 'failed' && active.data?.failureReason ? <ErrorNote>{v.failures[active.data.failureReason] ?? active.data.failureReason}</ErrorNote> : null}
            {status === 'expired' ? <p className="text-sm text-muted">{v.expiredHint}</p> : null}
            {status === 'pending' && active.data?.failureReason ? (
              <p className="text-sm text-warning">{v.failures[active.data.failureReason] ?? active.data.failureReason}</p>
            ) : null}
            {status === 'pending' ? <p className="text-sm text-muted">{v.waiting}</p> : null}
          </div>
        ) : null}

        <div className="grid gap-3">
          <Step n={1} title={v.steps.one.title} text={v.steps.one.text} />
          <Step n={2} title={v.steps.two.title} text={v.steps.two.text} />
          <Step n={3} title={v.steps.three.title} text={v.steps.three.text} />
        </div>
        <pre className="ltr overflow-x-auto rounded-xl border border-line bg-surface p-4 text-xs leading-6 text-ink-2">
          {`POST /api/v1/verification/whatsapp/start\n{"phoneNumber":"+201012345678"}\n\nGET  /api/v1/verification/whatsapp/status/:verificationId`}
        </pre>
      </Card>

      <Card title={v.logsTitle} description={v.logsText} bodyClassName="px-0">
        {logs.isError ? (
          <LoadError error={logs.error} onRetry={() => void logs.refetch()} retrying={logs.isFetching} className="mx-4" />
        ) : !logs.data ? (
          <Loading className="py-10" />
        ) : rows.length === 0 ? (
          <EmptyState icon={Inbox} title={v.emptyTitle} text={v.emptyText} />
        ) : (
          <div className="table-stack overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line">
                  <th className="h-10 px-4 text-start font-medium whitespace-nowrap text-muted">{v.cols.status}</th>
                  <th className="h-10 px-2 text-start font-medium whitespace-nowrap text-muted">{v.cols.number}</th>
                  <th className="h-10 px-2 text-start font-medium whitespace-nowrap text-muted">{v.cols.requested}</th>
                  <th className="h-10 px-2 text-start font-medium whitespace-nowrap text-muted">{v.cols.created}</th>
                  <th className="h-10 px-4 text-start font-medium whitespace-nowrap text-muted">{v.cols.verified}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.verificationId} className="border-b border-line/60 last:border-0">
                    <td className="p-4" data-label={v.cols.status}>
                      <Badge tone={TONE[row.status]}>{v.status[row.status]}</Badge>
                    </td>
                    <td className="p-2" data-label={v.cols.number}>
                      {row.phoneMasked ? <span className="ltr font-mono text-sm">{row.phoneMasked}</span> : <span className="text-faint">—</span>}
                    </td>
                    <td className="p-2" data-label={v.cols.requested}>
                      <Phone value={row.requestedPhoneNumber} />
                    </td>
                    <td className="p-2 whitespace-nowrap text-muted" data-label={v.cols.created}>
                      {fmt.timeAgo(row.createdAt)}
                    </td>
                    <td className="p-4 whitespace-nowrap text-muted" data-label={v.cols.verified}>
                      {row.verifiedAt ? fmt.timeAgo(row.verifiedAt) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function Stat({ label, value, icon, tone }: { label: string; value: string; icon: ReactNode; tone: Tone }) {
  return (
    <div className="ui-panel flex items-center gap-3 p-4">
      <span className={cx('flex size-9 shrink-0 items-center justify-center rounded-full', TONES[tone].chip)}>{icon}</span>
      <span className="min-w-0">
        <span className="block text-xl font-semibold tabular-nums">{value}</span>
        <span className="block truncate text-xs text-muted">{label}</span>
      </span>
    </div>
  );
}

function Check({ label, text, checked, onChange }: { label: string; text: string; checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-line p-3 transition-colors hover:border-brand/40">
      <input type="checkbox" className="mt-0.5 size-4 accent-brand" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs leading-5 text-muted">{text}</span>
      </span>
    </label>
  );
}

function Step({ n, title, text }: { n: number; title: string; text: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand/10 text-sm font-semibold text-brand">{n}</span>
      <span className="min-w-0">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-sm leading-6 text-muted">{text}</span>
      </span>
    </div>
  );
}
