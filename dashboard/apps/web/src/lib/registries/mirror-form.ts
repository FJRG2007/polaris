/** The Docker Hub mirror: how its address is written, and what a server answers. Pure. */

import { z } from "zod";

/** Google's public copy of the images most people pull. */
export const PUBLIC_MIRROR = "https://mirror.gcr.io";

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** One stored form: `https://host[:port]`. Anything it is not is left as typed. */
export function tidyMirror(typed: string): string {
    const text = typed.trim().toLowerCase().replace(/\/+$/, "");
    return !text || text.includes("://") ? text : `https://${text}`;
}

function isMirror(address: string): boolean {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return false;
    }
    return (
        url.origin === address &&
        url.protocol === "https:" &&
        url.port !== "0" &&
        url.hostname.length <= 253 &&
        url.hostname.split(".").every((label) => LABEL.test(label))
    );
}

/** Docker Hub is what is copied, not a copy of it. */
const isDockerHub = (address: string) => /(^|[./])docker\.(io|com)(:\d+)?$/.test(address);

/** The messages are the keys under `mirror` in the registries' texts. */
export const mirrorSchema = z
    .string()
    .max(300, "invalid")
    .transform(tidyMirror)
    .superRefine((address, ctx) => {
        const message = address.startsWith("http://")
            ? "needsHttps"
            : !isMirror(address)
              ? "invalid"
              : isDockerHub(address)
                ? "isDockerHub"
                : null;
        if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    });

export const MIRROR_STATES = ["on", "off", "unsupported", "refused"] as const;
export type MirrorState = (typeof MIRROR_STATES)[number];

export function parseMirror(output: string): MirrorState | null {
    const said = /^POLARIS_MIRROR=([a-z]+)$/m.exec(output)?.[1];
    return MIRROR_STATES.find((one) => one === said) ?? null;
}

export interface MirrorView {
    readonly mirror: string | null;
    readonly servers: readonly {
        readonly id: string;
        /** Null for the machine Polaris runs on, when nobody named it. */
        readonly name: string | null;
        /** "waiting" while it is on its way, "silent" when the server did not answer. */
        readonly state: MirrorState | "waiting" | "silent";
    }[];
}
