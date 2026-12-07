/**
 * The answer to "is this a Polaris?", under the address field while it is typed.
 *
 * The same shape as the dashboard's username field (`username-field.tsx`): the
 * address is read locally first, so a half-typed one says nothing and a
 * malformed one is answered without a request; only a well-formed address is
 * asked about, 400 ms after the last keystroke, and a newer keystroke cancels
 * the question in flight so a slow answer never lands on a different address.
 * Answers are remembered for a short while (`lib/server-identity`), so going
 * back to an address already asked about answers at once.
 */

import { useWords } from "./words";
import { useEffect, useState } from "react";
import { looksLikeAddress, readOrigin } from "@/lib/address";
import { createSameInstanceCheck } from "@/lib/same-instance";
import { createServerCheck, type ServerVerdict } from "@/lib/server-identity";
import { parseAccessLink, redeemAccessLink } from "@/lib/access-link";

const ASK_AFTER_MS = 400;

/** One memory for every field in the popup. */
const checker = createServerCheck();

export type AddressCheck =
    /** Empty, or not far enough along to be an address yet. Nothing is said. */
    | { readonly kind: "incomplete" }
    | { readonly kind: "invalid" }
    | { readonly kind: "checking"; readonly origin: string }
    /** An access link the instance no longer accepts: expired, or revoked. */
    | { readonly kind: "link-refused"; readonly origin: string }
    | (ServerVerdict & { readonly origin: string });

function read(typed: string): AddressCheck | { kind: "ask"; origin: string } {
    if (!typed.trim()) return { kind: "incomplete" };
    const origin = readOrigin(typed);
    if (!origin) return { kind: "invalid" };
    if (!looksLikeAddress(typed)) return { kind: "incomplete" };
    // An access link is always asked afresh: its credential may change the answer.
    if (parseAccessLink(typed)) return { kind: "ask", origin };
    const held = checker.peek(origin);
    return held ? { ...held, origin } : { kind: "ask", origin };
}

/** What is known about `typed` right now, asked again whenever it changes. */
export function useAddressCheck(typed: string): AddressCheck {
    const [state, setState] = useState<AddressCheck>({ kind: "incomplete" });

    useEffect(() => {
        const now = read(typed);
        if (now.kind !== "ask") {
            setState(now);
            return;
        }
        const { origin } = now;
        setState({ kind: "checking", origin });
        const controller = new AbortController();
        const timer = setTimeout(() => {
            // An access link (`lib/access-link`): its credential first, then the address
            // is asked with it. Any other text is asked as it is.
            const link = parseAccessLink(typed);
            const ready = link
                ? redeemAccessLink(link, controller.signal).then((outcome) => {
                      if (outcome === "ok") checker.forget(origin);
                      if (outcome === "refused" && !controller.signal.aborted) setState({ kind: "link-refused", origin });
                      return outcome !== "refused";
                  })
                : Promise.resolve(true);
            void ready
                .then((go) => (go ? checker.check(origin, controller.signal) : null))
                .then((verdict) => {
                    if (verdict && !controller.signal.aborted) setState({ ...verdict, origin });
                })
                .catch(() => undefined);
        }, ASK_AFTER_MS);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [typed]);

    return state;
}

const sameInstance = createSameInstanceCheck();

/**
 * Which listed server the checked address is the same Polaris as, or null. Asked
 * once the address answered as a Polaris, and also when it could not be read -
 * an untrusted certificate on the local name of a Polaris already listed is the
 * usual reason - so that is what the line says instead.
 */
export function useSameInstance(check: AddressCheck, listed: readonly string[]): string | null {
    const [same, setSame] = useState<{
        readonly origin: string;
        readonly as: string | null;
    } | null>(null);
    const asks =
        check.kind === "polaris" || check.kind === "unreachable" || check.kind === "unconfirmed";
    const origin = asks ? check.origin : null;
    const key = listed.join(" ");
    useEffect(() => {
        if (!origin) return;
        let current = true;
        void sameInstance(origin, key ? key.split(" ") : [])
            .catch(() => null)
            .then((as) => {
                if (current) setSame({ origin, as });
            });
        return () => {
            current = false;
        };
    }, [origin, key]);
    return origin && same?.origin === origin ? same.as : null;
}

/** Whether the address may be added: a Polaris, or one only the worker can confirm. */
export function addable(check: AddressCheck): boolean {
    return check.kind === "polaris" || check.kind === "unconfirmed";
}

/** The line under the field. Nothing while there is nothing to say. */
export function AddressNote({ check }: { check: AddressCheck }): React.JSX.Element | null {
    const t = useWords();
    if (check.kind === "incomplete") return null;
    const host = check.kind === "invalid" ? "" : new URL(check.origin).host;
    const [tone, text] = ((): [string, string] => {
        switch (check.kind) {
            case "invalid":
                return ["bad", t("errors.notAnAddress")];
            case "checking":
                return ["wait", t("servers.check.checking", { host })];
            case "polaris":
                return check.name
                    ? ["good", t("servers.check.polarisNamed", { name: check.name })]
                    : ["good", t("servers.check.polaris", { host })];
            case "starting":
                return ["bad", t("servers.check.starting", { host })];
            case "not-polaris":
                return ["bad", t("servers.check.notPolaris", { host })];
            case "redirects":
                return ["bad", t("servers.check.redirects", { host })];
            case "unreachable":
                return ["bad", t("servers.check.unreachable", { host })];
            case "unconfirmed":
                return ["wait", t("servers.check.unconfirmed")];
            case "link-refused":
                return ["bad", t("servers.check.linkRefused")];
        }
    })();
    return (
        <p className={`check ${tone}`} role="status" aria-live="polite">
            {text}
        </p>
    );
}
