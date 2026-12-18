import { parseCheckType, parseTarget, listEnabledHappyPathSiteIds } from "./login-happy-path-check/safety";
import { LoginHappyPathCheck, configFromEnv } from "./login-happy-path-check/run";

export { LoginHappyPathCheck, configFromEnv } from "./login-happy-path-check/run";
export * from "./login-happy-path-check/safety";

function readFlag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  return argv[index + 1];
}

function resolveSiteIds(argv: string[], env: NodeJS.ProcessEnv): string[] {
  const fromArg = readFlag(argv, "--site-id")?.trim();
  const fromEnv = env.LOGIN_CHECK_SITE_ID?.trim();
  if (fromArg) {
    return [fromArg];
  }
  if (fromEnv) {
    return [fromEnv];
  }
  const enabled = listEnabledHappyPathSiteIds(env.LOGIN_CHECK_CONFIG_FILE?.trim());
  if (enabled.length === 0) {
    throw new Error("No site has happyPathCheck.enabled. Pass --site-id or set LOGIN_CHECK_SITE_ID.");
  }
  return enabled;
}

export async function cli(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      [
        "Usage: npx tsx scripts/loginHappyPathCheck.ts --check daily|full --target preview|local|production [--base-url URL] [--site-id SITE]",
        "",
        "Each site turns the check on with happyPathCheck.enabled in site-config/config.json.",
        "Scheduled runs execute for every enabled site. Manual full checks against production hosts stay blocked.",
        "Manual runs require an explicit --target. Default in GitHub Actions is preview.",
      ].join("\n")
    );
    return 0;
  }

  const checkType = parseCheckType(readFlag(argv, "--check"));
  const target = parseTarget(readFlag(argv, "--target"));
  const siteIds = resolveSiteIds(argv, env);
  for (const siteId of siteIds) {
    const config = configFromEnv({
      checkType,
      target,
      baseUrl: readFlag(argv, "--base-url"),
      siteId,
      env,
    });
    const check = new LoginHappyPathCheck(config);
    await check.run();
  }
  return 0;
}

const invokedDirectly = process.argv[1]?.includes("loginHappyPathCheck");
if (invokedDirectly) {
  cli(process.argv.slice(2))
    .then((code) => {
      process.exit(code);
    })
    .catch((error) => {
      const message = error instanceof Error ? error.message : "Login happy-path check failed.";
      console.error(message);
      process.exit(1);
    });
}
