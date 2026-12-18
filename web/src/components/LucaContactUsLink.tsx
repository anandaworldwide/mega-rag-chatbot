interface LucaContactUsLinkProps {
  className?: string;
}

export const LUCA_CONTACT_HREF = "/contact";

export default function LucaContactUsLink({ className }: LucaContactUsLinkProps) {
  return (
    <a
      href={LUCA_CONTACT_HREF}
      className={className ?? "text-blue-700 font-medium underline hover:text-blue-900 transition-colors"}
    >
      Contact us
    </a>
  );
}

export function LucaContactUsFollowUp({ siteId }: { siteId?: string | null }) {
  if (siteId !== "ananda") {
    return null;
  }

  return (
    <>
      {" "}
      <LucaContactUsLink />
    </>
  );
}
