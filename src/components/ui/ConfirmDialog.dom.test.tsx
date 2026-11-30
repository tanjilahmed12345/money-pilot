// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfirmDialog } from "./ConfirmDialog";

beforeEach(() => {
  document.body.style.overflow = "";
  Object.defineProperty(HTMLElement.prototype, "checkVisibility", {
    configurable: true,
    value(this: HTMLElement) {
      return this.isConnected;
    },
  });
});

function setup(props: Partial<React.ComponentProps<typeof ConfirmDialog>> = {}) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const utils = render(
    <ConfirmDialog
      open
      title="Delete everything?"
      description="This cannot be undone."
      confirmLabel="Delete"
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...props}
    />
  );
  return { onConfirm, onCancel, ...utils };
}

describe("ConfirmDialog", () => {
  it("focuses Cancel on open", () => {
    setup();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
  });

  it("focuses Cancel even when a typed confirmation field is shown", () => {
    setup({ requireText: "RESET" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
  });

  it("is labelled by its title and described by the description", () => {
    setup();
    const dialog = screen.getByRole("dialog", { name: "Delete everything?" });
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(dialog.getAttribute("aria-describedby")!)?.textContent).toBe("This cannot be undone.");
  });

  it("Enter on the initial focus (Cancel) cancels and never confirms", async () => {
    const user = userEvent.setup();
    const { onConfirm, onCancel } = setup();
    await user.keyboard("{Enter}");
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Enter in the typed field never confirms, even with the right text", async () => {
    const user = userEvent.setup();
    const { onConfirm } = setup({ requireText: "RESET" });
    const field = screen.getByRole("textbox");
    await user.click(field);
    await user.type(field, "RESET");
    await user.keyboard("{Enter}");
    expect(onConfirm).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("requireText keeps the confirm button disabled until the text matches exactly", async () => {
    const user = userEvent.setup();
    const { onConfirm } = setup({ requireText: "RESET" });
    const confirm = screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement;
    const field = screen.getByRole("textbox");
    expect(confirm.disabled).toBe(true);

    await user.type(field, "reset");
    expect(confirm.disabled).toBe(true); // case-sensitive

    await user.clear(field);
    await user.type(field, "RESE");
    expect(confirm.disabled).toBe(true);

    await user.type(field, "T");
    expect(confirm.disabled).toBe(false);

    await user.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("forgives surrounding whitespace only", async () => {
    const user = userEvent.setup();
    setup({ requireText: "RESET" });
    await user.type(screen.getByRole("textbox"), "  RESET  ");
    expect((screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a disabled confirm button does not fire onConfirm when clicked", async () => {
    const user = userEvent.setup();
    const { onConfirm } = setup({ requireText: "RESET" });
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("without requireText the confirm button is enabled and works on click", async () => {
    const user = userEvent.setup();
    const { onConfirm } = setup();
    const confirm = screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    await user.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("Escape and Cancel both call onCancel", async () => {
    const user = userEvent.setup();
    const { onCancel } = setup();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("hideConfirm renders only Cancel and no typed field", () => {
    setup({ hideConfirm: true, requireText: "RESET" });
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("starts with an empty typed field each time it opens", async () => {
    const user = userEvent.setup();
    const { rerender, onConfirm, onCancel } = setup({ requireText: "RESET" });
    await user.type(screen.getByRole("textbox"), "RESET");
    rerender(
      <ConfirmDialog open={false} title="t" description="d" confirmLabel="Delete" onConfirm={onConfirm} onCancel={onCancel} requireText="RESET" />
    );
    rerender(
      <ConfirmDialog open title="t" description="d" confirmLabel="Delete" onConfirm={onConfirm} onCancel={onCancel} requireText="RESET" />
    );
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
