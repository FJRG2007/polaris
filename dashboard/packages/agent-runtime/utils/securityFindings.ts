/**
 * The vocabulary of a security finding. Dependency-free: the dashboard's tests
 * import it to hold its own schema to the same values.
 */

export const SECURITY_SEVERITIES = ["critical", "high", "medium", "low"] as const;
export const SECURITY_CATEGORIES = [
  "access-control",
  "authentication",
  "injection",
  "xss",
  "ssrf",
  "path-traversal",
  "business-logic",
  "info-disclosure",
  "secrets",
  "cryptography",
  "deserialization",
  "dependency",
  "configuration",
  "malicious-code",
  "other",
] as const;
export const REACHABILITY = ["external", "internal", "none"] as const;
export const EXPLOITABILITY = ["easy", "difficult"] as const;
export const SECURITY_RISK_LEVELS = ["low", "moderate", "high"] as const;
export const SURFACE_EXPOSURES = ["public", "authenticated", "internal"] as const;

export type SecuritySeverity = (typeof SECURITY_SEVERITIES)[number];
export type Reachability = (typeof REACHABILITY)[number];

/** A finding no attacker can reach is never worse than low. */
export function cappedSeverity(severity: SecuritySeverity, reachability: Reachability): SecuritySeverity {
  return reachability === "none" ? "low" : severity;
}
