import { describe, expect, it } from "vitest";
import { operationalRealtimeBindings } from "@/client/realtime";

describe("operational realtime coverage", () => {
  it("subscribes to persisted financial, configuration, inventory, and audit changes", () => {
    const tables = operationalRealtimeBindings.map(({ table }) => table);

    for (const table of [
      "payments",
      "pricing_config",
      "cafe_settings",
      "app_state",
      "inventory_items",
      "inventory_recipes",
      "inventory_recipe_lines",
      "inventory_stocktakes",
      "inventory_stocktake_lines",
      "menu_imports",
      "menu_import_items",
      "audit_log",
    ]) {
      expect(tables, `${table} should be subscribed`).toContain(table);
    }
  });

  it("subscribes to message read receipts and authoritative role changes", () => {
    const tables = operationalRealtimeBindings.map(({ table }) => table);
    expect(tables).toContain("team_message_reads");
    expect(tables).toContain("user_roles");
    expect(operationalRealtimeBindings.find(({ table }) => table === "user_roles")?.kind).toBe(
      "identity",
    );
  });
});
