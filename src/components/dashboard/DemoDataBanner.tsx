"use client";

interface DemoDataBannerProps {
  onRemove: () => void;
}

export function DemoDataBanner({ onRemove }: DemoDataBannerProps) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-4 py-3"
    >
      <p className="text-sm text-[var(--foreground)]">
        You&apos;re viewing demo data
        <span className="text-[var(--muted-foreground)]"> — it is sample data, not your own.</span>
      </p>
      <button
        type="button"
        onClick={onRemove}
        className="rounded-lg bg-[var(--card)] px-3 py-1.5 text-sm font-medium text-[var(--foreground)] ring-1 ring-[var(--border)] transition-all hover:bg-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]"
      >
        Remove demo data
      </button>
    </div>
  );
}
