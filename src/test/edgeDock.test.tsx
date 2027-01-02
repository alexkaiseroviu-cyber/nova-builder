import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EdgeDock } from "../components/layout/EdgeDock";

describe("EdgeDock", () => {
  it("shows items only while open, runs them, and closes on Escape", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <EdgeDock items={[{ id: "a", label: "Dock: a", icon: null, onSelect }]} />
    );

    expect(screen.queryByRole("button", { name: "Dock: a" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Edge dock" }));
    await user.click(screen.getByRole("button", { name: "Dock: a" }));
    expect(onSelect).toHaveBeenCalledOnce();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Dock: a" })).toBeNull();
  });
});
