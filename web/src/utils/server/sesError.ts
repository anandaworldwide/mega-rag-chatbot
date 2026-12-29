/**
 * Format AWS SES send errors for operators.
 * Read AWS SDK v3 error codes and explain unverified identities.
 */

const GENERIC_ERROR_NAMES = new Set(["Error", "SesSendError"]);

const UNVERIFIED_IDENTITY_RE =
  /Email address is not verified\.\s*The following identities failed the check in region\s+([^:]+):\s*(.+)/i;

export type SesAddressContext = {
  from?: string;
  to?: string | string[];
};

type UnverifiedIdentityParse = {
  region: string;
  identities: string[];
};

type AwsMetadata = {
  httpStatusCode?: number;
  requestId?: string;
};

type AwsErrorShape = {
  Code?: unknown;
  code?: unknown;
  name?: unknown;
  message?: unknown;
  $metadata?: AwsMetadata;
};

export class SesSendError extends Error {
  readonly code: string;
  readonly $metadata?: AwsMetadata;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "SesSendError";
    this.code = extractAwsErrorCode(cause);
    const metadata = getAwsMetadata(cause);
    if (metadata) {
      this.$metadata = metadata;
    }
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

export function extractAwsErrorCode(error: unknown): string {
  if (!error || typeof error !== "object") {
    return "UNKNOWN";
  }
  const err = error as AwsErrorShape;
  if (typeof err.Code === "string" && err.Code.trim()) {
    return err.Code;
  }
  if (typeof err.code === "string" && err.code.trim()) {
    return err.code;
  }
  if (typeof err.name === "string" && err.name.trim() && !GENERIC_ERROR_NAMES.has(err.name)) {
    return err.name;
  }
  return "UNKNOWN";
}

export function extractAwsHttpStatus(error: unknown): number | "UNKNOWN" {
  if (!error || typeof error !== "object") {
    return "UNKNOWN";
  }
  const status = (error as AwsErrorShape).$metadata?.httpStatusCode;
  if (typeof status === "number") {
    return status;
  }
  return "UNKNOWN";
}

function extractEmailAddress(value: string): string {
  const trimmed = value.trim();
  const angleMatch = trimmed.match(/<([^>]+)>/);
  return (angleMatch?.[1] ?? trimmed).trim();
}

function parseUnverifiedIdentityError(message: string): UnverifiedIdentityParse | null {
  const match = message.match(UNVERIFIED_IDENTITY_RE);
  if (!match) {
    return null;
  }
  const region = match[1].trim();
  const identities = match[2]
    .split(",")
    .map((identity) => identity.trim())
    .filter((identity) => identity.length > 0);
  if (!region || identities.length === 0) {
    return null;
  }
  return { region, identities };
}

export function formatSesErrorMessage(error: unknown, context: SesAddressContext = {}): string {
  if (error instanceof SesSendError) {
    return error.message;
  }

  const code = extractAwsErrorCode(error);
  const status = extractAwsHttpStatus(error);
  const originalMessage = getErrorMessage(error);
  const parsed = parseUnverifiedIdentityError(originalMessage);
  if (!parsed) {
    return `${originalMessage} (Code: ${code}, Status: ${status})`;
  }

  const classified = classifyFailedIdentities(parsed.identities, context);
  const explanation = formatUnverifiedIdentityExplanation(parsed.region, classified);
  if (!explanation) {
    return `${originalMessage} (Code: ${code}, Status: ${status})`;
  }

  return `${explanation} ${formatFailedIdentitySuffix(parsed.identities, code, status)}`;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as AwsErrorShape).message;
    if (typeof message === "string" && message.trim()) {
      return message;
    }
  }
  if (typeof error === "string" && error.trim()) {
    return error;
  }
  return "AWS SES send failed";
}

function getAwsMetadata(error: unknown): AwsMetadata | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }
  return (error as AwsErrorShape).$metadata;
}

function collectAddresses(value: string | string[] | undefined): string[] {
  if (!value) {
    return [];
  }
  return (Array.isArray(value) ? value : [value]).filter((address) => address.trim().length > 0);
}

function identityMatchesAddress(identity: string, address: string, allowDomain: boolean): boolean {
  const normalizedIdentity = identity.trim().toLowerCase();
  const normalizedEmail = extractEmailAddress(address).toLowerCase();
  if (!normalizedIdentity || !normalizedEmail) {
    return false;
  }
  if (normalizedIdentity === normalizedEmail) {
    return true;
  }
  if (allowDomain && !normalizedIdentity.includes("@") && normalizedEmail.endsWith(`@${normalizedIdentity}`)) {
    return true;
  }
  return false;
}

function identityMatchesAny(identity: string, addresses: string[], allowDomain: boolean): boolean {
  return addresses.some((address) => identityMatchesAddress(identity, address, allowDomain));
}

function classifyFailedIdentities(
  identities: string[],
  context: SesAddressContext
): { sender: string[]; recipient: string[] } {
  const senderAddresses = [
    ...collectAddresses(context.from),
    ...collectAddresses(process.env.CONTACT_EMAIL),
  ];
  const recipientAddresses = collectAddresses(context.to);

  const sender: string[] = [];
  const recipient: string[] = [];
  for (const identity of identities) {
    if (identityMatchesAny(identity, senderAddresses, true)) {
      sender.push(identity);
    }
    if (identityMatchesAny(identity, recipientAddresses, false)) {
      recipient.push(identity);
    }
  }
  return { sender, recipient };
}

function formatUnverifiedIdentityExplanation(
  region: string,
  classified: { sender: string[]; recipient: string[] }
): string | null {
  const hasSender = classified.sender.length > 0;
  const hasRecipient = classified.recipient.length > 0;
  if (!hasSender && !hasRecipient) {
    return null;
  }

  if (hasSender && hasRecipient) {
    return (
      `The configured sender identity (From) is not verified in AWS SES in ${region}. ` +
      `AWS SES in ${region} also appears to be in Sandbox mode. ` +
      "Sandbox mode allows email only to verified recipient addresses. " +
      `Request SES production access in ${region}, or verify the sender and recipient addresses.`
    );
  }

  if (hasSender) {
    const senderList = classified.sender.join(", ");
    return (
      `The configured sender identity (From) is not verified in AWS SES in ${region}. ` +
      `Verify ${senderList} in ${region}, then try again.`
    );
  }

  const recipientList = classified.recipient.join(", ");
  return (
    `AWS SES in ${region} appears to be in Sandbox mode. ` +
    "Sandbox mode allows email only to verified recipient addresses. " +
    `Request SES production access in ${region}, or verify ${recipientList} for testing.`
  );
}

function formatFailedIdentitySuffix(identities: string[], code: string, status: number | "UNKNOWN"): string {
  const label = identities.length === 1 ? "Failed identity" : "Failed identities";
  return `(${label}: ${identities.join(", ")}; Code: ${code}, Status: ${status})`;
}
