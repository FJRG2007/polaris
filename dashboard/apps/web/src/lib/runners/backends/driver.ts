/** What a CI provider has to be able to do to take a job. */

export interface CiRunState {
    readonly phase: "pending" | "running" | "done" | "failed";
    readonly detail?: string;
}

export interface CiDriver<Config> {
    /** Put the key and the start stub at the provider. Returns the configuration
     *  with what was learned along the way. Safe to repeat. No repository is
     *  ever written to: not the person's, not one made for them. */
    setup(input: {
        token: string;
        config: Config;
        key: string;
        /** Projects other accounts of this person already use. */
        taken: readonly string[];
        /** Keep what was made so far, so a failed setup is resumed, not redone. */
        remember: (config: Config) => Promise<void>;
    }): Promise<Config>;
    start(input: {
        token: string;
        config: Config;
        sealed: string;
    }): Promise<{ externalId: string; externalUrl: string | null }>;
    state(input: { token: string; config: Config; externalId: string }): Promise<CiRunState>;
    cancel(input: { token: string; config: Config; externalId: string }): Promise<void>;
}
