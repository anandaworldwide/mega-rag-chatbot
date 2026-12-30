/** @jest-environment node */

import fs from "fs";
import path from "path";

describe("site answer models", () => {
  const configPath = path.join(process.cwd(), "site-config/config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf-8")) as Record<string, { modelName?: string }>;

  test("exactly one site uses grok-4.20-0309-non-reasoning", () => {
    const grok420Sites = Object.entries(config).filter(
      ([, site]) => site.modelName === "grok-4.20-0309-non-reasoning"
    );
    expect(grok420Sites).toHaveLength(1);
  });

  test("other grok-4.5 sites keep grok-4.5", () => {
    const grok45Sites = Object.entries(config).filter(([, site]) => site.modelName === "grok-4.5");
    expect(grok45Sites.length).toBeGreaterThanOrEqual(1);
  });
});
