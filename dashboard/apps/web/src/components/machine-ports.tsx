"use client";

/**
 * The ports of one machine that are on an address of their own, drawn in the screen of
 * the app that runs it: the same cards and the same dialog the shared ports have.
 */

import { ShareCard } from "@/app/(app)/apps/tunnels/shares-view";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { ShareDialog } from "@/app/(app)/apps/tunnels/share-dialog";
import type { MachinePorts as Ports } from "@/lib/deploy/wireguard/machine-ports";

export interface MachinePortsProps {
    readonly machine: string;
    readonly ports: Ports;
    readonly open: (input: object) => Promise<{ error?: string }>;
    readonly onShared: () => void | Promise<void>;
    readonly onStop: (id: string) => void;
}

export function MachinePorts({ machine, ports, open, onShared, onStop }: MachinePortsProps) {
    return (
        <ClientMessages
            namespaces={["tunnels"]}
            fallback={<div className="h-24 animate-pulse rounded-md bg-muted" />}
        >
            <div className="flex min-w-0 flex-col gap-3">
                <div className="flex justify-end">
                    <ShareDialog orgs={ports.orgs} source={{ name: machine, open, onShared }} />
                </div>
                {ports.shares.map((share) => (
                    <ShareCard
                        key={share.id}
                        share={share}
                        status={ports.statuses[share.id] ?? null}
                        onStop={() => onStop(share.id)}
                    />
                ))}
            </div>
        </ClientMessages>
    );
}
