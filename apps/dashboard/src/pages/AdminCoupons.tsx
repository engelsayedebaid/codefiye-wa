import {
  type CouponDiscountType,
  type CouponRedemptionStatus,
  generateCouponCode,
  normalizeCouponCode,
} from '@wa/shared/coupons';
import { CUSTOMER_PLAN_IDS } from '@wa/shared/plan-pricing';
import { PAYMENT_MONTHS } from '@wa/shared/payments';
import { getPlan, PLANS } from '@wa/shared/plans';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BadgePercent,
  Check,
  CircleCheck,
  Coins,
  Copy,
  History,
  Pencil,
  Plus,
  Shuffle,
  Ticket,
  Trash2,
} from '../icons';
import { type FormEvent, type ReactNode, useState } from 'react';
import { api, errorMessage } from '../api';
import { useI18n } from '../i18n';
import { qk } from '../queries';
import {
  Badge,
  Button,
  Card,
  cx,
  EmptyState,
  ErrorNote,
  Field,
  Loading,
  LoadError,
  Modal,
  Select,
  TONES,
  type Tone,
  usePlanName,
} from '../ui';

type CouponState = 'active' | 'disabled' | 'scheduled' | 'expired' | 'exhausted';

export type AdminCoupon = {
  id: string;
  code: string;
  description: string | null;
  discountType: CouponDiscountType;
  discountValue: number;
  allowedPlans: string[];
  minMonths: number;
  maxRedemptions: number | null;
  maxPerWorkspace: number | null;
  firstPurchaseOnly: boolean;
  allowOnSale: boolean;
  startsAt: string | null;
  expiresAt: string | null;
  enabled: boolean;
  state: CouponState;
  redeemedCount: number;
  reservedCount: number;
  totalDiscountUsd: number;
  totalDiscountEgp: number;
  createdAt: string;
  updatedAt: string;
};

type RedemptionRow = {
  id: string;
  status: CouponRedemptionStatus;
  workspace: { id: string; name: string };
  ownerEmail: string | null;
  planId: string;
  months: number;
  subtotalUsd: number;
  discountUsd: number;
  discountEgp: number | null;
  finalEgp: number | null;
  createdAt: string;
  redeemedAt: string | null;
};

const STATE_TONE: Record<CouponState, Tone> = {
  active: 'good',
  disabled: 'neutral',
  scheduled: 'info',
  expired: 'warning',
  exhausted: 'critical',
};

const REDEMPTION_TONE: Record<CouponRedemptionStatus, Tone> = {
  redeemed: 'good',
  reserved: 'progress',
  released: 'neutral',
};

function toLocalDateInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function endOfDayIso(dateStr: string): string | null {
  if (!dateStr.trim()) return null;
  const d = new Date(`${dateStr.trim()}T23:59:59.000Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function AdminCoupons() {
  const { t, fmt } = useI18n();
  const c = t.admin.coupons;
  const p = t.subscription.payment;
  const planName = usePlanName();
  const queryClient = useQueryClient();

  const list = useQuery({
    queryKey: qk.admin.coupons,
    queryFn: ({ signal }) => api<AdminCoupon[]>('/api/admin/coupons', { signal }),
  });

  const [editing, setEditing] = useState<AdminCoupon | 'new' | null>(null);
  const [historyFor, setHistoryFor] = useState<AdminCoupon | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [topError, setTopError] = useState<string | null>(null);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: qk.admin.coupons });

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api<AdminCoupon>(`/api/admin/coupons/${id}`, { method: 'PATCH', body: { enabled } }),
    onSuccess: () => {
      setTopError(null);
      refresh();
    },
    onError: (err) => setTopError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/admin/coupons/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setTopError(null);
      refresh();
    },
    onError: (err) => setTopError(errorMessage(err)),
  });

  const copyCode = (coupon: AdminCoupon) => {
    void navigator.clipboard?.writeText(coupon.code);
    setCopiedId(coupon.id);
    setTimeout(() => setCopiedId((prev) => (prev === coupon.id ? null : prev)), 1600);
  };

  if (list.isError) return <LoadError error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />;
  if (!list.data) return <Loading className="py-20" />;

  const items = list.data;
  const activeCount = items.filter((i) => i.state === 'active').length;
  const totalRedeemed = items.reduce((sum, i) => sum + i.redeemedCount, 0);
  const totalSavedEgp = items.reduce((sum, i) => sum + i.totalDiscountEgp, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">{c.title}</h2>
          <p className="max-w-2xl text-sm text-muted">{c.description}</p>
        </div>
        <Button variant="brand" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
          {c.create}
        </Button>
      </div>

      {topError && <ErrorNote>{topError}</ErrorNote>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard label={c.stats.total} value={fmt.number.format(items.length)} icon={<Ticket className="size-4" />} tone="info" />
        <MetricCard label={c.stats.active} value={fmt.number.format(activeCount)} icon={<CircleCheck className="size-4" />} tone="good" />
        <MetricCard label={c.stats.redeemed} value={fmt.number.format(totalRedeemed)} icon={<BadgePercent className="size-4" />} tone="progress" />
        <MetricCard label={c.stats.savedEgp} value={p.egp(totalSavedEgp)} icon={<Coins className="size-4" />} tone="neutral" />
      </div>

      <Card bodyClassName="px-0">
        {items.length === 0 ? (
          <EmptyState icon={Ticket} title={c.emptyTitle} text={c.emptyText} />
        ) : (
          <div className="table-stack overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line">
                  <th className="h-10 px-4 text-start font-medium whitespace-nowrap text-muted">{c.cols.code}</th>
                  <th className="h-10 px-3 text-start font-medium whitespace-nowrap text-muted">{c.cols.discount}</th>
                  <th className="h-10 px-3 text-start font-medium whitespace-nowrap text-muted">{c.cols.rules}</th>
                  <th className="h-10 px-3 text-start font-medium whitespace-nowrap text-muted">{c.cols.usage}</th>
                  <th className="h-10 px-3 text-start font-medium whitespace-nowrap text-muted">{c.cols.status}</th>
                  <th className="h-10 px-3 text-start font-medium whitespace-nowrap text-muted">{c.cols.expires}</th>
                  <th className="h-10 px-4 text-end font-medium whitespace-nowrap text-muted">{c.cols.actions}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <tr key={row.id} className="border-b border-line/60 last:border-0">
                    <td className="p-4" data-label={c.cols.code}>
                      <div className="flex items-center gap-2">
                        <code className="ltr rounded-lg border border-brand/25 bg-brand/8 px-2.5 py-1 font-mono text-xs font-bold tracking-wider text-brand">
                          {row.code}
                        </code>
                        <button
                          type="button"
                          onClick={() => copyCode(row)}
                          title={c.copy}
                          aria-label={c.copy}
                          className="rounded-md p-1 text-muted transition-colors hover:bg-raised hover:text-ink"
                        >
                          {copiedId === row.id ? <Check className="size-3.5 text-good" /> : <Copy className="size-3.5" />}
                        </button>
                      </div>
                      {row.description && <p className="mt-1 text-xs text-muted">{row.description}</p>}
                    </td>

                    <td className="p-3 font-semibold whitespace-nowrap" data-label={c.cols.discount}>
                      {row.discountType === 'percent' ? c.offPercent(row.discountValue) : c.offUsd(row.discountValue)}
                    </td>

                    <td className="p-3 text-xs text-muted" data-label={c.cols.rules}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {row.allowedPlans.length > 0 ? (
                          row.allowedPlans.map((pid) => (
                            <Badge key={pid} tone="neutral">
                              {planName(getPlan(pid))}
                            </Badge>
                          ))
                        ) : (
                          <span>{c.fields.allPlans.split('(')[0]}</span>
                        )}
                        {row.minMonths > 1 && <Badge tone="info">{c.minDuration(row.minMonths)}</Badge>}
                        {row.firstPurchaseOnly && <Badge tone="warning">{c.fields.firstPurchaseOnly}</Badge>}
                      </div>
                    </td>

                    <td className="p-3 tabular-nums" data-label={c.cols.usage}>
                      <span className="font-semibold">{fmt.number.format(row.redeemedCount)}</span>
                      <span className="text-muted">
                        {' / '}
                        {row.maxRedemptions === null ? '∞' : fmt.number.format(row.maxRedemptions)}
                      </span>
                      {row.totalDiscountEgp > 0 && (
                        <span className="ltr block text-xs text-muted">{p.egp(row.totalDiscountEgp)}</span>
                      )}
                    </td>

                    <td className="p-3 whitespace-nowrap" data-label={c.cols.status}>
                      <Badge tone={STATE_TONE[row.state]}>{c.states[row.state]}</Badge>
                    </td>

                    <td className="p-3 text-xs whitespace-nowrap text-muted" data-label={c.cols.expires}>
                      {row.expiresAt ? fmt.date(row.expiresAt) : c.unlimited}
                    </td>

                    <td className="p-4 text-end whitespace-nowrap" data-label={c.cols.actions}>
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <Button variant="ghost" size="sm" icon={<History className="size-3.5" />} onClick={() => setHistoryFor(row)}>
                          {c.history}
                        </Button>
                        <Button variant="ghost" size="sm" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(row)}>
                          {c.edit}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          loading={toggle.isPending && toggle.variables?.id === row.id}
                          onClick={() => toggle.mutate({ id: row.id, enabled: !row.enabled })}
                        >
                          {row.enabled ? c.disable : c.enable}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Trash2 className="size-3.5 text-critical" />}
                          aria-label={c.delete}
                          loading={remove.isPending && remove.variables === row.id}
                          onClick={() => {
                            if (window.confirm(c.deleteConfirm(row.code))) remove.mutate(row.id);
                          }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {editing && (
        <CouponEditorModal
          initial={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}

      {historyFor && <CouponHistoryModal coupon={historyFor} onClose={() => setHistoryFor(null)} />}
    </div>
  );
}

function MetricCard({ label, value, icon, tone }: { label: string; value: string; icon: ReactNode; tone: Tone }) {
  return (
    <div className="ui-panel flex items-center gap-3 p-4">
      <span className={cx('flex size-9 shrink-0 items-center justify-center rounded-full', TONES[tone].chip)}>{icon}</span>
      <span className="min-w-0">
        <span className="ltr block truncate text-xl font-semibold tabular-nums">{value}</span>
        <span className="block truncate text-xs text-muted">{label}</span>
      </span>
    </div>
  );
}

function CouponEditorModal({
  initial,
  onClose,
  onSaved,
}: {
  initial: AdminCoupon | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const c = t.admin.coupons;
  const f = c.fields;
  const p = t.subscription.payment;
  const planName = usePlanName();

  const [code, setCode] = useState(initial?.code ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [discountType, setDiscountType] = useState<CouponDiscountType>(initial?.discountType ?? 'percent');
  const [discountValue, setDiscountValue] = useState(String(initial?.discountValue ?? 25));
  const [allowedPlans, setAllowedPlans] = useState<string[]>(initial?.allowedPlans ?? []);
  const [minMonths, setMinMonths] = useState(String(initial?.minMonths ?? 1));
  const [maxRedemptions, setMaxRedemptions] = useState(initial?.maxRedemptions !== null && initial?.maxRedemptions !== undefined ? String(initial.maxRedemptions) : '');
  const [maxPerWorkspace, setMaxPerWorkspace] = useState(
    initial ? (initial.maxPerWorkspace !== null ? String(initial.maxPerWorkspace) : '') : '1',
  );
  const [expiresDate, setExpiresDate] = useState(toLocalDateInput(initial?.expiresAt ?? null));
  const [firstPurchaseOnly, setFirstPurchaseOnly] = useState(initial?.firstPurchaseOnly ?? false);
  const [allowOnSale, setAllowOnSale] = useState(initial?.allowOnSale ?? true);
  const [errText, setErrText] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const expiresAt = endOfDayIso(expiresDate);
      const maxRed = maxRedemptions.trim() ? Number(maxRedemptions) : null;
      const maxWs = maxPerWorkspace.trim() ? Number(maxPerWorkspace) : null;
      if (initial) {
        return api<AdminCoupon>(`/api/admin/coupons/${initial.id}`, {
          method: 'PATCH',
          body: {
            description: description.trim() || null,
            allowedPlans,
            minMonths: Number(minMonths),
            maxRedemptions: maxRed,
            maxPerWorkspace: maxWs,
            firstPurchaseOnly,
            allowOnSale,
            expiresAt,
          },
        });
      }
      return api<AdminCoupon>('/api/admin/coupons', {
        method: 'POST',
        body: {
          code: normalizeCouponCode(code),
          description: description.trim() || null,
          discountType,
          discountValue: Number(discountValue),
          allowedPlans,
          minMonths: Number(minMonths),
          maxRedemptions: maxRed,
          maxPerWorkspace: maxWs,
          firstPurchaseOnly,
          allowOnSale,
          expiresAt,
          enabled: true,
        },
      });
    },
    onSuccess: onSaved,
    onError: (err) => setErrText(errorMessage(err)),
  });

  const togglePlan = (id: string) => {
    setAllowedPlans((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <Modal title={initial ? c.editTitle(initial.code) : c.createTitle} onClose={onClose} size="lg">
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setErrText(null);
          save.mutate();
        }}
      >
        {!initial && (
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <Field
              label={f.code}
              hint={f.codeHint}
              dir="ltr"
              className="font-mono tracking-wider uppercase"
              value={code}
              onChange={(e) => setCode(normalizeCouponCode(e.target.value))}
              placeholder="LAUNCH30"
              required
            />
            <Button type="button" variant="outline" icon={<Shuffle className="size-4" />} onClick={() => setCode(generateCouponCode('WA', 6))}>
              {c.generate}
            </Button>
          </div>
        )}

        <Field
          label={f.description}
          placeholder={f.descriptionPlaceholder}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={240}
        />

        {!initial && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label={f.discountType}
              value={discountType}
              onChange={setDiscountType}
              options={[
                { value: 'percent', label: f.types.percent },
                { value: 'fixed_usd', label: f.types.fixed_usd },
              ]}
            />
            <Field
              label={discountType === 'percent' ? f.discountValuePercent : f.discountValueUsd}
              type="number"
              dir="ltr"
              min={discountType === 'percent' ? 1 : 0.5}
              max={discountType === 'percent' ? 100 : 10000}
              step={discountType === 'percent' ? 1 : '0.5'}
              value={discountValue}
              onChange={(e) => setDiscountValue(e.target.value)}
              required
            />
          </div>
        )}

        <div className="space-y-2">
          <span className="block text-sm font-medium">{f.allowedPlans}</span>
          <div className="flex flex-wrap gap-2">
            {CUSTOMER_PLAN_IDS.map((id) => {
              const checked = allowedPlans.includes(id);
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => togglePlan(id)}
                  className={cx(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors',
                    checked ? 'border-brand bg-brand/12 text-brand' : 'border-line bg-card text-ink-2 hover:bg-raised',
                  )}
                >
                  {checked && <Check className="size-3" strokeWidth={3} />}
                  <span>{planName(PLANS[id])}</span>
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted">{f.allPlans}</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <Select
            label={f.minMonths}
            value={minMonths}
            onChange={setMinMonths}
            options={PAYMENT_MONTHS.map((m) => ({ value: String(m), label: p.months(m) }))}
          />
          <Field
            label={f.maxRedemptions}
            type="number"
            dir="ltr"
            min={1}
            placeholder={f.unlimitedPlaceholder}
            value={maxRedemptions}
            onChange={(e) => setMaxRedemptions(e.target.value)}
          />
          <Field
            label={f.maxPerWorkspace}
            type="number"
            dir="ltr"
            min={1}
            placeholder={f.unlimitedPlaceholder}
            value={maxPerWorkspace}
            onChange={(e) => setMaxPerWorkspace(e.target.value)}
          />
        </div>

        <Field
          label={f.expiresAt}
          type="date"
          dir="ltr"
          value={expiresDate}
          onChange={(e) => setExpiresDate(e.target.value)}
        />

        <div className="grid gap-2.5 sm:grid-cols-2">
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line p-3 hover:border-brand/40">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-brand"
              checked={firstPurchaseOnly}
              onChange={(e) => setFirstPurchaseOnly(e.target.checked)}
            />
            <span className="min-w-0">
              <span className="block text-xs font-semibold">{f.firstPurchaseOnly}</span>
              <span className="block text-[11px] leading-relaxed text-muted">{f.firstPurchaseHint}</span>
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line p-3 hover:border-brand/40">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-brand"
              checked={allowOnSale}
              onChange={(e) => setAllowOnSale(e.target.checked)}
            />
            <span className="min-w-0">
              <span className="block text-xs font-semibold">{f.allowOnSale}</span>
              <span className="block text-[11px] leading-relaxed text-muted">{f.allowOnSaleHint}</span>
            </span>
          </label>
        </div>

        {errText && <ErrorNote>{errText}</ErrorNote>}

        <div className="flex items-center justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {c.cancel}
          </Button>
          <Button type="submit" variant="brand" loading={save.isPending}>
            {save.isPending ? c.saving : c.save}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function CouponHistoryModal({ coupon, onClose }: { coupon: AdminCoupon; onClose: () => void }) {
  const { t, fmt } = useI18n();
  const c = t.admin.coupons;
  const p = t.subscription.payment;
  const planName = usePlanName();
  const history = useQuery({
    queryKey: qk.admin.couponRedemptions(coupon.id),
    queryFn: ({ signal }) => api<RedemptionRow[]>(`/api/admin/coupons/${coupon.id}/redemptions`, { signal }),
  });

  return (
    <Modal title={c.historyTitle(coupon.code)} onClose={onClose} size="lg">
      {history.isError ? (
        <LoadError error={history.error} onRetry={() => void history.refetch()} retrying={history.isFetching} />
      ) : !history.data ? (
        <Loading className="py-12" />
      ) : history.data.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted">{c.historyEmpty}</p>
      ) : (
        <div className="max-h-96 overflow-y-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-xs text-muted">
                <th className="py-2 text-start font-medium">{c.cols.workspace}</th>
                <th className="py-2 text-start font-medium">{c.cols.plan}</th>
                <th className="py-2 text-start font-medium">{c.cols.saved}</th>
                <th className="py-2 text-start font-medium">{c.cols.status}</th>
                <th className="py-2 text-end font-medium">{c.cols.date}</th>
              </tr>
            </thead>
            <tbody>
              {history.data.map((r) => (
                <tr key={r.id} className="border-b border-line/60 last:border-0">
                  <td className="py-2.5 pe-2">
                    <span className="block font-medium">{r.workspace.name}</span>
                    {r.ownerEmail && <span className="ltr block text-xs text-muted">{r.ownerEmail}</span>}
                  </td>
                  <td className="py-2.5 pe-2 text-xs">
                    {planName(getPlan(r.planId))} · {p.months(r.months)}
                  </td>
                  <td className="ltr py-2.5 pe-2 text-xs font-semibold tabular-nums">
                    {r.discountEgp !== null ? p.egp(r.discountEgp) : p.usd(r.discountUsd)}
                  </td>
                  <td className="py-2.5 pe-2">
                    <Badge tone={REDEMPTION_TONE[r.status]}>{c.redemptionStates[r.status]}</Badge>
                  </td>
                  <td className="py-2.5 text-end text-xs whitespace-nowrap text-muted">
                    {fmt.dateTime(r.redeemedAt ?? r.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
