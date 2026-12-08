type AuthAuditEvent =
  | "login_attempt"
  | "login_success"
  | "login_failure"
  | "login_locked"
  | "logout"
  | "register_attempt"
  | "register_success"
  | "register_failure"
  | "password_reset_request"
  | "password_reset_success"
  | "password_reset_failure"
  | "authorization_denied";

type AuditMetadata = Record<string, string | number | boolean | undefined | null>;

const AUDIT_PREFIX = "[SECURITY_AUDIT]";

/**
 * Structured auth audit logger. Writes to stdout only (Vercel runtime logs).
 *
 * Events carry personal data (email, IP address, user agent), so they are
 * deliberately not persisted to Upstash: it must not hold personal data.
 */
export const logAuthAuditEvent = (
  event: AuthAuditEvent,
  metadata: AuditMetadata = {}
) => {
  const payload = {
    event,
    timestamp: new Date().toISOString(),
    ...metadata,
  };

  try {
    console.info(AUDIT_PREFIX, JSON.stringify(payload));
  } catch {
    console.info(AUDIT_PREFIX, payload);
  }
};
