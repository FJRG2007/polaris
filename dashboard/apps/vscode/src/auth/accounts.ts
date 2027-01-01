/**
 * The instances this editor is signed in to, and which one is in use. Their
 * keys live in `SecretStorage` and are never written anywhere else.
 */

import * as vscode from "vscode";
import { PolarisClient } from "../api/client";

export interface Instance {
    readonly origin: string;
    readonly email: string;
    readonly name: string;
}

const LIST = "polaris.instances";
const ACTIVE = "polaris.active";
const secretOf = (origin: string): string => `polaris.key:${origin}`;

export class Accounts {
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChange = this.changed.event;
    /** Set when the server ended a sign-in, until it has been said. */
    lost = "";

    constructor(private readonly context: Pick<vscode.ExtensionContext, "globalState" | "secrets">) {}

    list(): Instance[] {
        return this.context.globalState.get<Instance[]>(LIST, []);
    }

    active(): Instance | undefined {
        const chosen = this.context.globalState.get<string>(ACTIVE);
        const all = this.list();
        return all.find((entry) => entry.origin === chosen) ?? all[0];
    }

    async client(): Promise<PolarisClient | undefined> {
        const instance = this.active();
        if (!instance) return undefined;
        const token = await this.context.secrets.get(secretOf(instance.origin));
        if (!token) return undefined;
        // A key revoked on the server ends the sign-in here too.
        return new PolarisClient(instance.origin, token, () => {
            this.lost = instance.origin;
            void this.forget(instance.origin);
        });
    }

    async add(instance: Instance, token: string): Promise<void> {
        await this.context.secrets.store(secretOf(instance.origin), token);
        const rest = this.list().filter((entry) => entry.origin !== instance.origin);
        await this.context.globalState.update(LIST, [...rest, instance]);
        await this.use(instance.origin);
    }

    async use(origin: string): Promise<void> {
        await this.context.globalState.update(ACTIVE, origin);
        this.changed.fire();
    }

    /** Drop the key and the instance here, without asking the server. */
    async forget(origin: string): Promise<void> {
        await this.context.secrets.delete(secretOf(origin));
        await this.context.globalState.update(LIST, this.list().filter((entry) => entry.origin !== origin));
        this.changed.fire();
    }

    /** Sign out of the instance in use. False when the server could not be told,
     *  so the key is still listed under Sessions there. */
    async signOut(): Promise<boolean> {
        const instance = this.active();
        if (!instance) return true;
        const client = await this.client();
        let revoked = false;
        try {
            await client?.request("DELETE", "/api/vscode/session", { signal: AbortSignal.timeout(10_000) });
            revoked = client !== undefined;
        } catch (caught) {
            revoked = (caught as { kind?: string }).kind === "signedOut";
        }
        await this.forget(instance.origin);
        return revoked;
    }
}
