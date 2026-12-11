"use client";

/**
 * Every image a server runs - Polaris's own, apps, agent sessions, the rest -
 * one row per image however many containers use it, with its newest scan's
 * counts and its findings a click away. Where the server cannot list its
 * containers, apps are scanned one by one as before.
 */

import { Package } from "lucide-react";
import * as actions from "../actions/security";
import { hostUi } from "@polaris/app-host/client";
import type { SecurityTranslator } from "../lib/i18n";
import { useCallback, useEffect, useState } from "react";
import { FindingsTable, type ImageFinding } from "./findings-table";
import type { Sidecar } from "@polaris/deploy";
import {
    Badge,
    Button,
    Card,
    CardBody,
    ConfirmDeleteDialog,
    EmptyState,
    Skeleton,
    TagList
} from "@polaris/ui";

type Images = Extract<Awaited<ReturnType<typeof actions.serverImagesAction>>, { ok: true }>["data"];
type Submit = (
    work: () => Promise<{ ok: boolean; error?: string }>,
    done?: string
) => Promise<void>;

const SOURCE_TONE: Record<string, "primary" | "neutral" | "warning"> = {
    polaris: "primary",
    app: "neutral",
    agent: "neutral",
    other: "warning"
};
const COUNTED = ["critical", "high", "medium", "low"] as const;

