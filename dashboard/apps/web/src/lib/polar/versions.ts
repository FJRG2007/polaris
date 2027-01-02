/**
 * The versions of a Polar conversation.
 *
 * Every message knows the one it follows (`parentId`). Editing a message, or
 * regenerating an answer, adds a sibling under the same parent instead of
 * replacing it, so the conversation is a tree and the screen shows one path
 * through it. These are the pure steps the panel needs: learn the path it is
 * showing, list a message's versions, and the path through another version.
 *
 * Client-safe.
 */

import type { UIMessage } from "ai";

export interface VersionNode {
    message: UIMessage;
    parentId: string | null;
}

/** Messages by id, in the order they were first seen (oldest first). */
export type VersionTree = Map<string, VersionNode>;

/**
 * Adds the path on screen to the tree. A message already known keeps its
 * parent - an id names one place in the tree for ever - but its content is
 * refreshed, because a stream or an approval changes a message in place.
 */
export function learnPath(
    tree: VersionTree,
    messages: readonly UIMessage[],
    known?: ReadonlyMap<string, string | null>
): void {
    messages.forEach((message, index) => {
        const existing = tree.get(message.id);
        if (existing) {
            existing.message = message;
            return;
        }
        const parentId = known?.has(message.id)
            ? (known.get(message.id) ?? null)
            : (messages[index - 1]?.id ?? null);
        tree.set(message.id, { message, parentId });
    });
}

/** An answer that shows nothing: no text, no tool call, no file, no failure
 *  notice - a turn handed to another model before it said a word, or one
 *  stopped at once. Reasoning alone is not an answer. */
export function isEmptyAnswer(message: UIMessage): boolean {
    if (message.role !== "assistant") return false;
    return message.parts.every(
        (part) =>
            part.type === "step-start" ||
            part.type === "reasoning" ||
            (part.type === "text" && !part.text.trim())
    );
}

/** Every version of the turn this message is one of, oldest first. An empty
 *  answer is not a version worth paging to ("3 of 3" on a blank turn), unless
 *  it is the one on screen. */
export function versionsOf(tree: VersionTree, id: string): string[] {
    const node = tree.get(id);
    if (!node) return [id];
    const versions: string[] = [];
    for (const [key, entry] of tree) {
        if (entry.parentId !== node.parentId || entry.message.role !== node.message.role) continue;
        if (key !== id && isEmptyAnswer(entry.message)) continue;
        versions.push(key);
    }
    return versions;
}

/** The newest message that follows this one, or null at the end of a path. An
 *  answer stopped before it said anything is taken only when it is all there is. */
function newestChild(tree: VersionTree, id: string): string | null {
    let found: string | null = null;
    let blank: string | null = null;
    for (const [key, entry] of tree) {
        if (entry.parentId !== id) continue;
        if (isEmptyAnswer(entry.message)) blank = key;
        else found = key;
    }
    return found ?? blank;
}

/**
 * The path to show when the message at `index` is switched to `version`: what
 * came before it unchanged, then that version, then the newest answer to it,
 * and so on to the end.
 */
export function pathThrough(
    tree: VersionTree,
    messages: readonly UIMessage[],
    index: number,
    version: string
): UIMessage[] {
    const path = messages.slice(0, index);
    const seen = new Set<string>();
    let current: string | null = version;
    while (current && !seen.has(current)) {
        seen.add(current);
        const node = tree.get(current);
        if (!node) break;
        path.push(node.message);
        current = newestChild(tree, current);
    }
    return path;
}
