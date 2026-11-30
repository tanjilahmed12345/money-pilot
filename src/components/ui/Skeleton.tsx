"use client";

import { cn } from "@/utils";
import { getSkeletonVariant, type SkeletonVariant } from "./skeletonVariant";

interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "motion-safe:animate-pulse rounded-lg bg-[var(--secondary)]",
        className
      )}
    />
  );
}

export function StatCardSkeleton() {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5">
      <div className="flex items-center justify-between">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-8 rounded-lg" />
      </div>
      <Skeleton className="mt-4 h-7 w-32" />
    </div>
  );
}

export function TransactionSkeleton() {
  return (
    <div className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--card)] px-4 py-3">
      <div className="flex items-center gap-3">
        <Skeleton className="h-10 w-10 rounded-lg" />
        <div>
          <Skeleton className="h-4 w-28 mb-2" />
          <Skeleton className="h-3 w-20" />
        </div>
      </div>
      <Skeleton className="h-4 w-16" />
    </div>
  );
}

export function ChartSkeleton() {
  return (
    <div className="h-[350px] rounded-xl border border-[var(--border)] bg-[var(--card)] p-5">
      <Skeleton className="h-5 w-36 mb-6" />
      <Skeleton className="h-[280px] w-full rounded-lg" />
    </div>
  );
}

export function StatsBarSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4">
          <Skeleton className="h-3 w-20 mb-2" />
          <Skeleton className="h-5 w-16" />
        </div>
      ))}
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <div className="space-y-6">
      <div>
        <Skeleton className="h-7 w-36" />
        <Skeleton className="mt-2 h-4 w-48" />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <StatCardSkeleton key={i} />
        ))}
      </div>
      <StatsBarSkeleton />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5">
          <Skeleton className="h-5 w-40 mb-4" />
          <div className="space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <TransactionSkeleton key={i} />
            ))}
          </div>
        </div>
        <div className="space-y-6">
          <ChartSkeleton />
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5">
            <Skeleton className="h-5 w-44 mb-4" />
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="mb-3">
                <Skeleton className="h-4 w-full mb-2" />
                <Skeleton className="h-2 w-full rounded-full" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function PageHeaderSkeleton() {
  return (
    <div>
      <Skeleton className="h-7 w-36" />
      <Skeleton className="mt-2 h-4 w-48" />
    </div>
  );
}

export function ListSkeleton() {
  return (
    <div className="space-y-6">
      <PageHeaderSkeleton />
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-10 w-full sm:w-64" />
        <Skeleton className="h-10 w-28" />
        <Skeleton className="h-10 w-28" />
      </div>
      <div className="space-y-3">
        {Array.from({ length: 8 }).map((_, i) => (
          <TransactionSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}

export function CardGridSkeleton() {
  return (
    <div className="space-y-6">
      <PageHeaderSkeleton />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="mt-4 h-7 w-24" />
            <Skeleton className="mt-4 h-2 w-full rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function ChartsPageSkeleton() {
  return (
    <div className="space-y-6">
      <PageHeaderSkeleton />
      <StatsBarSkeleton />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <ChartSkeleton />
        <ChartSkeleton />
      </div>
    </div>
  );
}

export function GenericSkeleton() {
  return (
    <div className="space-y-6">
      <PageHeaderSkeleton />
      <div className="space-y-4 rounded-xl border border-[var(--border)] bg-[var(--card)] p-6">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    </div>
  );
}

const SKELETONS: Record<SkeletonVariant, () => React.ReactNode> = {
  dashboard: () => <DashboardSkeleton />,
  list: () => <ListSkeleton />,
  cards: () => <CardGridSkeleton />,
  charts: () => <ChartsPageSkeleton />,
  generic: () => <GenericSkeleton />,
};

// Route-aware loading placeholder. The variant comes from the pathname so a hard load
// of /transactions does not flash the dashboard layout.
export function PageSkeleton({ pathname }: { pathname: string | null | undefined }) {
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">Loading</span>
      {SKELETONS[getSkeletonVariant(pathname)]()}
    </div>
  );
}
