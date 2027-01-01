/**
 * What an administrator lets the services of this Polaris do on its servers.
 * Shared by the form and the server; the decision is pure so it is asserted on its own.
 */

import { z } from "zod";
import { normalizeRegistryHost } from "@/lib/registries/registry-form";

/** The most places images may be listed as coming from. */
export const MAX_REGISTRIES = 50;

/** `ghcr.io/Acme/` typed any way, as `ghcr.io/acme`. A bare `acme` is Docker Hub's. */
export function registryEntry(value: string): string {
    const bare = value
        .trim()
        .toLowerCase()
        .replace(/^[a-z]+:\/\//, "")
        .replace(/\/+$/, "");
    const [first = "", ...rest] = bare.split("/");
    const isHost = /[.:]/.test(first) || first === "localhost";
    return isHost ? [normalizeRegistryHost(first), ...rest].join("/") : `docker.io/${bare}`;
}

const entrySchema = z
    .string()
    .max(200)
    .transform(registryEntry)
    .refine((entry) =>
        /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)*$/.test(entry)
    );

export const serviceRulesSchema = z.object({
    /** Folders of the server only inside the project's own. */
    ownFoldersOnly: z.boolean(),
    /** Where a ready-made image may come from; none listed is anywhere. */
    registries: z
        .array(entrySchema)
        .max(MAX_REGISTRIES)
        .transform((entries) => [...new Set(entries)]),
    /** An image whose program runs as root is refused, whatever its service says. */
    refuseRoot: z.boolean()
});
export type ServiceRules = z.infer<typeof serviceRulesSchema>;

export const NO_RULES: ServiceRules = { ownFoldersOnly: false, registries: [], refuseRoot: false };

/** An image as `host/path`, with what the short names of Docker Hub leave out. */
export function fullImageName(image: string): string {
    const name = image.trim().replace(/@.*$/, "").replace(/:[^/:]*$/, "");
    const [first = "", ...rest] = name.split("/");
    if (rest.length > 0 && (/[.:]/.test(first) || first === "localhost"))
        return [normalizeRegistryHost(first), ...rest.map((part) => part.toLowerCase())].join("/");
    return `docker.io/${rest.length === 0 ? "library/" : ""}${name.toLowerCase()}`;
}

export function imageAllowed(image: string, registries: readonly string[]): boolean {
    if (registries.length === 0) return true;
    const name = fullImageName(image);
    return registries.some((entry) => name === entry || name.startsWith(`${entry}/`));
}

/** What one service asks for, as far as the rules care. */
export interface RuledService {
    readonly projectSlug: string;
    readonly volumes: readonly {
        readonly name: string;
        readonly kind: string;
        readonly source: string | null;
    }[];
    /** The ready-made image it runs, or null when it is built from source. */
    readonly image: string | null;
}

export type RuleBroken =
    | { readonly rule: "folder"; readonly subject: string }
    | { readonly rule: "registry"; readonly subject: string };

/** The first rule a service breaks. Root is found out later, from the image itself. */
export function brokenRule(rules: ServiceRules, service: RuledService): RuleBroken | null {
    if (rules.ownFoldersOnly) {
        const own = `polaris/deploy/${service.projectSlug}`;
        const outside = service.volumes.find((volume) => {
            const source = volume.source ?? volume.name;
            return volume.kind === "bind" && source !== own && !source.startsWith(`${own}/`);
        });
        if (outside) return { rule: "folder", subject: outside.name };
    }
    if (service.image && !imageAllowed(service.image, rules.registries))
        return { rule: "registry", subject: service.image };
    return null;
}

/** Whether a change lets services do anything they could not do before. */
export function loosens(before: ServiceRules, after: ServiceRules): boolean {
    const opened =
        before.registries.length > 0 &&
        (after.registries.length === 0 ||
            after.registries.some((entry) => !imageAllowed(`${entry}/x`, before.registries)));
    return (
        (before.ownFoldersOnly && !after.ownFoldersOnly) ||
        (before.refuseRoot && !after.refuseRoot) ||
        opened
    );
}
