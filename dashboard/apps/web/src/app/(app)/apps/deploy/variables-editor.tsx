"use client";

/**
 * A scope's variables - one service's, an environment's shared ones, or a
 * group's - in the shared variables editor (`components/variables`), read and
 * saved on the server with everything Deploy adds: secrets, links, sealing,
 * generators, sharing with every service, history and redeploying.
 */

import { useMemo } from "react";
import { RestoreHistoryButton } from "@/components/restore-history";
import { VariablesEditor as SharedVariablesEditor, type VariableSource } from "@/components/variables/variables-editor";
import type { EnvScope } from "@/lib/env-var-service";
import { listEnvVarsAction, revealEnvVarAction } from "./actions";
import * as polls from "./deploy-polls";
import {
    checkEnvVarAction,
    promoteEnvVarAction,
    redeployEnvScopeAction,
    saveEnvVarChangesAction,
    sealEnvVarAction,
    setEnvVarGeneratorAction,
    variableLinksAction
} from "./variable-actions";

/** The server behind one scope's variables. */
export function deployVariableSource(scope: EnvScope, scopeId: string, canWrite: boolean): VariableSource {
    return {
        secrets: true,
        list: () => listEnvVarsAction(scope, scopeId),
        reveal: (id) => revealEnvVarAction(id),
        revealAll: () => polls.envScopeValues({ scope, scopeId }),
        links: () => variableLinksAction({ scope, scopeId }),
        save: (changes, redeploy) => saveEnvVarChangesAction({ scope, scopeId, ...changes, redeploy }),
        redeploy: () => redeployEnvScopeAction({ scope, scopeId }),
        // Sharing with every service is a service's own variables' to offer.
        promote: scope === "application" ? (id) => promoteEnvVarAction({ id }) : undefined,
        seal: (id) => sealEnvVarAction({ id }),
        check: (id) => checkEnvVarAction({ id }),
        setGenerator: (id, generator, regenerate) => setEnvVarGeneratorAction({ id, generator, regenerate }),
        history: (onRestored) => (
            <RestoreHistoryButton target={{ kind: "env", scope, scopeId }} canRestore={canWrite} onRestored={onRestored} />
        )
    };
}

export function VariablesEditor({
    scope,
    scopeId,
    canWrite,
    canDeploy,
    redeployTarget,
    onConfigureShared,
    rawEditor
}: {
    scope: EnvScope;
    scopeId: string;
    canWrite: boolean;
    canDeploy: boolean;
    /** What a redeploy reaches, in words: "this service", "the services in Production". */
    redeployTarget: string;
    /** Opens the environment's shared variables. A service's editor offers it
     *  under its list, as Railway does; absent, nothing is offered. */
    onConfigureShared?: () => void;
    /** False under an access limit that does not let every value be taken. */
    rawEditor?: boolean;
}) {
    const source = useMemo(() => deployVariableSource(scope, scopeId, canWrite), [scope, scopeId, canWrite]);
    return (
        <SharedVariablesEditor
            source={source}
            canWrite={canWrite}
            canDeploy={canDeploy}
            redeployTarget={redeployTarget}
            onConfigureShared={scope === "application" ? onConfigureShared : undefined}
            rawEditor={rawEditor}
            referencesHint
        />
    );
}
