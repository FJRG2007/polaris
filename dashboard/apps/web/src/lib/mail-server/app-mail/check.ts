/** Whether mail to an address could arrive, without writing to it. */

import { z } from "zod";
import { resolve4, resolve6, resolveMx } from "node:dns/promises";

export const checkEmailSchema = z.object({ email: z.string().trim().min(1).max(320) });

export type AddressProblem = "address" | "domain" | "suppressed";

const NONE = new Set(["ENOTFOUND", "ENODATA", "ENODOMAIN"]);
const none = (caught: unknown) => NONE.has((caught as { code?: string } | null)?.code ?? "");

/** True, false, or null when the lookup itself failed. */
async function takesMail(domain: string): Promise<boolean | null> {
    try {
        const records = await resolveMx(domain);
        // A single empty name is a domain saying it takes no mail (RFC 7505).
        if (records.length > 0) return records.some((record) => record.exchange !== "" && record.exchange !== ".");
    } catch (caught) {
        if (!none(caught)) return null;
    }
    // With no MX, mail goes to the domain's own address (RFC 5321 section 5.1).
    const found = await Promise.allSettled([resolve4(domain), resolve6(domain)]);
    if (found.some((one) => one.status === "fulfilled" && one.value.length > 0)) return true;
    return found.every((one) => one.status === "rejected" && none(one.reason)) ? false : null;
}

export async function checkAddress(
    typed: string,
    isSuppressed: (address: string) => Promise<boolean>
): Promise<{ address: string; deliverable: boolean | null; problem: AddressProblem | null }> {
    const address = typed.trim().toLowerCase();
    if (!z.string().email().max(254).safeParse(address).success)
        return { address, deliverable: false, problem: "address" };
    if (await isSuppressed(address)) return { address, deliverable: false, problem: "suppressed" };
    const takes = await takesMail(address.split("@")[1]!);
    return { address, deliverable: takes, problem: takes === false ? "domain" : null };
}
