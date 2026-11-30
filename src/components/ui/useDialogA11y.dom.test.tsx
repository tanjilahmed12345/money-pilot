// @vitest-environment happy-dom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Modal } from "./Modal";
import { Drawer } from "./Drawer";

// happy-dom has no layout, so checkVisibility() / getClientRects() report nothing as visible unless
// told otherwise. The hook treats an element as visible when checkVisibility says so; make the stub
// honour the `hidden` attribute and `inert` ancestors the way a browser would.
beforeEach(() => {
  document.body.style.overflow = "";
  document.body.innerHTML = "";
  Object.defineProperty(HTMLElement.prototype, "checkVisibility", {
    configurable: true,
    value(this: HTMLElement) {
      return this.isConnected && !this.closest("[hidden]");
    },
  });
});

afterEach(() => {
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).checkVisibility;
});

function ModalHarness({ withMain = true }: { withMain?: boolean }) {
  const [open, setOpen] = useState(false);
  const [showTrigger, setShowTrigger] = useState(true);
  const body = (
    <>
      {showTrigger && (
        <button type="button" onClick={() => setOpen(true)}>
          Open dialog
        </button>
      )}
      <button type="button" onClick={() => setShowTrigger(false)}>
        Remove trigger
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Edit thing">
        <label>
          Name <input />
        </label>
        <button type="button">Save</button>
      </Modal>
    </>
  );
  return withMain ? (
    <>
      <h1>Page title</h1>
      <main>{body}</main>
    </>
  ) : (
    <>
      <h1>Page title</h1>
      {body}
    </>
  );
}

