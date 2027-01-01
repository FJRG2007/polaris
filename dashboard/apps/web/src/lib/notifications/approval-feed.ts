/**
 * A permission prompt the moment it is asked, for the phone apps: the Android
 * app hears it on its notices stream and draws Allow and Deny itself.
 *
 * In this process only, like the sign-in approvals: the hook that asks and the
 * stream that listens are served by the same server.
 */

export interface ApprovalNotice {
    readonly userId: string;
    readonly sessionId: string;
    readonly requestId: string;
    readonly title: string;
    readonly body: string;
}

type Listener = (notice: ApprovalNotice) => void;

const store = globalThis as unknown as { polarisApprovalListeners?: Set<Listener> };

function listeners(): Set<Listener> {
    return (store.polarisApprovalListeners ??= new Set());
}

export function publishApproval(notice: ApprovalNotice): void {
    for (const listener of listeners()) listener(notice);
}

/** Listen until the returned function is called. */
export function subscribeApprovals(listener: Listener): () => void {
    listeners().add(listener);
    return () => listeners().delete(listener);
}
