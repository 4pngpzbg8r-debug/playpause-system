import { describe, expect, it } from "vitest";
import { initialDarkMode } from "@/client/theme";

describe("theme preference migration", () => {
  it("preserves the original light theme by default", () => {
    expect(initialDarkMode(null, null)).toBe(false);
    expect(initialDarkMode("false", "claymorphism")).toBe(false);
  });

  it("maps saved sunset and dark preferences to the unified dark theme", () => {
    expect(initialDarkMode("false", "newtheme")).toBe(true);
    expect(initialDarkMode("true", "claymorphism")).toBe(true);
  });
});
