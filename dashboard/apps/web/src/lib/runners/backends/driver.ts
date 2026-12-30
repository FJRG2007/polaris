/** What a CI provider has to be able to do to take a job. */

export interface CiRunState {
    readonly phase: "pending" | "running" | "done" | "failed";
    readonly detail?: string;
}

export interface CiDriver<Config> {
    /** Put the key and the start stub at the provider. Returns the configuration
     *  with what was learned along the way. Safe to repeat. */
    setup(input: {
        token: string;
        config: Config;
        key: string;
        writeFile: (repo: string, branch: string, path: string, content: string) => Promise<void>;
    }): Promise<Config>;
    start(input: {
        token: string;
        config: Config;
        sealed: string;
    }): Promise<{ externalId: string; externalUrl: string | null }>;
    state(input: { token: string; config: Config; externalId: string }): Promise<CiRunState>;
    cancel(input: { token: string; config: Config; externalId: string }): Promise<void>;
}