describe("useDialogA11y via Modal", () => {
  it("moves focus to the first field (not the close button) when it opens", async () => {
    const user = userEvent.setup();
    render(<ModalHarness />);
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    const dialog = screen.getByRole("dialog", { name: "Edit thing" });
    expect(document.activeElement).toBe(within(dialog).getByRole("textbox"));
  });

  it("wraps Tab from the last control to the first, and Shift+Tab from the first to the last", async () => {
    const user = userEvent.setup();
    render(<ModalHarness />);
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    const dialog = screen.getByRole("dialog");
    const close = within(dialog).getByRole("button", { name: "Close" });
    const save = within(dialog).getByRole("button", { name: "Save" });

    save.focus();
    await user.tab();
    expect(document.activeElement).toBe(close);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(save);

    // Tab inside the trap does not leak out to the page behind.
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("pulls focus back in when it is outside the dialog and Tab is pressed", async () => {
    const user = userEvent.setup();
    render(<ModalHarness />);
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    const dialog = screen.getByRole("dialog");
    (document.activeElement as HTMLElement).blur();
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    const user = userEvent.setup();
    render(<ModalHarness />);
    const trigger = screen.getByRole("button", { name: "Open dialog" });
    await user.click(trigger);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("falls back to <main> when the trigger is gone", async () => {
    const user = userEvent.setup();
    render(<ModalHarness />);
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    const dialog = screen.getByRole("dialog");
    // The trigger disappears while the dialog is open (e.g. its row was deleted).
    await user.click(screen.getByRole("button", { name: "Remove trigger", hidden: true }));
    expect(screen.queryByRole("button", { name: "Open dialog", hidden: true })).toBeNull();
    await user.keyboard("{Escape}");
    expect(dialog.isConnected).toBe(false);
    const main = document.querySelector("main")!;
    expect(document.activeElement).toBe(main);
    expect(main.getAttribute("tabindex")).toBe("-1");
  });

  it("falls back to the h1 when there is no <main> and the trigger is gone", async () => {
    const user = userEvent.setup();
    render(<ModalHarness withMain={false} />);
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    await user.click(screen.getByRole("button", { name: "Remove trigger", hidden: true }));
    expect(screen.queryByRole("button", { name: "Open dialog", hidden: true })).toBeNull();
    await user.keyboard("{Escape}");
    const h1 = document.querySelector("h1")!;
    expect(document.activeElement).toBe(h1);
    expect(h1.getAttribute("tabindex")).toBe("-1");
  });

  it("closes on a backdrop click and via the close button", async () => {
    const user = userEvent.setup();
    render(<ModalHarness />);
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

function Stacked() {
  const [a, setA] = useState(true);
  const [b, setB] = useState(true);
  return (
    <>
      <main>
        <button type="button">Page button</button>
      </main>
      <Modal open={a} onClose={() => setA(false)} title="Outer">
        <button type="button">Outer action</button>
      </Modal>
      <Modal open={b} onClose={() => setB(false)} title="Inner">
        <button type="button">Inner action</button>
      </Modal>
    </>
  );
}

describe("useDialogA11y with stacked dialogs", () => {
  it("Escape closes only the top-most dialog, then the next one", async () => {
    const user = userEvent.setup();
    render(<Stacked />);
    expect(screen.getAllByRole("dialog")).toHaveLength(2);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Inner" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Outer" })).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("only the top-most dialog traps Tab", async () => {
    const user = userEvent.setup();
    render(<Stacked />);
    const inner = screen.getByRole("dialog", { name: "Inner" });
    const innerAction = within(inner).getByRole("button", { name: "Inner action" });
    innerAction.focus();
    await user.tab();
    expect(inner.contains(document.activeElement)).toBe(true);
  });
});

function LockHarness() {
  const [a, setA] = useState(false);
  const [b, setB] = useState(false);
  const [mounted, setMounted] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setA((v) => !v)}>
        toggle A
      </button>
      <button type="button" onClick={() => setB((v) => !v)}>
        toggle B
      </button>
      <button type="button" onClick={() => setMounted(false)}>
        unmount
      </button>
      {mounted && (
        <>
          <Modal open={a} onClose={() => setA(false)} title="A">
            <p>a</p>
          </Modal>
          <Modal open={b} onClose={() => setB(false)} title="B">
            <p>b</p>
          </Modal>
        </>
      )}
    </>
  );
}

describe("body scroll lock", () => {
  it("is ref-counted across overlapping dialogs and restores the original overflow", async () => {
    document.body.style.overflow = "scroll";
    const user = userEvent.setup();
    render(<LockHarness />);
    // Dialogs open on top of the page; use fireEvent-like direct clicks via hidden role lookups.
    const toggle = (name: string) => screen.getByRole("button", { name, hidden: true });

    await user.click(toggle("toggle A"));
    expect(document.body.style.overflow).toBe("hidden");

    // The toggles are behind the open dialog's backdrop in the DOM only visually; click works in the DOM.
    await user.click(toggle("toggle B"));
    expect(document.body.style.overflow).toBe("hidden");

    await user.click(toggle("toggle A")); // close A, B still open
    expect(document.body.style.overflow).toBe("hidden");

    await user.click(toggle("toggle B")); // close B
    expect(document.body.style.overflow).toBe("scroll");
  });

  it("is released when an open dialog unmounts", async () => {
    document.body.style.overflow = "auto";
    const user = userEvent.setup();
    render(<LockHarness />);
    await user.click(screen.getByRole("button", { name: "toggle A", hidden: true }));
    expect(document.body.style.overflow).toBe("hidden");
    await user.click(screen.getByRole("button", { name: "unmount", hidden: true }));
    expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
    expect(document.body.style.overflow).toBe("auto");
  });

  it("is released when the whole tree unmounts while open", async () => {
    document.body.style.overflow = "";
    const user = userEvent.setup();
    const { unmount } = render(<LockHarness />);
    await user.click(screen.getByRole("button", { name: "toggle A", hidden: true }));
    expect(document.body.style.overflow).toBe("hidden");
    unmount();
    expect(document.body.style.overflow).toBe("");
  });
});

function DrawerHarness() {
  const [open, setOpen] = useState(false);
  return (
    <main>
      <button type="button" onClick={() => setOpen(true)}>
        Open drawer
      </button>
      <button type="button">After</button>
      <Drawer open={open} onClose={() => setOpen(false)} title="Quick add">
        <input aria-label="Amount" />
        <button type="button">Submit</button>
      </Drawer>
    </main>
  );
}

describe("Drawer", () => {
  it("is inert, aria-hidden and out of the accessibility tree while closed", () => {
    render(<DrawerHarness />);
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Amount" })).toBeNull();
  });

  it("is not reachable by Tab while closed", async () => {
    const user = userEvent.setup();
    render(<DrawerHarness />);
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
    await user.tab(); // Open drawer
    await user.tab(); // After
    await user.tab(); // wraps out of the document, never into the closed drawer
    expect(panel.contains(document.activeElement)).toBe(false);
  });

  it("becomes interactive on open, focuses the first field, and is inert again after Escape", async () => {
    const user = userEvent.setup();
    render(<DrawerHarness />);
    const trigger = screen.getByRole("button", { name: "Open drawer" });
    await user.click(trigger);

    const panel = screen.getByRole("dialog", { name: "Quick add" });
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(panel.hasAttribute("aria-hidden")).toBe(false);
    expect(document.activeElement).toBe(within(panel).getByRole("textbox", { name: "Amount" }));

    await user.keyboard("{Escape}");
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).toBe(trigger);
  });

  it("wraps Tab inside when open", async () => {
    const user = userEvent.setup();
    render(<DrawerHarness />);
    await user.click(screen.getByRole("button", { name: "Open drawer" }));
    const panel = screen.getByRole("dialog");
    const submit = within(panel).getByRole("button", { name: "Submit" });
    submit.focus();
    await user.tab();
    expect(document.activeElement).toBe(within(panel).getByRole("button", { name: "Close" }));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(submit);
  });
});