export function ImagesPanel({
    t,
    apps,
    targetId,
    submit
}: {
    t: SecurityTranslator;
    apps: readonly { id: string; name: string }[];
    targetId: string;
    submit: Submit;
}) {
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState<string | null>(null);
    const [findings, setFindings] = useState<ImageFinding[] | null>(null);
    const [findingsFailed, setFindingsFailed] = useState(false);
    const [turningOff, setTurningOff] = useState<Sidecar | null>(null);
    const [turnOffPending, setTurnOffPending] = useState(false);

    // Read through the shared live read, so two tabs on this server ask once
    // between them while a scan is running, and a revisit paints the rows it
    // showed last straight away. Another server is another key, which starts
    // from nothing rather than from this one's rows.
    const read = useCallback(async (): Promise<Images> => {
        const result = await actions.serverImagesAction({ targetId });
        if (!result.ok) throw new Error("failed");
        return result.data;
    }, [targetId]);
    const live = hostUi.liveRead.useLiveRead<Images>({
        load: read,
        cacheKey: `security-server-images:${targetId}`,
        intervalMs: 8000,
        // Polled only while a scan is waiting or running, as before.
        paused: !busy
    });
    // A kept copy whose first read failed is a failed first read: the screen
    // renders what it rendered before there was a kept copy at all.
    const data = live.firstFailed ? null : live.data;
    const failed = live.error !== null || live.firstFailed;
    const load = live.refresh;
    const scanning =
        data?.images.some(
            (image) => image.scan?.state === "queued" || image.scan?.state === "running"
        ) ?? false;
    useEffect(() => {
        setBusy(scanning);
    }, [scanning]);

    const readFindings = async (scanId: string) => {
        setFindings(null);
        setFindingsFailed(false);
        const result = await actions.findingsAction({ scanId });
        if (!result.ok) return setFindingsFailed(true);
        setFindings(result.data);
    };

    if (failed && !data) {
        return (
            <EmptyState
                icon={<Package />}
                title={t("loadFailed")}
                action={<Button onClick={() => void load()}>{t("tryAgain")}</Button>}
            />
        );
    }
    if (data && !data.available)
        return <AppsFallback t={t} apps={apps} targetId={targetId} submit={submit} />;

    return (
        <Card>
            <CardBody className="flex flex-col gap-2">
                <p className="text-sm text-muted-foreground">{t("images.allHint")}</p>
                {data && data.images.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("images.none")}</p>
                ) : (
                    <table className="w-full text-sm">
                        <thead className="text-muted-foreground">
                            <tr>
                                <th
                                    scope="col"
                                    className="w-full max-w-0 px-2 py-1.5 text-start font-medium"
                                >
                                    {t("images.image")}
                                </th>
                                <th
                                    scope="col"
                                    className="hidden px-2 py-1.5 text-start font-medium lg:table-cell"
                                >
                                    {t("images.who")}
                                </th>
                                <th scope="col" className="px-2 py-1.5 text-start font-medium">
                                    {t("images.lastScan")}
                                </th>
                                <th scope="col" className="px-2 py-1.5">
                                    <span className="sr-only">{t("images.run")}</span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {data === null
                                ? [0, 1, 2].map((row) => (
                                      <tr key={row} className="border-t border-border">
                                          <td className="w-full max-w-0 px-2 py-2">
                                              <Skeleton className="h-4 w-48 max-w-full" />
                                          </td>
                                          <td className="hidden px-2 py-2 lg:table-cell">
                                              <Skeleton className="h-5 w-16" />
                                          </td>
                                          <td className="px-2 py-2">
                                              <Skeleton className="h-5 w-24" />
                                          </td>
                                          <td className="px-2 py-2">
                                              <Skeleton className="h-6 w-16" />
                                          </td>
                                      </tr>
                                  ))
                                : data.images.map((image) => {
                                      const scan = image.scan;
                                      const counts = scan?.summary as
                                          Record<string, unknown> | undefined;
                                      const expanded =
                                          open === image.imageId && scan?.state === "done";
                                      return [
                                          <tr
                                              key={image.imageId}
                                              className="border-t border-border align-top"
                                          >
                                              <td className="w-full max-w-0 px-2 py-1.5">
                                                  <span
                                                      className="block truncate font-medium"
                                                      title={`${image.ref}\n${image.imageId}`}
                                                  >
                                                      {image.ref}
                                                  </span>
                                                  <span
                                                      className="block truncate text-xs text-muted-foreground"
                                                      title={image.users.join(", ")}
                                                  >
                                                      <span className="lg:hidden">
                                                          {t(`images.source.${image.source}`)}{" "}
                                                          -{" "}
                                                      </span>
                                                      {image.users.join(", ")}
                                                  </span>
                                                  {(image.sidecars ?? []).map((sidecar) => (
                                                      <span
                                                          key={sidecar.project}
                                                          className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
                                                      >
                                                          <span
                                                              className="min-w-0 truncate"
                                                              title={sidecar.project}
                                                          >
                                                              {t("images.startedBy", {
                                                                  feature: t(
                                                                      `images.feature.${sidecar.feature}`
                                                                  )
                                                              })}
                                                          </span>
                                                          <span
                                                              className="shrink-0"
                                                              title={
                                                                  sidecar.canTurnOff
                                                                      ? undefined
                                                                      : t("images.turnOffDenied")
                                                              }
                                                          >
                                                              <Button
                                                                  size="xs"
                                                                  variant="ghost"
                                                                  disabled={!sidecar.canTurnOff}
                                                                  onClick={() =>
                                                                      setTurningOff(sidecar)
                                                                  }
                                                              >
                                                                  {t("images.turnOff")}
                                                              </Button>
                                                          </span>
                                                      </span>
                                                  ))}
                                              </td>
                                              <td className="hidden px-2 py-1.5 lg:table-cell">
                                                  <Badge
                                                      variant={
                                                          SOURCE_TONE[image.source] ?? "neutral"
                                                      }
                                                  >
                                                      {t(`images.source.${image.source}`)}
                                                  </Badge>
                                              </td>
                                              <td className="px-2 py-1.5">
                                                  {!scan ? (
                                                      <span className="text-muted-foreground">
                                                          {t("images.notScanned")}
                                                      </span>
                                                  ) : scan.state !== "done" ? (
                                                      <span className="text-muted-foreground">
                                                          {scan.state === "failed" && scan.error
                                                              ? t(`errors.${scan.error}` as never)
                                                              : t(`state.${scan.state}` as never)}
                                                      </span>
                                                  ) : (
                                                      <TagList>
                                                          {COUNTED.filter(
                                                              (sev) =>
                                                                  Number(counts?.[sev] ?? 0) > 0
                                                          ).map((sev) => (
                                                              <Badge
                                                                  key={sev}
                                                                  variant={
                                                                      sev === "medium"
                                                                          ? "warning"
                                                                          : sev === "low"
                                                                            ? "neutral"
                                                                            : "danger"
                                                                  }
                                                              >
                                                                  {t(`images.severity.${sev}`)}{" "}
                                                                  {Number(counts?.[sev])}
                                                              </Badge>
                                                          ))}
                                                          {COUNTED.every(
                                                              (sev) =>
                                                                  Number(counts?.[sev] ?? 0) === 0
                                                          ) ? (
                                                              <Badge variant="success">
                                                                  {t("images.clean")}
                                                              </Badge>
                                                          ) : null}
                                                      </TagList>
                                                  )}
                                              </td>
                                              <td className="whitespace-nowrap px-2 py-1.5 text-end">
                                                  {image.home ? (
                                                      <Button asChild size="xs" variant="ghost">
                                                          <a
                                                              href={image.home}
                                                              title={
                                                                  image.source === "polaris"
                                                                      ? t("images.openOwn")
                                                                      : t("images.openDeploy")
                                                              }
                                                          >
                                                              {t("images.open")}
                                                          </a>
                                                      </Button>
                                                  ) : null}
                                                  {scan?.state === "done" ? (
                                                      <Button
                                                          size="xs"
                                                          variant="ghost"
                                                          aria-expanded={expanded}
                                                          onClick={() => {
                                                              if (expanded) return setOpen(null);
                                                              setOpen(image.imageId);
                                                              void readFindings(scan.id);
                                                          }}
                                                      >
                                                          {expanded ? t("hide") : t("details")}
                                                      </Button>
                                                  ) : null}
                                                  <Button
                                                      size="xs"
                                                      variant="outline"
                                                      disabled={
                                                          scan?.state === "queued" ||
                                                          scan?.state === "running"
                                                      }
                                                      onClick={() =>
                                                          void submit(
                                                              () =>
                                                                  actions.scanServerImageAction({
                                                                      targetId,
                                                                      imageId: image.imageId
                                                                  }),
                                                              t("queued")
                                                          ).then(load)
                                                      }
                                                  >
                                                      {t("images.run")}
                                                  </Button>
                                              </td>
                                          </tr>,
                                          expanded && scan ? (
                                              <tr key={`${image.imageId}-findings`}>
                                                  {/* Three columns are drawn at every width and the
                                                      Who column only from lg, so the span covers three
                                                      and a cell of its own fills the fourth where it
                                                      exists. A span of four below lg added a column of
                                                      its own, empty, that the table handed width to. */}
                                                  <td colSpan={3} className="px-2 pb-3">
                                                      <FindingsTable
                                                          t={t}
                                                          findings={findings}
                                                          failed={findingsFailed}
                                                          onRetry={() => void readFindings(scan.id)}
                                                      />
                                                  </td>
                                                  <td className="hidden lg:table-cell" />
                                              </tr>
                                          ) : null
                                      ];
                                  })}
                        </tbody>
                    </table>
                )}
                <ConfirmDeleteDialog
                    open={turningOff !== null}
                    onOpenChange={(next) => {
                        if (!next && !turnOffPending) setTurningOff(null);
                    }}
                    kind={t("images.tunnelKind")}
                    name={turningOff?.project ?? ""}
                    requireTyping={false}
                    question={
                        turningOff
                            ? t("images.turnOffQuestion", {
                                  feature: t(`images.feature.${turningOff.feature}`)
                              })
                            : null
                    }
                    title={
                        turningOff
                            ? t("images.turnOffTitle", {
                                  feature: t(`images.feature.${turningOff.feature}`)
                              })
                            : null
                    }
                    description={t("images.turnOffBody")}
                    confirmLabel={t("images.turnOff")}
                    pending={turnOffPending}
                    onConfirm={() => {
                        const sidecar = turningOff;
                        if (!sidecar) return;
                        setTurnOffPending(true);
                        void submit(async () => {
                            const result = await actions.turnOffSidecarAction({
                                feature: sidecar.feature,
                                project: sidecar.project
                            });
                            if (result.ok) await load();
                            return result;
                        }).finally(() => {
                            setTurnOffPending(false);
                            setTurningOff(null);
                        });
                    }}
                />
            </CardBody>
        </Card>
    );
}

/** No container listing on this server: scan each app's running image. */
function AppsFallback({
    t,
    apps,
    targetId,
    submit
}: {
    t: SecurityTranslator;
    apps: readonly { id: string; name: string }[];
    targetId: string;
    submit: Submit;
}) {
    return (
        <Card>
            <CardBody className="flex flex-col gap-2">
                <p className="text-sm text-muted-foreground">{t("images.hint")}</p>
                <p className="text-sm text-muted-foreground">{t("images.listUnavailable")}</p>
                {apps.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("images.noApps")}</p>
                ) : null}
                <ul className="flex flex-col gap-1">
                    {apps.map((app) => (
                        <li key={app.id} className="flex min-w-0 items-center gap-2 text-sm">
                            <span className="min-w-0 flex-1 truncate" title={app.name}>
                                {app.name}
                            </span>
                            <Button
                                size="xs"
                                variant="outline"
                                onClick={() =>
                                    void submit(
                                        () =>
                                            actions.scanImageAction({
                                                targetId,
                                                applicationId: app.id
                                            }),
                                        t("queued")
                                    )
                                }
                            >
                                {t("images.run")}
                            </Button>
                        </li>
                    ))}
                </ul>
            </CardBody>
        </Card>
    );
}
