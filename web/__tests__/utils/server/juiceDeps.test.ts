/**
 * Guardrail: juice must resolve with its runtime deps (mensch, slick) installed.
 *
 * Newsletter batch sending imports juice at module load; if npm workspaces omit
 * transitive deps from the lockfile, Vercel fails with MODULE_NOT_FOUND for mensch.
 * The processNewsletterBatch suite mocks juice, so it cannot catch this.
 *
 * juice pulls css-what 8, which is ESM only. Jest cannot load that graph. Run
 * the inline check in a child Node process, the same way production loads it.
 */
import { execFileSync } from "child_process";
import { createRequire } from "module";
import path from "path";

const webPackageJson = path.join(__dirname, "../../../package.json");
const requireFromWeb = createRequire(webPackageJson);
const juiceInlineScript = path.join(__dirname, "../../../../scripts/check-juice-deps.mjs");

describe("juice newsletter CSS-inlining dependencies", () => {
  it("resolves juice and its required transitive modules (mensch, slick, escape-goat)", () => {
    expect(() => requireFromWeb.resolve("juice")).not.toThrow();
    expect(() => requireFromWeb.resolve("mensch")).not.toThrow();
    expect(() => requireFromWeb.resolve("slick")).not.toThrow();
    expect(() => requireFromWeb.resolve("escape-goat")).not.toThrow();
  });

  it("can load juice and inline a simple style rule", () => {
    const output = execFileSync(process.execPath, [juiceInlineScript], {
      encoding: "utf8",
    });
    expect(output).toContain("juice and newsletter CSS-inlining deps OK");
  });
});
