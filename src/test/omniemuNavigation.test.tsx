import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "../App";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";
import { createAppServices } from "../state/appServices";

describe("OMNIEMU Lab navigation", () => {
  it("shows OMNIEMU Lab button in primary navigation", () => {
    const services = createAppServices(new MemoryStorageAdapter());

    render(<App services={services} />);

    // Verify all navigation buttons are present
    expect(screen.getByRole("button", { name: /Projects/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /OMNIEMU Lab/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Plugins/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Settings/i })).toBeInTheDocument();
  });

  it("OMNIEMU Lab button has Cpu icon", () => {
    const services = createAppServices(new MemoryStorageAdapter());

    render(<App services={services} />);

    const omniemuButton = screen.getByRole("button", { name: /OMNIEMU Lab/i });
    expect(omniemuButton).toBeInTheDocument();
    // The button should contain an SVG icon (Cpu from lucide-react)
    const svg = omniemuButton.querySelector("svg");
    expect(svg).toBeInTheDocument();
  });
});
