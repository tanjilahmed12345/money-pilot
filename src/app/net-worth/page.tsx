"use client";

import { useState, useMemo } from "react";
import dynamic from "next/dynamic";
import { useStore } from "@/store";
import { useShallowStore } from "@/hooks/useShallowStore";
import { Asset, Liability, AssetType, LiabilityType } from "@/types";
import { Card, CardTitle, CardValue } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { CurrencyInput } from "@/components/ui/CurrencyInput";
import { Select } from "@/components/ui/Select";
import { Modal } from "@/components/ui/Modal";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { Skeleton } from "@/components/ui/Skeleton";
import { amountToInput, validateAmount, focusFirstInvalid, formatCurrency, getCurrentMonth, getMonthName } from "@/utils";
import { useToast } from "@/components/ui/Toast";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";

const NetWorthChart = dynamic(
  () => import("@/components/charts/NetWorthChart").then((m) => m.NetWorthChart),
  { ssr: false, loading: () => <Skeleton className="h-[300px] w-full rounded-lg" /> }
);

const ASSET_ICONS: Record<AssetType, string> = {
  bank: "🏦", investment: "📈", property: "🏠", cash: "💵", other: "📦",
};
const LIABILITY_ICONS: Record<LiabilityType, string> = {
  loan: "📋", credit_card: "💳", mortgage: "🏠", other: "📦",
};

