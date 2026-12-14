/**
 * Mail filters as something that leaves the account they were written in: a
 * file somebody exports and imports again, and the copy a share hands to
 * somebody else.
 *
 * A filter points at things by id - a folder on one mailbox, a label of one
 * person - and an id means nothing anywhere else. So the portable form names
 * them instead, and importing maps each name back to a folder or label the
 * importer has (or makes one). Pure: the caller supplies the lookups.
 */

import { sameAddress } from "./mailbox.js";
import type { MailFilterDefinition, MailFilterGroup, MailFilterStep } from "./mailbox.js";
import {
    MAIL_FILTER_FILE_FORMAT,
    MAIL_FILTER_FILE_VERSION,
    type MailFilterFile,
    type MailFilterPortable,
    type MailFilterPortableStep
} from "./schemas/mailbox.js";

export interface MailFilterNames {
    folderName: (id: string) => string | undefined;
    labelName: (id: string) => string | undefined;
}

/** A saved filter as a file holds it. A step pointing at a folder or label the
 *  lookup does not know is left out rather than written with an id. */
export function mailFilterToPortable(
    filter: { readonly name: string; readonly enabled: boolean; readonly definition: MailFilterDefinition },
    names: MailFilterNames
): MailFilterPortable {
    const actions = filter.definition.actions.flatMap<MailFilterPortableStep>((step) => {
        if (step.kind === "move") {
            const folderName = names.folderName(step.folder);
            return folderName ? [{ id: step.id, kind: "move", folderName }] : [];
        }
        if (step.kind === "label") {
            const labelName = names.labelName(step.label);
            return labelName ? [{ id: step.id, kind: "label", labelName }] : [];
        }
        return [step as MailFilterPortableStep];
    });
    return {
        name: filter.name,
        enabled: filter.enabled,
        definition: {
            triggers: filter.definition.triggers.map((trigger) => ({ id: trigger.id, kind: "arrival" })),
            conditions: {
                match: filter.definition.conditions.match,
                groups: filter.definition.conditions.groups.map((group) => ({
                    ...group,
                    items: [...group.items]
                }))
            },
            actions
        }
    } as MailFilterPortable;
}

/** A filters file around some filters. */
export function mailFilterFile(filters: readonly MailFilterPortable[]): MailFilterFile {
    return { format: MAIL_FILTER_FILE_FORMAT, version: MAIL_FILTER_FILE_VERSION, filters: [...filters] };
}

/** The key a folder or label name is matched by: case and surrounding space
 *  do not make two names different. */
export function mailFilterNameKey(name: string): string {
    return name.trim().toLowerCase();
}

/** Every folder and label name some filters point at, each once, as written
 *  the first time it appears. */
export function mailFilterPortableNeeds(filters: readonly MailFilterPortable[]): {
    folders: string[];
    labels: string[];
} {
    const folders = new Map<string, string>();
    const labels = new Map<string, string>();
    for (const filter of filters) {
        for (const step of filter.definition.actions) {
            if (step.kind === "move" && !folders.has(mailFilterNameKey(step.folderName)))
                folders.set(mailFilterNameKey(step.folderName), step.folderName);
            if (step.kind === "label" && !labels.has(mailFilterNameKey(step.labelName)))
                labels.set(mailFilterNameKey(step.labelName), step.labelName);
        }
    }
    return { folders: [...folders.values()], labels: [...labels.values()] };
}

/**
 * A portable filter back as a definition, with each name resolved to an id.
 * A step whose name resolves to nothing is left out; the result may then have
 * no step but "stop", which the caller refuses with the editor's own schema.
 */
export function mailFilterFromPortable(
    portable: MailFilterPortable,
    resolve: { folder: (name: string) => string | undefined; label: (name: string) => string | undefined }
): MailFilterDefinition {
    const actions = portable.definition.actions.flatMap<MailFilterStep>((step) => {
        if (step.kind === "move") {
            const folder = resolve.folder(step.folderName);
            return folder ? [{ id: step.id, kind: "move", folder }] : [];
        }
        if (step.kind === "label") {
            const label = resolve.label(step.labelName);
            return label ? [{ id: step.id, kind: "label", label }] : [];
        }
        return [step as MailFilterStep];
    });
    return {
        triggers: portable.definition.triggers,
        conditions: portable.definition.conditions as MailFilterDefinition["conditions"],
        actions
    };
}

/** Whether a definition still does something once "stop" is set aside. */
export function mailFilterDoesSomething(actions: readonly { readonly kind: string }[]): boolean {
    return actions.some((step) => step.kind !== "stop");
}

/**
 * The copy of a filter a share hands to somebody else.
 *
 * Nothing in it may name what the recipient cannot see: no folder or label id
 * (they travel by name, as in a file), no forward (the address is the
 * sender's), and no condition that quotes one of the sender's own addresses -
 * those are dropped, and a group left empty with them. Null when nothing that
 * matches or nothing that acts is left, which is a filter not worth sharing,
 * and null when dropping them would make the copy catch more mail than the
 * original did (a condition taken out of an "all" group, or an "any" group
 * emptied while every group has to hold): the recipient would get a filter
 * that does something the sender's never did.
 */
export function mailFilterShareCopy(
    filter: { readonly name: string; readonly enabled: boolean; readonly definition: MailFilterDefinition },
    names: MailFilterNames,
    privateAddresses: readonly string[]
): MailFilterPortable | null {
    const held = privateAddresses.map((one) => one.trim()).filter((one) => one.length > 0);
    const quotesPrivate = (value: string) =>
        held.some(
            (address) => sameAddress(address, value) || value.toLowerCase().includes(address.toLowerCase())
        );
    const kept = filter.definition.conditions.groups.map<MailFilterGroup>((group) => ({
        ...group,
        items: group.items.filter(
            (item) => !quotesPrivate(item.value) && !(item.alternatives ?? []).some(quotesPrivate)
        )
    }));
    const everyGroup = filter.definition.conditions.match !== "any";
    const broadened = kept.some((group, index) => {
        const dropped = group.items.length < filter.definition.conditions.groups[index]!.items.length;
        if (!dropped) return false;
        // Fewer conditions that must all hold match more; fewer alternatives
        // match less.
        // A group emptied out stops counting: that loosens the filter only
        // when every group had to hold.
        return group.items.length > 0 ? group.match !== "any" : everyGroup;
    });
    if (broadened) return null;
    const groups = kept.filter((group) => group.items.length > 0);
    const portable = mailFilterToPortable(
        {
            name: filter.name,
            enabled: true,
            definition: {
                ...filter.definition,
                conditions: { ...filter.definition.conditions, groups },
                actions: filter.definition.actions.filter((step) => step.kind !== "forward")
            }
        },
        names
    );
    if (groups.length === 0 || !mailFilterDoesSomething(portable.definition.actions)) return null;
    return portable;
}
