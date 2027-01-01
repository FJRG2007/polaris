/** What a CI provider has to be able to do to take a job. */

export interface CiRunState {
    readonly phase: "pending" | "running" | "done" | "failed";
    readonly detail?: string;
}

/** The job a runner is booted for. */
export interface CiJob {
    /** Polaris' own id of this attempt, one per runner asked for. */
    readonly id: string;
    readonly name: string;
    readonly jitConfig: string;
    readonly guard: string;
}

export interface CiDriver<Config> {
    /** Its machines already carry GitHub's runner and it keeps secrets secret,
     *  so it is handed the job itself instead of a sealed start script. */
    readonly prebuilt?: boolean;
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
        job?: CiJob;
    }): Promise<{ externalId: string; externalUrl: string | null }>;
    state(input: { token: string; config: Config; externalId: string }): Promise<CiRunState>;
    cancel(input: { token: string; config: Config; externalId: string }): Promise<void>;
}
