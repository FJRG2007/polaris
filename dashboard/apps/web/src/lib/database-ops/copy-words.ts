/**
 * What copying a database says when it cannot, in the reader's words.
 *
 * The work runs at night as well as behind a screen, so it refuses in English;
 * Databases and Backups both show it. Each sentence is written here as it is
 * thrown, with its names in braces, and read back into its key in the
 * `databases` catalog.
 */

import type { NamespaceTranslator } from "@/lib/i18n/types";

type Words = NamespaceTranslator<"databases">;

/** Every sentence, by its key under `copySaid`. */
export const COPY_SAID = {
    connectionGone: "That connection is not there any more.",
    noDatabaseNamed:
        "{name} names no database to copy. Set one on the connection in Databases.",
    versionUnknown:
        "{name} did not say which version it is, so there are no tools to copy it with.",
    notOpened: "{name} could not be opened.",
    cannotReceive: "This server cannot receive files yet. Update Polaris and try again.",
    noContainers: "This Polaris cannot run containers, which copying a database needs.",
    toolsNotStarted:
        "The tools for {engine} {version} could not be started. Check that this server has internet access and free disk space.",
    tunnelNotHanded:
        "The SSH tunnel to {name} could not be handed to the copy. Update Polaris and try again.",
    tunnelNotOpened: "The SSH tunnel to {name} did not open.",
    notWhole: "The copy did not arrive whole. Try again.",
    olderServer:
        "{name} runs version {target} and the data comes from version {source}. Upgrade it first. Nothing was changed.",
    redisElsewhere:
        "A copy of Redis can only be loaded into one Polaris runs. {name} runs somewhere else, so nothing was changed.",
    readOnly:
        "{name} is read-only. Allow changes in the connection's settings first. Nothing was changed.",
    otherEngineCopy: "That copy is of a different engine from {name}. Nothing was changed.",
    redisName:
        "Redis can only be copied when the connection checks who signed the certificate, not the name on it. Change that in the connection's settings.",
    polarisItself:
        "Polaris's own database cannot be moved from here. Use Settings to export all of Polaris.",
    spread: "{name} is spread over several servers, so it cannot be copied as one database.",
    nothingToCopy: "{name} holds nothing a copy can be made of.",
    intoItself: "A database cannot be copied into itself.",
    otherEngine: "{target} runs a different engine from {source}.",
    alreadyCopying: "Data is already being copied into {name}. Wait for it to finish.",
    wentWrong: "Something went wrong while copying. The source was not changed.",
    restarted:
        "Polaris restarted before this finished. The source was not changed. Start it again.",
    notCopiedOut: "{name} could not be copied out.",
    tooNew:
        "{name} runs version {version}, which is newer than any Polaris offers yet. Nothing was created.",
    notCreated: "The new database could not be created.",
    notStarted:
        "{name} was created but did not start. Open it in Deploy to see why, then copy the data into it.",
    notKept: "What {name} holds now could not be backed up, so nothing was replaced.",
    dumpFailed: "Copying the data out failed: {said}",
    loadFailed: "Loading the copy failed: {said}",
    checkFailed: "Checking the copy is whole failed: {said}",
    wipeFailed: "Removing the current contents failed: {said}",
    planMissing: "That plan does not exist"
} as const;

const SHAPES = Object.entries(COPY_SAID).map(([key, sentence]) => {
    const names: string[] = [];
    const pattern = sentence
        .split(/(\{\w+\})/)
        .map((part) => {
            if (!/^\{\w+\}$/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            names.push(part.slice(1, -1));
            return "(.+?)";
        })
        .join("");
    return { key: key as keyof typeof COPY_SAID, pattern: new RegExp(`^${pattern}$`, "s"), names };
});

/** The sentence in the reader's language, or null when it is not one of these. */
export function copyText(t: Words, message: string): string | null {
    for (const { key, pattern, names } of SHAPES) {
        const match = pattern.exec(message);
        if (!match) continue;
        const values = Object.fromEntries(names.map((name, at) => [name, match[at + 1] ?? ""]));
        return t(`copySaid.${key}`, values as never);
    }
    return null;
}
