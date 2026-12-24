/**
 * What happens to a request a country or continent allowlist refuses.
 *
 * A location is an inference, not a fact about the person: carrier-grade NAT and
 * satellite networks are routinely placed in the wrong country by third-party
 * databases (BUG-0432 locked an owner out of every session over one such answer).
 * So a refusal that rests on location alone never ends a session and never closes
 * the door on its own say-so:
 *
 * - an existing session is locked and has to prove itself again (password, PIN,
 *   second factor), never deleted;
 * - a new sign-in is refused only when the location is corroborated - a published
 *   geofeed, or two independent sources agreeing - and is otherwise let in behind
 *   the same re-verification, with the owner told;
 * - an instance administrator holding a second factor or a passkey is never shut
 *   out by location, because every location rule can misfire together and somebody
 *   has to be able to reach the settings that fix it. The sign-in already paid
 *   that factor; the stand-aside is recorded.
 *
 * An explicit address (CIDR) rule is not a location inference and is not judged here.
 */

export interface GeoRefusalInput {
    /** The session already existed (a move to a new address, a re-check). */
    readonly existingSession: boolean;
    /** The country is backed by a geofeed or by two independent sources. */
    readonly corroborated: boolean;
    /** The account is an instance administrator with a second factor or a passkey. */
    readonly adminWithStrongFactor: boolean;
}

export type GeoRefusalOutcome =
    | { readonly action: "block" }
    | { readonly action: "challenge"; readonly why: "existing" | "disputed" | "admin" };

export function geoRefusalOutcome(input: GeoRefusalInput): GeoRefusalOutcome {
    if (input.existingSession) return { action: "challenge", why: "existing" };
    if (!input.corroborated) return { action: "challenge", why: "disputed" };
    if (input.adminWithStrongFactor) return { action: "challenge", why: "admin" };
    return { action: "block" };
}
