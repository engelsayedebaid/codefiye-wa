import { type ReactNode, useState } from 'react';
import { Check, Copy } from '../icons';
import { useI18n } from '../i18n';
import { cx } from '../ui';

/** Shared building blocks of the public documentation pages (`/guide`, `/guide/whatsapp-verification`). */

export type CodeLang = 'nodejs' | 'php' | 'python' | 'curl' | 'flutter';

export const CODE_LANGS: { id: CodeLang; label: string }[] = [
  { id: 'nodejs', label: 'Node.js' },
  { id: 'php', label: 'PHP / Laravel' },
  { id: 'python', label: 'Python' },
  { id: 'flutter', label: 'Flutter' },
  { id: 'curl', label: 'cURL' },
];

/** Copy with `backticks` around code: those parts render as inline code, left-to-right inside Arabic. */
export function Rich({ text }: { text: string }) {
  const parts = text.split('`');
  return (
    <>
      {parts.map((part, i) =>
        i % 2 ? (
          <code key={i} className="ltr rounded-md border border-line bg-raised/60 px-1.5 py-px font-mono text-[0.85em] whitespace-nowrap text-ink">
            {part}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}

export function CodeBlock({ title, code }: { title: string; code: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div dir="ltr" className="mt-4 overflow-hidden rounded-xl border border-white/10 bg-[#0a0e0d] text-[#e5e7eb] shadow-[0_24px_60px_-36px_rgb(0_0_0/0.8)]">
      <div className="flex items-center justify-between gap-3 border-b border-white/10 bg-white/[0.03] px-4 py-2 text-xs text-white/60">
        <bdi className="truncate font-mono">{title}</bdi>
        <button
          type="button"
          onClick={copy}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs text-white/70 transition hover:bg-white/10 hover:text-white"
        >
          {copied ? <Check className="size-3.5 text-[#34d399]" /> : <Copy className="size-3.5" />}
          <span>{copied ? t.guide.codeSection.copied : t.guide.codeSection.copy}</span>
        </button>
      </div>
      <pre className="code-scroll overflow-x-auto p-4 font-mono text-[13px] leading-6">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function LangTabs({
  value,
  onChange,
  className,
  langs = CODE_LANGS,
}: {
  value: CodeLang;
  onChange: (lang: CodeLang) => void;
  className?: string;
  langs?: { id: CodeLang; label: string }[];
}) {
  return (
    <div role="tablist" dir="ltr" className={cx('inline-flex max-w-full flex-wrap gap-1 rounded-lg border border-line bg-surface/60 p-1', className)}>
      {langs.map((l) => (
        <button
          key={l.id}
          type="button"
          role="tab"
          aria-selected={value === l.id}
          onClick={() => onChange(l.id)}
          className={cx(
            'cursor-pointer rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
            value === l.id ? 'bg-card text-ink shadow-xs ring-1 ring-line' : 'text-muted hover:text-ink',
          )}
        >
          {l.label}
        </button>
      ))}
    </div>
  );
}

export function DocSection({ id, title, lead, children }: { id: string; title: string; lead?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24">
      <h2 className="group flex items-baseline gap-2 text-2xl font-semibold tracking-tight sm:text-[1.75rem]">
        <span>
          <Rich text={title} />
        </span>
        <a href={`#${id}`} aria-hidden tabIndex={-1} className="text-lg text-faint opacity-0 transition-opacity group-hover:opacity-100 hover:text-brand">
          #
        </a>
      </h2>
      {lead && (
        <p className="mt-3 leading-relaxed text-ink-2">
          <Rich text={lead} />
        </p>
      )}
      {children}
    </section>
  );
}
