/**
 * The chats one person holds with one agent, as a short tree: its home chat
 * first, then side chats newest first, each branch under the chat it came
 * from. Pure.
 */

export interface AgentChat {
    readonly id: string;
    readonly title: string;
    readonly branchRootId: string | null;
    readonly updatedAt: string;
}

export interface AgentChatNode extends AgentChat {
    readonly home: boolean;
    /** A branch of the chat above it. */
    readonly branch: boolean;
}

export function agentChatTree(chats: readonly AgentChat[], homeId: string): AgentChatNode[] {
    const ids = new Set(chats.map((chat) => chat.id));
    const branches = new Map<string, AgentChat[]>();
    const roots: AgentChat[] = [];
    for (const chat of chats) {
        const root = chat.branchRootId;
        if (root && root !== chat.id && ids.has(root))
            branches.set(root, [...(branches.get(root) ?? []), chat]);
        else roots.push(chat);
    }
    const newest = (left: AgentChat, right: AgentChat) =>
        right.updatedAt.localeCompare(left.updatedAt);
    roots.sort(
        (left, right) =>
            Number(right.id === homeId) - Number(left.id === homeId) || newest(left, right)
    );
    return roots.flatMap((root) => [
        { ...root, home: root.id === homeId, branch: false },
        ...(branches.get(root.id) ?? [])
            .sort(newest)
            .map((chat) => ({ ...chat, home: false, branch: true }))
    ]);
}
