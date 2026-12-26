import { ACCESS_EMAIL_ENV, type AccessEmailEnvMap } from "@/utils/server/libraryAccess";

/** Test-only map for the accessEmailsEnv rule. Production ACCESS_EMAIL_ENV stays empty. */
export const TEST_ACCESS_EMAIL_ENV: AccessEmailEnvMap = {
  get TEST_LIBRARY_EMAILS() {
    return process.env.TEST_LIBRARY_EMAILS;
  },
};

/** Put TEST_LIBRARY_EMAILS on ACCESS_EMAIL_ENV for suites that cannot pass a map. */
export function installTestAccessEmailEnv(): void {
  beforeAll(() => {
    Object.defineProperty(ACCESS_EMAIL_ENV, "TEST_LIBRARY_EMAILS", {
      configurable: true,
      enumerable: true,
      get: () => process.env.TEST_LIBRARY_EMAILS,
    });
  });

  afterAll(() => {
    delete ACCESS_EMAIL_ENV.TEST_LIBRARY_EMAILS;
  });
}