const ASSET_OPTIONS: { value: AssetType; label: string }[] = [
  { value: "bank", label: "Bank Account" },
  { value: "investment", label: "Investment" },
  { value: "property", label: "Property" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
];
const LIABILITY_OPTIONS: { value: LiabilityType; label: string }[] = [
  { value: "loan", label: "Loan" },
  { value: "credit_card", label: "Credit Card" },
  { value: "mortgage", label: "Mortgage" },
  { value: "other", label: "Other" },
];

export default function NetWorthPage() {
  const { assets, liabilities, netWorthSnapshots, currency } = useShallowStore((s) => ({
    assets: s.assets,
    liabilities: s.liabilities,
    netWorthSnapshots: s.netWorthSnapshots,
    currency: s.settings.currency,
  }));
  const addAsset = useStore((s) => s.addAsset);
  const updateAsset = useStore((s) => s.updateAsset);
  const addLiability = useStore((s) => s.addLiability);
  const updateLiability = useStore((s) => s.updateLiability);
  const takeSnapshot = useStore((s) => s.takeSnapshot);
  const { toast } = useToast();
  const { requestDelete, dialog: deleteDialog } = useUndoableDelete();

  const [assetModal, setAssetModal] = useState(false);
  const [liabilityModal, setLiabilityModal] = useState(false);
  const [editAsset, setEditAsset] = useState<Asset | null>(null);
  const [editLiability, setEditLiability] = useState<Liability | null>(null);

  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [assetType, setAssetType] = useState<AssetType>("bank");
  const [liabilityType, setLiabilityType] = useState<LiabilityType>("loan");

  const totalAssets = useMemo(() => assets.reduce((s, a) => s + a.amount, 0), [assets]);
  const totalLiabilities = useMemo(() => liabilities.reduce((s, l) => s + l.amount, 0), [liabilities]);
  const netWorth = totalAssets - totalLiabilities;

  // The first snapshot of each month is created on app load by
  // useEnsureNetWorthSnapshot (ClientLayout); edits below refresh the current month's snapshot.

  const clearError = (field: string) =>
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });

  /** Returns the parsed amount, or null after showing errors and focusing the first invalid field. */
  const validateForm = (ids: { name: string; amount: string }, nameMessage: string) => {
    const e: Record<string, string> = {};
    if (!name.trim()) e.name = nameMessage;
    const parsed = validateAmount(amount);
    if (!parsed.ok) e.amount = parsed.error;
    setErrors(e);
    focusFirstInvalid(e, ids);
    return Object.keys(e).length === 0 && parsed.ok ? parsed.value : null;
  };

  const openAddAsset = () => {
    setErrors({});
    setEditAsset(null); setName(""); setAmount(""); setAssetType("bank");
    setAssetModal(true);
  };
  const openEditAsset = (a: Asset) => {
    setErrors({});
    setEditAsset(a); setName(a.name); setAmount(amountToInput(a.amount)); setAssetType(a.type);
    setAssetModal(true);
  };
  const saveAsset = () => {
    const value = validateForm({ name: "asset-name", amount: "asset-amount" }, "Enter a name for the asset");
    if (value === null) return;
    const data = { name: name.trim(), amount: value, type: assetType, icon: ASSET_ICONS[assetType] };
    if (editAsset) {
      updateAsset(editAsset.id, data);
      toast("Asset updated");
    } else {
      addAsset(data);
      toast("Asset added");
    }
    setAssetModal(false);
    takeSnapshot(getCurrentMonth());
  };

  const openAddLiability = () => {
    setErrors({});
    setEditLiability(null); setName(""); setAmount(""); setLiabilityType("loan");
    setLiabilityModal(true);
  };
  const openEditLiability = (l: Liability) => {
    setErrors({});
    setEditLiability(l); setName(l.name); setAmount(amountToInput(l.amount)); setLiabilityType(l.type);
    setLiabilityModal(true);
  };
  const saveLiability = () => {
    const value = validateForm({ name: "liability-name", amount: "liability-amount" }, "Enter a name for the liability");
    if (value === null) return;
    const data = { name: name.trim(), amount: value, type: liabilityType, icon: LIABILITY_ICONS[liabilityType] };
    if (editLiability) {
      updateLiability(editLiability.id, data);
      toast("Liability updated");
    } else {
      addLiability(data);
      toast("Liability added");
    }
    setLiabilityModal(false);
    takeSnapshot(getCurrentMonth());
  };

  // The net-worth snapshot follows the data: after the delete and again after an Undo.
  const snapshotNow = () => takeSnapshot(getCurrentMonth());

  const handleDeleteAsset = (id: string) => {
    requestDelete("asset", id, assets.find((a) => a.id === id)?.name ?? "this asset", { onChange: snapshotNow });
  };

  const handleDeleteLiability = (id: string) => {
    requestDelete("liability", id, liabilities.find((l) => l.id === id)?.name ?? "this liability", { onChange: snapshotNow });
  };

  const hasData = assets.length > 0 || liabilities.length > 0;

  return (
    <div className="space-y-6">
      {deleteDialog}
      {/* Summary */}
      {hasData && (
        <div id="networth-summary" className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
          <Card id="total-assets">
            <CardTitle>Total Assets</CardTitle>
            <CardValue className="mt-2">
              <span className="text-[var(--success-text)] tabular-nums">{formatCurrency(totalAssets, currency, { compact: true })}</span>
            </CardValue>
          </Card>
          <Card id="total-liabilities">
            <CardTitle>Total Liabilities</CardTitle>
            <CardValue className="mt-2">
              <span className="text-[var(--danger-text)] tabular-nums">{formatCurrency(totalLiabilities, currency, { compact: true })}</span>
            </CardValue>
          </Card>
          <Card id="net-worth-value">
            <CardTitle>Net Worth</CardTitle>
            <CardValue className="mt-2">
              <span style={{ color: netWorth >= 0 ? "var(--success-text)" : "var(--danger-text)" }} className="tabular-nums">
                {formatCurrency(Math.abs(netWorth), currency, { compact: true })}
                {netWorth < 0 && " (negative)"}
              </span>
            </CardValue>
          </Card>
        </div>
      )}

      {/* Chart */}
      {netWorthSnapshots.length > 1 && (
        <Card id="networth-chart">
          <h2 className="text-lg font-semibold text-[var(--card-foreground)] mb-4">Net Worth Over Time</h2>
          <NetWorthChart />
        </Card>
      )}

      {!hasData && (
        <EmptyState
          icon="💰"
          title="Track your net worth"
          description="Add your assets and liabilities to see your financial picture"
          action={{ label: "Add Asset", onClick: openAddAsset }}
        />
      )}

      {/* Assets */}
      <div id="assets-section">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-semibold text-[var(--foreground)]">Assets</h2>
          <Button size="sm" onClick={openAddAsset}>+ Add Asset</Button>
        </div>
        {assets.length === 0 ? (
          <Card>
            <p className="text-sm text-[var(--muted-foreground)] text-center py-4">No assets added yet</p>
          </Card>
        ) : (
          <div className="space-y-2">
            {assets.map((a) => (
              <div key={a.id} className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 sm:px-4 py-3">
                <div className="flex items-center gap-3">
                  <span className="text-xl shrink-0">{a.icon}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-[var(--card-foreground)] truncate">{a.name}</p>
                    <Badge color="var(--success)">{ASSET_OPTIONS.find((o) => o.value === a.type)?.label || a.type}</Badge>
                  </div>
                  <span className="text-sm font-bold text-[var(--success-text)] tabular-nums whitespace-nowrap shrink-0">
                    {formatCurrency(a.amount, currency, { compact: true })}
                  </span>
                </div>
                <div className="flex items-center justify-end gap-1 mt-2 pt-2 border-t border-[var(--border)] sm:mt-0 sm:pt-0 sm:border-t-0">
                  <Button variant="ghost" size="sm" onClick={() => openEditAsset(a)} aria-label={`Edit asset ${a.name}`} className="min-h-10 min-w-10">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                    </svg>
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => handleDeleteAsset(a.id)} aria-label={`Delete asset ${a.name}`} className="min-h-10 min-w-10">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--destructive)" strokeWidth="2">
                      <path d="M18 6L6 18M6 6l12 12" />
                    </svg>
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Liabilities */}
      <div id="liabilities-section">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-semibold text-[var(--foreground)]">Liabilities</h2>
          <Button size="sm" variant="secondary" onClick={openAddLiability}>+ Add Liability</Button>
        </div>
        {liabilities.length === 0 ? (
          <Card>
            <p className="text-sm text-[var(--muted-foreground)] text-center py-4">No liabilities added yet</p>
          </Card>
        ) : (
          <div className="space-y-2">
            {liabilities.map((l) => (
              <div key={l.id} className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 sm:px-4 py-3">
                <div className="flex items-center gap-3">
                  <span className="text-xl shrink-0">{l.icon}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-[var(--card-foreground)] truncate">{l.name}</p>
                    <Badge color="var(--destructive)">{LIABILITY_OPTIONS.find((o) => o.value === l.type)?.label || l.type}</Badge>
                  </div>
                  <span className="text-sm font-bold text-[var(--danger-text)] tabular-nums whitespace-nowrap shrink-0">
                    {formatCurrency(l.amount, currency, { compact: true })}
                  </span>
                </div>
                <div className="flex items-center justify-end gap-1 mt-2 pt-2 border-t border-[var(--border)] sm:mt-0 sm:pt-0 sm:border-t-0">
                  <Button variant="ghost" size="sm" onClick={() => openEditLiability(l)} aria-label={`Edit liability ${l.name}`} className="min-h-10 min-w-10">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                    </svg>
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => handleDeleteLiability(l.id)} aria-label={`Delete liability ${l.name}`} className="min-h-10 min-w-10">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--destructive)" strokeWidth="2">
                      <path d="M18 6L6 18M6 6l12 12" />
                    </svg>
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Asset Modal */}
      <Modal open={assetModal} onClose={() => setAssetModal(false)} title={editAsset ? "Edit Asset" : "Add Asset"}>
        <div className="space-y-4">
          <Input label="Name" id="asset-name" value={name} onChange={(e) => { setName(e.target.value); clearError("name"); }} placeholder="e.g., Savings Account" error={errors.name} />
          <CurrencyInput label="Value" id="asset-amount" value={amount} onChange={(v) => { setAmount(v); clearError("amount"); }} error={errors.amount} />
          <Select label="Type" id="asset-type" value={assetType} onChange={(e) => setAssetType(e.target.value as AssetType)} options={ASSET_OPTIONS} />
          <div className="flex gap-3 pt-2">
            <Button variant="secondary" onClick={() => setAssetModal(false)} className="flex-1">Cancel</Button>
            <Button onClick={saveAsset} className="flex-1">{editAsset ? "Update" : "Add"} Asset</Button>
          </div>
        </div>
      </Modal>

      {/* Liability Modal */}
      <Modal open={liabilityModal} onClose={() => setLiabilityModal(false)} title={editLiability ? "Edit Liability" : "Add Liability"}>
        <div className="space-y-4">
          <Input label="Name" id="liability-name" value={name} onChange={(e) => { setName(e.target.value); clearError("name"); }} placeholder="e.g., Car Loan" error={errors.name} />
          <CurrencyInput label="Amount Owed" id="liability-amount" value={amount} onChange={(v) => { setAmount(v); clearError("amount"); }} error={errors.amount} />
          <Select label="Type" id="liability-type" value={liabilityType} onChange={(e) => setLiabilityType(e.target.value as LiabilityType)} options={LIABILITY_OPTIONS} />
          <div className="flex gap-3 pt-2">
            <Button variant="secondary" onClick={() => setLiabilityModal(false)} className="flex-1">Cancel</Button>
            <Button onClick={saveLiability} className="flex-1">{editLiability ? "Update" : "Add"} Liability</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
