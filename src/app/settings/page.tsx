"use client";

import { useState, useRef, useMemo } from "react";
import { useStore } from "@/store";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Currency, ThemeMode, Category } from "@/types";
import { CURRENCY_OPTIONS, DEFAULT_CATEGORIES } from "@/lib/constants";
import { countUsageOfAny, decideCategoryDelete, describeUsage } from "@/lib/category-usage";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { transactionsToCSV, downloadFile } from "@/utils";
import { useToast } from "@/components/ui/Toast";

export default function SettingsPage() {
  const {
    settings, setTheme, setCurrency, resetAll,
    transactions, importTransactions, budgets, recurringTransactions, savingsGoals,
    categories, addCategory, updateCategory, resetCategories, reassignCategoryAndDelete,
  } = useStore();

  const { toast } = useToast();
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmResetCats, setConfirmResetCats] = useState(false);
  // The category whose delete needs a decision (in use, or the last one), and where its rows move.
  const [guardCatId, setGuardCatId] = useState<string | null>(null);
  const [moveToId, setMoveToId] = useState("");
  const { requestDelete, dialog: deleteDialog } = useUndoableDelete();
  const [catModal, setCatModal] = useState(false);
  const [editCat, setEditCat] = useState<Category | null>(null);
  const [catName, setCatName] = useState("");
  const [catColor, setCatColor] = useState("#3b82f6");
  const [catIcon, setCatIcon] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleExportJSON = () => {
    const data = { transactions, categories, budgets, settings };
    downloadFile(JSON.stringify(data, null, 2), "money-pilot-data.json", "application/json");
    toast("Data exported as JSON");
  };

  const handleExportCSV = () => {
    downloadFile(transactionsToCSV(transactions), "transactions.csv", "text/csv");
    toast("Transactions exported as CSV");
  };

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const data = JSON.parse(ev.target?.result as string);
        if (data.transactions && Array.isArray(data.transactions)) {
          importTransactions(data.transactions);
          toast("Data imported successfully");
        }
      } catch {
        toast("Invalid JSON file", "error");
      }
    };
    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const openAddCat = () => {
    setEditCat(null);
    setCatName("");
    setCatColor("#3b82f6");
    setCatIcon("");
    setCatModal(true);
  };

  const openEditCat = (cat: Category) => {
    setEditCat(cat);
    setCatName(cat.name);
    setCatColor(cat.color);
    setCatIcon(cat.icon);
    setCatModal(true);
  };

  const saveCat = () => {
    if (!catName.trim() || !catIcon.trim()) return;
    if (editCat) {
      updateCategory(editCat.id, { name: catName.trim(), color: catColor, icon: catIcon.trim() });
      toast("Category updated");
    } else {
      addCategory({ name: catName.trim(), color: catColor, icon: catIcon.trim() });
      toast("Category added");
    }
    setCatModal(false);
  };

  const refs = { transactions, budgets, recurringTransactions, savingsGoals };

  // Delete a category: unused -> at once with Undo; in use or the last one -> a dialog first.
  const handleDeleteCategory = (cat: Category) => {
    const decision = decideCategoryDelete(categories, refs, cat.id);
    if (decision.action === "delete") {
      requestDelete("category", cat.id, cat.name);
      return;
    }
    setMoveToId(decision.action === "reassign" ? decision.target.id : "");
    setGuardCatId(cat.id);
  };

  const guardCat = guardCatId ? categories.find((c) => c.id === guardCatId) ?? null : null;
  const guardDecision = guardCat ? decideCategoryDelete(categories, refs, guardCat.id) : null;
  const guardTargets = guardCat ? categories.filter((c) => c.id !== guardCat.id) : [];
  const moveTarget = guardTargets.find((c) => c.id === moveToId) ?? guardTargets[0] ?? null;

  const closeGuard = () => setGuardCatId(null);
  const confirmGuard = () => {
    if (guardCat && moveTarget && reassignCategoryAndDelete(guardCat.id, moveTarget.id)) {
      toast(`Moved to ${moveTarget.name} and deleted ${guardCat.name}`);
    }
    closeGuard();
  };

  // Resetting removes every category that is not a default; count what still points at them.
  const resetImpact = useMemo(() => {
    const defaultIds = new Set(DEFAULT_CATEGORIES.map((c) => c.id));
    const removed = new Set(categories.filter((c) => !defaultIds.has(c.id)).map((c) => c.id));
    return { removedCount: removed.size, usage: countUsageOfAny({ transactions, budgets, recurringTransactions, savingsGoals }, removed) };
  }, [categories, transactions, budgets, recurringTransactions, savingsGoals]);

  return (
    <div className="space-y-6">
      {deleteDialog}
      {/* Appearance */}
      <Card id="appearance">
        <h2 className="text-lg font-semibold text-[var(--card-foreground)] mb-4">Appearance</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Select
            label="Theme"
            id="theme"
            value={settings.theme}
            onChange={(e) => setTheme(e.target.value as ThemeMode)}
            options={[
              { value: "system", label: "System Default" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
          <Select
            label="Currency"
            id="currency"
            value={settings.currency}
            onChange={(e) => setCurrency(e.target.value as Currency)}
            options={CURRENCY_OPTIONS.map((c) => ({ value: c.value, label: c.label }))}
          />
        </div>
      </Card>

      {/* Categories */}
      <Card id="categories-section">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-[var(--card-foreground)]">Categories</h2>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setConfirmResetCats(true)}>
              Reset
            </Button>
            <Button size="sm" onClick={openAddCat}>
              Add
            </Button>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {categories.map((cat) => (
            <div
              key={cat.id}
              className="flex items-center justify-between rounded-lg border border-[var(--border)] px-3 py-2"
            >
              <div className="flex items-center gap-2">
                <span
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-sm"
                  style={{ backgroundColor: `${cat.color}20` }}
                >
                  {cat.icon}
                </span>
                <span className="text-sm font-medium text-[var(--card-foreground)]">{cat.name}</span>
              </div>
              <div className="flex gap-1">
                <Button variant="ghost" size="sm" onClick={() => openEditCat(cat)} aria-label={`Edit category ${cat.name}`} className="min-h-10 min-w-10">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                  </svg>
                </Button>
                <Button variant="ghost" size="sm" onClick={() => handleDeleteCategory(cat)} aria-label={`Delete category ${cat.name}`} className="min-h-10 min-w-10">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--destructive)" strokeWidth="2">
                    <path d="M18 6L6 18M6 6l12 12" />
                  </svg>
                </Button>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* Data Management */}
      <Card id="data-management">
        <h2 className="text-lg font-semibold text-[var(--card-foreground)] mb-4">Data Management</h2>
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" onClick={handleExportJSON}>
            Export JSON
          </Button>
          <Button variant="secondary" onClick={handleExportCSV}>
            Export CSV
          </Button>
          <Button variant="secondary" onClick={() => fileInputRef.current?.click()}>
            Import JSON
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            onChange={handleImport}
            className="hidden"
          />
        </div>
      </Card>

      {/* Danger Zone */}
      <Card id="danger-zone" className="border-[var(--destructive)]/30">
        <h2 className="text-lg font-semibold text-[var(--danger-text)] mb-4">Danger Zone</h2>
        <p className="text-sm text-[var(--muted-foreground)] mb-4">
          This will permanently delete all your data including transactions, budgets, and settings.
        </p>
        <Button variant="danger" onClick={() => setConfirmReset(true)}>
          Reset All Data
        </Button>
      </Card>

      {/* Category Modal */}
      <Modal open={catModal} onClose={() => setCatModal(false)} title={editCat ? "Edit Category" : "Add Category"}>
        <div className="space-y-4">
          <Input
            label="Name"
            id="cat-name"
            value={catName}
            onChange={(e) => setCatName(e.target.value)}
            placeholder="e.g., Groceries"
          />
          <Input
            label="Icon (emoji)"
            id="cat-icon"
            value={catIcon}
            onChange={(e) => setCatIcon(e.target.value)}
            placeholder="e.g., 🛒"
          />
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-medium text-[var(--foreground)]">Color</label>
            <div className="flex items-center gap-3">
              <input
                type="color"
                value={catColor}
                onChange={(e) => setCatColor(e.target.value)}
                className="h-10 w-14 cursor-pointer rounded border-0"
              />
              <span className="text-sm text-[var(--muted-foreground)]">{catColor}</span>
            </div>
          </div>
          <div className="flex gap-3 pt-2">
            <Button variant="secondary" onClick={() => setCatModal(false)} className="flex-1">
              Cancel
            </Button>
            <Button onClick={saveCat} className="flex-1">
              {editCat ? "Update" : "Add"}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Reset all data: typed confirmation */}
      <ConfirmDialog
        open={confirmReset}
        title="Reset all data?"
        description="This permanently deletes all your transactions, budgets, goals, recurring items, assets, liabilities and settings, and restores the default categories. It cannot be undone."
        confirmLabel="Reset everything"
        requireText="RESET"
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => {
          resetAll();
          setConfirmReset(false);
          toast("All data has been reset");
        }}
      />

      {/* Reset categories */}
      <ConfirmDialog
        open={confirmResetCats}
        title="Reset categories?"
        description={
          <>
            <p>
              Your categories go back to the defaults: custom categories are removed and renamed ones get their
              original names.
              {resetImpact.removedCount > 0 && resetImpact.usage.total > 0
                ? ` ${describeUsage(resetImpact.usage)} use the custom categories that will be removed and will no longer match a category.`
                : ""}
            </p>
            <p className="mt-2">This cannot be undone.</p>
          </>
        }
        confirmLabel="Reset categories"
        onCancel={() => setConfirmResetCats(false)}
        onConfirm={() => {
          resetCategories();
          setConfirmResetCats(false);
          toast("Categories reset to defaults");
        }}
      />

      {/* Category in use / last category */}
      <ConfirmDialog
        open={guardCat !== null && guardDecision !== null && guardDecision.action !== "delete"}
        title={guardDecision?.action === "reassign" ? "Category is in use" : "Can't delete this category"}
        description={
          guardCat && guardDecision?.action === "reassign" ? (
            <p>
              <strong className="font-medium text-[var(--foreground)]">{guardCat.name}</strong> is used by{" "}
              {describeUsage(guardDecision.usage)}. Move them to another category, then delete it.
            </p>
          ) : (
            <p>You need at least one category. Add another category first, then delete this one.</p>
          )
        }
        confirmLabel={moveTarget ? `Move them to ${moveTarget.name} and delete` : "Delete"}
        hideConfirm={guardDecision?.action !== "reassign" || !moveTarget}
        cancelLabel={guardDecision?.action === "reassign" ? "Cancel" : "OK"}
        onCancel={closeGuard}
        onConfirm={confirmGuard}
      >
        {guardDecision?.action === "reassign" && guardTargets.length > 1 && (
          <Select
            label="Move them to"
            id="move-category-to"
            value={moveTarget?.id ?? ""}
            onChange={(e) => setMoveToId(e.target.value)}
            options={guardTargets.map((c) => ({ value: c.id, label: `${c.icon} ${c.name}` }))}
          />
        )}
      </ConfirmDialog>
    </div>
  );
}
