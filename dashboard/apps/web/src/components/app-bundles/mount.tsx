"use client";

/**
 * Where an installed app's client component is drawn when the app came as a
 * bundle.
 *
 * Next compiles the client components it knows about into its own chunks; an
 * app's arrive afterwards, as ES modules the browser imports from the app's
 * bundle. The server half of the app draws this in their place with the module's
 * address and the props the component was given, and this loads the module and
 * draws the component with them.
 *
 * Nothing is drawn until the module is here, as nothing would be while its chunk
 * loads for a component Next compiled. A load the network cut is retried by
 * itself (`part-retry`); one that still failed offers Try again, and tries again
 * by itself when the connection comes back or the page is looked at again.
 */

import { Button } from "@polaris/ui";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type ComponentType } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { loadRuntime, onPartRecovery } from "@/components/app-bundles/part-retry";

type State = { component?: ComponentType<Record<string, unknown>>; failed?: boolean };

export function AppBundleMount({
    src,
    name,
    props
}: {
    src: string;
    name: string;
    props: Record<string, unknown>;
}) {
    const t = useTranslations("components");
    const router = useRouter();
    const [state, setState] = useState<State>({});
    // Bumped by "Try again", and by the connection coming back, to load the
    // part again without reloading the page (BUG-0206).
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let live = true;
        loadRuntime()
            .then((runtime) => runtime.loadAppModule(src, router))
            .then((module) => {
                const component = module[name];
                if (!live) return;
                if (typeof component !== "function" && typeof component !== "object") {
                    throw new Error(`${src} has no ${name}`);
                }
                setState({ component: component as ComponentType<Record<string, unknown>> });
            })
            .catch((error: unknown) => {
                console.error(`polaris: an app component could not be loaded (${name}):`, error);
                if (live) setState({ failed: true });
            });
        return () => {
            live = false;
        };
    }, [src, name, router, attempt]);

    const failed = state.failed === true;
    const retry = useCallback(() => {
        setState({});
        setAttempt((n) => n + 1);
    }, []);
    useEffect(() => (failed ? onPartRecovery(retry) : undefined), [failed, retry]);

    if (state.failed) {
        return (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <p className="min-w-0">{t("appBundles.partFailed")}</p>
                <Button variant="secondary" size="sm" onClick={retry}>
                    {t("appBundles.partRetry")}
                </Button>
            </div>
        );
    }
    const Component = state.component;
    return Component ? <Component {...props} /> : null;
}
