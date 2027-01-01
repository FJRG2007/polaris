/** What the client certificate form takes and gives back. Shared by the form and the server. */

import { z } from "zod";
import { WAF_SCOPE_TYPES } from "@polaris/core";

/** How long a certificate can be asked to last, in days. */
export const CLIENT_CERT_DAYS = [30, 90, 365, 1095, 3650] as const;
export const CLIENT_CERT_NAME_MAX = 80;

const SIGNING_REQUEST =
    /^-----BEGIN (NEW )?CERTIFICATE REQUEST-----[A-Za-z0-9+/=\s]+-----END (NEW )?CERTIFICATE REQUEST-----$/;

export const certScopeSchema = z.object({
    // Polaris's own addresses never ask for one: a lost device would lock its owner out.
    scopeType: z.enum(WAF_SCOPE_TYPES).refine((scope) => scope !== "polaris"),
    scopeId: z.string().trim().max(64)
});
export type CertScope = z.infer<typeof certScopeSchema>;

export const newCertSchema = certScopeSchema.extend({
    name: z.string().trim().min(1).max(CLIENT_CERT_NAME_MAX),
    days: z
        .number()
        .int()
        .refine((days) => (CLIENT_CERT_DAYS as readonly number[]).includes(days)),
    /** A signing request, for a device that keeps its own key. Empty makes a key here. */
    request: z
        .string()
        .trim()
        .max(16_384)
        .refine((text) => text === "" || SIGNING_REQUEST.test(text))
        .default("")
});
export type NewCertInput = z.input<typeof newCertSchema>;

export interface ClientCertRow {
    readonly id: string;
    readonly name: string;
    readonly createdAt: string;
    readonly expiresAt: string;
    readonly revokedAt: string | null;
}

/** A certificate as it is handed over, once. */
export interface IssuedCert {
    /** PEM. */
    readonly certificate: string;
    /** What a device installs, with the password it asks for. Null when the key was made
     *  elsewhere. */
    readonly bundle: {
        readonly key: string;
        readonly pkcs12: string;
        readonly password: string;
    } | null;
}
