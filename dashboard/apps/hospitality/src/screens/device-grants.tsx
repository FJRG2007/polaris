"use client";
/**
 * What the linked device on this screen may do, so a screen hides a button the
 * server would refuse (`outcome()` checks the same role on every action).
 * Outside a linked device - a signed-in person - nothing is hidden here; their
 * Polaris permissions decide on the server as before.
 */
import { createContext, useContext, type ReactNode } from "react";
import { capabilitiesOf, type DeviceCapability, type DeviceRole } from "../model/device-roles";

const Grants = createContext<readonly DeviceCapability[] | null>(null);

export function DeviceGrants({ role, children }: { role: DeviceRole; children: ReactNode }) {
    return <Grants.Provider value={capabilitiesOf(role)}>{children}</Grants.Provider>;
}

/** Whether this screen's device may do `capability`; always true when signed in. */
export function useDeviceCan(capability: DeviceCapability): boolean {
    const grants = useContext(Grants);
    return grants === null || grants.includes(capability);
}

/** Whether the person signed in holds `hospitality.refunds` (or `hospitality.use`, which grants it); missing reads as yes. */
const Corrections = createContext<boolean>(true);

export function PersonGrants({
    corrections,
    children
}: {
    corrections: boolean;
    children: ReactNode;
}) {
    return <Corrections.Provider value={corrections}>{children}</Corrections.Provider>;
}

/**
 * Whether this screen may correct a check - void a payment, reopen a bill -
 * the way the server decides it: the device's role takes payments, and the
 * person signed in may refund, void and discount. A manager's approval is
 * still asked for on top (lib/approval).
 */
export function useMayCorrect(): boolean {
    return useContext(Corrections) && useDeviceCan("pay");
}
