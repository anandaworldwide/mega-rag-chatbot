import { assertScheduledRunAllowed, parseCheckType, parseTarget } from "./luca-happy-path-check/safety";
import { LucaHappyPathCheck, configFromEnv } from "./luca-happy-path-check/run";

export { LucaHappyPathCheck, configFromEnv } from "./luca-happy-path-check/run";
export * from "./luca-happy-path-check/safety";

function readFlag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  return argv[index + 1];
}

export async function cli(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      [
        "Usage: npx tsx scripts/lucaHappyPathCheck.ts --check daily|full --target preview|local|production [--base-url URL]",
        "",
        "Scheduled runs require LUCA_CHECK_ENABLED=true.",
        "Full check against a non-loopback host also requires LUCA_CHECK_ENABLED=true.",
        "Manual runs require an explicit --target. Default in GitHub Actions is preview.",
      ].join("\n")
    );
    return 0;
  }

  const checkType = parseCheckType(readFlag(argv, "--check"));
  const target = parseTarget(readFlag(argv, "--target"));
  if (env.LUCA_CHECK_EVENT === "schedule") {
    assertScheduledRunAllowed(env.LUCA_CHECK_ENABLED);
  }
  const config = configFromEnv({
    checkType,
    target,
    baseUrl: readFlag(argv, "--base-url"),
    env,
  });
  const check = new LucaHappyPathCheck(config);
  await check.run();
  return 0;
}

const invokedDirectly = process.argv[1]?.includes("lucaHappyPathCheck");
if (invokedDirectly) {
  cli(process.argv.slice(2))
    .then((code) => {
      process.exit(code);
    })
    .catch((error) => {
      const message = error instanceof Error ? error.message : "Luca happy-path check failed.";
      console.error(message);
      process.exit(1);
    });
}
