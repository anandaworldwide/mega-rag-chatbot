import type { SiteConfig } from "@/types/siteConfig";

export const LOGIN_CONTACT_HREF = "/contact";

export function isLoginContactUsEnabled(siteConfig: SiteConfig | null | undefined): boolean {
  return siteConfig?.loginHelp?.showContactUs === true;
}

export function LoginContactUsLink({ className }: { className?: string }) {
  return (
    <a href={LOGIN_CONTACT_HREF} className={className}>
      Contact us
    </a>
  );
}

export function LoginContactUsFollowUp({ enabled }: { enabled: boolean }) {
  if (!enabled) {
    return null;
  }

  return (
    <>
      {" "}
      <LoginContactUsLink className="underline hover:text-gray-800" />
    </>
  );
}
