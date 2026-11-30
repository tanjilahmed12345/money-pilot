// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Modal } from "@/components/ui/Modal";

const nav = vi.hoisted(() => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => nav.params,
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
  usePathname: () => "/transactions",
}));

// The real form needs the store, toasts and a lot of markup; the shortcut logic only needs "a form".
vi.mock("@/components/transactions/TransactionForm", () => ({
  TransactionForm: ({ onClose }: { onClose: () => void }) => (
    <form aria-label="Add form">
      <input aria-label="Amount" />
      <button type="button" onClick={onClose}>
        Done
      </button>
    </form>
  ),
}));
vi.mock("@/components/transactions/TransactionList", () => ({ TransactionList: () => <div data-testid="list" /> }));
vi.mock("@/components/transactions/TransactionFilters", () => ({ TransactionFilters: () => <div data-testid="filters" /> }));

import { QuickAddProvider, useQuickAdd } from "./QuickAdd";
import TransactionsPage from "@/app/transactions/page";

beforeEach(() => {
  document.body.style.overflow = "";
  nav.params = new URLSearchParams();
  nav.replace.mockReset();
  nav.push.mockReset();
  Object.defineProperty(HTMLElement.prototype, "checkVisibility", {
    configurable: true,
    value(this: HTMLElement) {
      return this.isConnected && !this.closest("[inert]");
    },
  });
});

function OpenButton() {
  const { openQuickAdd } = useQuickAdd();
  return (
    <button type="button" onClick={openQuickAdd}>
      Add via context
    </button>
  );
}

function Shell({ children }: { children?: React.ReactNode }) {
  return (
    <QuickAddProvider>
      <main>
        <input aria-label="Search box" />
        <textarea aria-label="Notes" />
        <div contentEditable suppressContentEditableWarning aria-label="Rich" role="textbox" tabIndex={0} />
        <button type="button">Plain button</button>
        <OpenButton />
        {children}
      </main>
    </QuickAddProvider>
  );
}

const drawer = () => screen.queryByRole("dialog", { name: "Add Transaction" });

describe("QuickAdd: n shortcut", () => {
  it("is closed initially (the drawer is inert and hidden)", () => {
    render(<Shell />);
    expect(drawer()).toBeNull();
  });

  it("opens the drawer and focuses the first field when n is pressed on the page", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    await user.keyboard("n");
    const d = drawer();
    expect(d).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Amount" }));
  });

  it("opens from a focused non-editable control such as a button", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    screen.getByRole("button", { name: "Plain button" }).focus();
    await user.keyboard("n");
    expect(drawer()).toBeTruthy();
  });

  it("is ignored while typing in an input, a textarea or a contenteditable", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    for (const name of ["Search box", "Notes"]) {
      const field = screen.getByRole("textbox", { name }) as HTMLInputElement;
      await user.click(field);
      await user.keyboard("n");
      expect(field.value).toBe("n"); // the character was typed
      expect(drawer()).toBeNull();
    }
    const rich = screen.getByLabelText("Rich");
    rich.focus();
    await user.keyboard("n");
    expect(drawer()).toBeNull();
  });

  it("ignores modified keys (Ctrl+N, Meta+N, Alt+N) and capital N", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    await user.keyboard("{Control>}n{/Control}");
    await user.keyboard("{Meta>}n{/Meta}");
    await user.keyboard("{Alt>}n{/Alt}");
    await user.keyboard("N");
    expect(drawer()).toBeNull();
  });

  it("is ignored while another modal is open", async () => {
    const user = userEvent.setup();
    render(
      <Shell>
        <Modal open onClose={() => {}} title="Confirm something">
          <button type="button">OK</button>
        </Modal>
      </Shell>
    );
    await user.keyboard("n");
    expect(drawer()).toBeNull();
  });

  it("does not stack a second form when it is already open, and closes with Escape", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    await user.keyboard("n");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.keyboard("{Escape}");
    expect(drawer()).toBeNull();
  });

  it("can be reopened after closing, with a fresh form", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    await user.keyboard("n");
    await user.type(screen.getByRole("textbox", { name: "Amount" }), "12");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(drawer()).toBeNull();
    // Focus returned to the page, so the shortcut works again.
    await user.keyboard("n");
    expect(drawer()).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Amount" }) as HTMLInputElement).value).toBe("");
  });

  it("openQuickAdd from context opens the same drawer", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    await user.click(screen.getByRole("button", { name: "Add via context" }));
    expect(drawer()).toBeTruthy();
  });
});

describe("transactions page and quick add", () => {
  it("/transactions?new=1 opens the drawer, then removes only the flag from the URL", () => {
    nav.params = new URLSearchParams("new=1&type=expense");
    render(
      <QuickAddProvider>
        <TransactionsPage />
      </QuickAddProvider>
    );
    expect(drawer()).toBeTruthy();
    expect(nav.replace).toHaveBeenCalledWith("/transactions?type=expense", { scroll: false });
  });

  it("drops the query string entirely when new=1 was the only parameter", () => {
    nav.params = new URLSearchParams("new=1");
    render(
      <QuickAddProvider>
        <TransactionsPage />
      </QuickAddProvider>
    );
    expect(drawer()).toBeTruthy();
    expect(nav.replace).toHaveBeenCalledWith("/transactions", { scroll: false });
  });

  it("does not open without new=1", () => {
    render(
      <QuickAddProvider>
        <TransactionsPage />
      </QuickAddProvider>
    );
    expect(drawer()).toBeNull();
    expect(nav.replace).not.toHaveBeenCalledWith(expect.stringContaining("new"), expect.anything());
  });

  it("the page's Add button opens the global quick-add drawer (the only add drawer)", async () => {
    const user = userEvent.setup();
    render(
      <QuickAddProvider>
        <TransactionsPage />
      </QuickAddProvider>
    );
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(drawer()).toBeTruthy();
    // The page's local drawer is edit-only and stays closed.
    expect(screen.queryByRole("dialog", { name: "Edit Transaction" })).toBeNull();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await act(async () => {});
  });
});
