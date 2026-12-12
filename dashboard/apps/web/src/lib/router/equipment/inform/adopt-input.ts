/**
 * What the "adopt by address" form sends, normalized and validated by the same
 * code in the browser and on the server. Pure and client-safe.
 */

import { z } from "zod";
import { isPrivateIp } from "@polaris/core";

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const NO_CONTROL = /^[^\p{Cc}]*$/u;

/** One normalizer for the form and the server. */
export function normalizeAddressInput(value: {
    address?: unknown;
    username?: unknown;
    password?: unknown;
}) {
    return {
        address: typeof value.address === "string" ? value.address.trim() : "",
        username: typeof value.username === "string" ? value.username.trim() : "",
        password: typeof value.password === "string" ? value.password : ""
    };
}

export const adoptAddressSchema = z.object({
    address: z
        .string()
        .min(1, "required")
        .regex(IPV4, "badHost")
        .refine((value) => isPrivateIp(value), "notLan"),
    username: z.string().min(1, "required").max(64, "tooLong").regex(NO_CONTROL, "badText"),
    password: z.string().min(1, "required").max(128, "tooLong").regex(NO_CONTROL, "badText")
});
export type AdoptAddressInput = z.input<typeof adoptAddressSchema>;
