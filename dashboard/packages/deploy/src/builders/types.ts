/**
 * Build model. A builder is a pure function that turns an application's source
 * settings into a normalized BuildSpec; a separate pure generator turns a spec
 * into the argv the runtime runs (locally through the host daemon's validated
 * build endpoint, or remotely as a bash command). No side effects, no I/O.
 */

import type { BuildLimits } from "../ports.js";

export type BuildMethod = "image" | "dockerfile" | "nixpacks" | "buildpacks" | "static" | "compose";

/** Raw source settings for one application (decoded from Application.sourceConfig). */
export interface BuildInput {
    readonly method: BuildMethod;
    readonly name: string;
    readonly commitSha?: string;
    /** Directory the build runs in on the target (clone dir or context root). */
    readonly contextPath: string;
    /**
     * Subdirectory of the context this application lives in, for a repository that
     * holds several. Empty means the repository root.
     *
     * The context stays the whole checkout either way: an app in a monorepo is built
     * from a lockfile and shared packages that sit above it, so narrowing the context
     * to its own directory would break the build it is meant to enable. This says
     * where to look, not what to send.
     */
    readonly rootDirectory?: string;
    /** method "image": the image reference to pull and run. */
    readonly imageRef?: string;
    /** method "dockerfile": path relative to the context (default "Dockerfile"). */
    readonly dockerfilePath?: string;
    /** method "dockerfile": multi-stage target. */
    readonly targetStage?: string;
    readonly buildArgs?: Readonly<Record<string, string>>;
    /** Build every step again instead of reusing what earlier builds left. */
    readonly noCache?: boolean;
    /** The most its builds may take from the machine they run on. */
    readonly limits?: BuildLimits;
    /** method "buildpacks": builder image (default paketo jammy base). */
    readonly builder?: string;
    /** method "static": directory of static output to serve. */
    readonly staticDir?: string;
    /** method "compose": the compose file contents. */
    readonly composeYaml?: string;
    /**
     * The immutable image this deployment is kept as, and the deployment it
     * belongs to. Whatever the deploy pulls or builds is pinned under this name
     * once it has it, so the release can be run again later exactly as it was.
     */
    readonly release?: { readonly image: string; readonly deploymentId: string };
    /**
     * Run this kept release image and nothing else: no clone, no build, no pull.
     * Set for a rollback, whose whole point is that the image already exists.
     */
    readonly rollbackImage?: string;
    /**
     * A release built somewhere else - on somebody's own machine - and uploaded as
     * a gzipped `docker save` archive of its kept image. Loaded onto the machine
     * and run as it is: nothing is fetched, built or pinned. `archive` is a path
     * on the machine Polaris runs on.
     */
    readonly prebuilt?: { readonly image: string; readonly archive: string; readonly bytes: number };
}

/** Normalized build description with the resolved image tag. */
export interface BuildSpec {
    readonly method: BuildMethod;
    /** "" for image (pulls imageRef) and compose (compose builds inline). */
    readonly imageTag: string;
    readonly imageRef?: string;
    readonly contextPath: string;
    readonly rootDirectory?: string;
    readonly dockerfilePath?: string;
    readonly targetStage?: string;
    readonly buildArgs: Readonly<Record<string, string>>;
    readonly builder?: string;
    readonly staticDir?: string;
    readonly composeYaml?: string;
}

export const DEFAULT_BUILDPACKS_BUILDER = "paketobuildpacks/builder-jammy-base";
export const DEFAULT_DOCKERFILE = "Dockerfile";
