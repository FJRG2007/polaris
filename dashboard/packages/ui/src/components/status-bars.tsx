"use client";

/**
 * A service's recent days as bars: up, degraded, down or no data, with a tooltip
 * that follows the pointer, pins on touch and moves with the keyboard.
 *
 * Vendored under the license below (see NOTICE.md). Changed here: its animation and rolling
 * number libraries are CSS, its words come from `useUiStrings`, its colors are
 * this package's tokens.
 */

/*
 * MIT License
 *
 * Copyright (c) 2026 ObsidianUI
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties } from "react";
import type { ComponentProps, PointerEvent as ReactPointerEvent } from "react";
import { cn } from "../lib/cn";
import { useLocale } from "../i18n";
import { RollingText } from "./rolling-text";
import { useUiStrings } from "../lib/ui-strings";

export type StatusLevel = "up" | "degraded" | "down" | "none";

export type StatusIncident = {
  title: string;
  /** Minutes it lasted. */
  minutes?: number;
  status?: "degraded" | "down";
};

export type StatusDay = {
  /** ISO date, for example "2026-09-21". */
  date: string;
  /** Overrides the status derived from the minutes below. "none" means no data for the day. */
  status?: StatusLevel;
  /** Minutes of full outage. Counts against uptime. */
  downtime?: number;
  /** Minutes of degraded service. Shown, but does not count against uptime. */
  degraded?: number;
  /** Overrides the day's uptime percentage (0–100). */
  uptime?: number;
  incidents?: StatusIncident[];
};

const DAY_MS = 86_400_000;
/** How long the tooltip takes to fade out before it leaves the document. */
const TOOLTIP_EXIT_MS = 80;

const parseIsoDate = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
export const toIsoDate = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Builds one entry per UTC day from `from` to `to`, inclusive. Days without an entry count as operational. */
export function fillStatusDays(from: string, to: string, entries: StatusDay[] = []): StatusDay[] {
  const byDate = new Map(entries.map((day) => [day.date, day]));
  const days: StatusDay[] = [];
  for (let time = parseIsoDate(from), end = parseIsoDate(to); time <= end; time += DAY_MS) {
    const date = toIsoDate(time);
    days.push(byDate.get(date) ?? { date });
  }
  return days;
}

function subscribeToDayChange(onChange: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  const schedule = () => {
    timer = setTimeout(() => {
      onChange();
      schedule();
    }, DAY_MS - (Date.now() % DAY_MS) + 1_000);
  };
  // Background tabs throttle timers, so a returning visitor re-checks the date.
  const onVisible = () => {
    if (document.visibilityState === "visible") onChange();
  };
  schedule();
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

/** Today's UTC date as an ISO string. It is `null` during server rendering and rolls over at UTC midnight. */
export function useStatusToday(): string | null {
  return useSyncExternalStore(subscribeToDayChange, () => toIsoDate(Date.now()), () => null);
}

export function getDayStatus(day: StatusDay): StatusLevel {
  if (day.status) return day.status;
  if ((day.downtime ?? 0) > 0) return "down";
  if ((day.degraded ?? 0) > 0) return "degraded";
  return "up";
}

export const getDayUptime = (day: StatusDay) => day.uptime ?? Math.max(0, 100 - ((day.downtime ?? 0) / 1440) * 100);

const BAR: Record<StatusLevel, string> = {
  up: "bg-[color-mix(in_oklab,var(--status-bars-up)_75%,transparent)]",
  degraded: "bg-[var(--status-bars-degraded)]",
  down: "bg-[var(--status-bars-down)]",
  none: "bg-[var(--status-bars-empty)]",
};
const DOT: Record<StatusLevel, string> = {
  up: "bg-[var(--status-bars-up)]",
  degraded: "bg-[var(--status-bars-degraded)]",
  down: "bg-[var(--status-bars-down)]",
  none: "bg-muted-foreground/50",
};
/** "1h 5m" in the viewer's own units. */
export function formatStatusDuration(minutes: number, locale: string): string {
  const unit = (value: number, name: "hour" | "minute") =>
    new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "narrow" }).format(value);
  if (minutes < 60) return unit(Math.max(1, Math.round(minutes)), "minute");
  const hours = unit(Math.floor(minutes / 60), "hour");
  const rest = Math.round(minutes % 60);
  return rest ? `${hours} ${unit(rest, "minute")}` : hours;
}

export type StatusBarsProps = Omit<ComponentProps<"div">, "children"> & {
  /** One entry per day, oldest first. The last entry is today. */
  days: StatusDay[];
  /** The service or component being tracked. */
  label: string;
  /** Status shown in the header. Defaults to today's. */
  current?: StatusLevel;
  /** Words for the header where the state has a name of its own, such as maintenance. */
  currentText?: string;
  /** The header dot's color class for such a state. */
  currentDot?: string;
  /** Most days to show. Narrow containers step down to 60, then 30. */
  maxDays?: number;
  /** Narrowest a bar may draw, in pixels, before fewer days are shown. */
  minBarWidth?: number;
  /** Hides the name, status and axis, for a denser list. */
  compact?: boolean;
  loading?: boolean;
  locale?: string;
};

export function StatusBars({
  days,
  label,
  current,
  currentText,
  currentDot,
  maxDays = 90,
  minBarWidth = 3,
  compact = false,
  loading = false,
  locale: localeProp,
  className,
  ...rest
}: StatusBarsProps) {
  const viewer = useLocale();
  const locale = localeProp ?? viewer;
  const words = useUiStrings().statusBars;
  const WORD: Record<StatusLevel, string> = { up: words.operational, degraded: words.degradedShort, down: words.outage, none: words.noData };
  const CURRENT: Record<StatusLevel, string> = { ...WORD, degraded: words.degraded };
  const formatDuration = (minutes: number) => formatStatusDuration(minutes, locale);
  const uid = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);
  const [keyboard, setKeyboard] = useState(false);

  useEffect(() => {
    const element = wrap.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const gap = 2;
  const fits = width ? Math.floor((width + gap) / (minBarWidth + gap)) : maxDays;
  const count = [maxDays, 60, 30].filter((n) => n <= maxDays).find((n) => n <= fits) ?? Math.max(1, fits);
  const shown = useMemo(() => {
    const tail = days.slice(-count);
    // Pad the front with empty days so a new service still reads as a full range.
    const pad = Array.from({ length: Math.max(0, count - tail.length) }, (): StatusDay => ({ date: "", status: "none" }));
    return [...pad, ...tail];
  }, [days, count]);

  const measured = shown.filter((day) => day.date && getDayStatus(day) !== "none");
  const uptime = measured.length ? measured.reduce((sum, day) => sum + getDayUptime(day), 0) / measured.length : null;
  const newest = days.at(-1);
  const today = newest ? getDayStatus(newest) : "none";
  const now = current ?? today;

  const dateFormat = useMemo(() => new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }), [locale]);
  const longFormat = useMemo(() => new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }), [locale]);
  const axisFormat = useMemo(() => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" }), [locale]);
  const percentFormat = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 2, minimumFractionDigits: 0 }), [locale]);
  const formatDate = (iso: string, format: Intl.DateTimeFormat) => (iso ? format.format(parseIsoDate(iso)) : "");
  const percent = (value: number) => `${percentFormat.format(Math.floor(value * 100) / 100)}%`;
  const firstDate = shown[0]?.date;

  const describe = (day: StatusDay) => {
    if (!day.date) return words.noData;
    const status = getDayStatus(day);
    const parts = [formatDate(day.date, longFormat), WORD[status]];
    if (status !== "none") parts.push(words.uptime(percent(getDayUptime(day))));
    for (const incident of day.incidents ?? []) {
      parts.push(incident.minutes ? words.incidentFor(incident.title, formatDuration(incident.minutes)) : incident.title);
    }
    return parts.join(", ");
  };

  // One tooltip glides between bars and stays inside the strip at both ends.
  const [tip, setTip] = useState({ x: 0, glide: false });
  const visible = useRef(false);
  const point = (index: number, instant: boolean) => {
    const x = ((index + 0.5) * (width + gap)) / shown.length - gap / 2;
    setTip({ x, glide: !instant && visible.current });
    visible.current = true;
    setActive(index);
  };
  const hide = () => {
    visible.current = false;
    setActive(null);
    setPinned(false);
    setKeyboard(false);
  };
  const indexAt = (event: ReactPointerEvent) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return Math.min(shown.length - 1, Math.max(0, Math.floor(((event.clientX - rect.left) / rect.width) * shown.length)));
  };

  // A tap pins the tooltip on touch screens; the next tap elsewhere releases it.
  useEffect(() => {
    if (!pinned) return;
    const away = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) {
        visible.current = false;
        setActive(null);
        setPinned(false);
      }
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [pinned]);

  // The tooltip stays drawn for the length of its fade after the pointer leaves.
  const open = active !== null && !loading;
  const [last, setLast] = useState<number | null>(null);
  if (active !== null && active !== last) setLast(active);
  useEffect(() => {
    if (open || last === null) return;
    const timer = setTimeout(() => setLast(null), TOOLTIP_EXIT_MS);
    return () => clearTimeout(timer);
  }, [open, last]);
  const tipIndex = active ?? last;
  const tipDay = tipIndex !== null ? (shown[tipIndex] ?? null) : null;
  const tipShift = -Math.min(1, Math.max(0, tip.x / (width || 1))) * 100;
  const glide = tip.glide ? "transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none" : undefined;
  const tipStatus = tipDay?.date ? getDayStatus(tipDay) : "none";
  const cellId = (index: number) => `${uid}-day-${index}`;

  return (
    <div
      data-slot="status-bars"
      data-state={loading ? "loading" : now}
      aria-busy={loading || undefined}
      className={cn("polaris-status-bars flex w-full min-w-0 flex-col text-foreground", className)}
      {...rest}
    >
      {!compact && (
        <div className="mb-2.5 flex items-center justify-between gap-3">
          <span className="min-w-0 truncate text-[13px] font-medium tracking-[-0.01em]">{label}</span>
          <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-muted-foreground">
            <span aria-hidden className="relative grid size-2 place-items-center">
              {!loading && !currentText && (now === "down" || now === "degraded") && (
                <span className={cn("polaris-status-bars__ping absolute inset-0 rounded-full", DOT[now])} />
              )}
              <span className={cn("size-1.5 rounded-full", loading ? "bg-muted-foreground/50" : (currentDot ?? DOT[now]))} />
            </span>
            {loading ? words.checking : (currentText ?? CURRENT[now])}
          </span>
        </div>
      )}

      <div
        ref={wrap}
        // A timeline runs left to right in every language; the pointer math counts on it.
        dir="ltr"
        className="relative"
        // Listening here rather than on the strip keeps the tooltip open while the cursor moves onto it.
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse" && !pinned && !keyboard) hide();
        }}
      >
        <div
          role="grid"
          aria-label={uptime === null ? words.strip(label, count) : `${words.strip(label, count)}, ${words.uptime(percent(uptime))}`}
          aria-readonly
          aria-activedescendant={keyboard && active !== null ? cellId(active) : undefined}
          tabIndex={loading ? -1 : 0}
          data-hovering={active !== null || undefined}
          onPointerMove={(event) => {
            if (loading || event.pointerType !== "mouse" || pinned) return;
            const index = indexAt(event);
            if (index !== active) point(index, false);
          }}
          onPointerDown={(event) => {
            if (loading || event.pointerType === "mouse") return;
            const index = indexAt(event);
            if (pinned && index === active) return hide();
            point(index, true);
            setPinned(true);
          }}
          onFocus={(event) => {
            if (!event.currentTarget.matches(":focus-visible") || loading) return;
            setKeyboard(true);
            point(active ?? shown.length - 1, true);
          }}
          onBlur={hide}
          onKeyDown={(event) => {
            if (loading) return;
            if (event.key === "Escape") return hide();
            const last = shown.length - 1;
            const from = active ?? last;
            const to =
              event.key === "ArrowLeft" ? Math.max(0, from - 1)
              : event.key === "ArrowRight" ? Math.min(last, from + 1)
              : event.key === "Home" ? 0
              : event.key === "End" ? last
              : event.key === "PageUp" ? Math.max(0, from - 7)
              : event.key === "PageDown" ? Math.min(last, from + 7)
              : null;
            if (to === null) return;
            event.preventDefault();
            setKeyboard(true);
            point(to, true);
          }}
          className={cn(
            "group/strip flex h-8 rounded-[3px] outline-none",
            "focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[3px] focus-visible:outline-ring",
          )}
          style={{ gap }}
        >
          <div role="row" className="contents">
            {shown.map((day, index) => {
              const status = day.date ? getDayStatus(day) : "none";
              return (
                <div
                  key={day.date || `pad-${index}`}
                  id={cellId(index)}
                  role="gridcell"
                  aria-label={describe(day)}
                  data-status={status}
                  data-active={active === index || undefined}
                  className={cn(
                    "min-w-0 flex-1 origin-bottom rounded-[2px] transition-[opacity,transform] duration-150 ease-out",
                    loading ? "polaris-status-bars__pulse bg-[var(--status-bars-empty)]" : BAR[status],
                    // Pointing at one day quiets the rest so its color reads against them.
                    "group-data-[hovering]/strip:opacity-35 data-[active]:opacity-100 data-[active]:scale-y-[1.08] motion-reduce:data-[active]:scale-y-100",
                  )}
                />
              );
            })}
          </div>
        </div>

        {tipDay && !loading && (
          <div
            aria-hidden
            data-slot="status-bars-tooltip"
            className={cn("pointer-events-none absolute top-0 z-20", glide)}
            style={{ left: 0, transform: `translateX(${tip.x}px)` }}
          >
            <div className={cn("pointer-events-auto pb-2.5", glide)} style={{ transform: `translate(${tipShift}%, -100%)` } as CSSProperties}>
              <div className={open ? "polaris-status-bars__tip" : "polaris-status-bars__tip polaris-status-bars__tip--leaving"}>
                <div dir="auto" className="w-max max-w-64 rounded-lg border border-border bg-elevated px-2.5 py-2 text-[12px] leading-4 text-foreground shadow-lg">
                  <div className="flex items-baseline justify-between gap-4">
                    <span className="font-medium">{tipDay.date ? formatDate(tipDay.date, dateFormat) : words.beforeTracking}</span>
                    {tipStatus !== "none" && (
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{percent(getDayUptime(tipDay))}</span>
                    )}
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-muted-foreground">
                    <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT[tipStatus])} />
                    {WORD[tipStatus]}
                    {tipStatus === "down" && tipDay.downtime && !tipDay.incidents?.length ? (
                      <span className="text-muted-foreground">· {words.downFor(formatDuration(tipDay.downtime))}</span>
                    ) : null}
                    {tipStatus === "degraded" && tipDay.degraded && !tipDay.incidents?.length ? (
                      <span className="text-muted-foreground">· {formatDuration(tipDay.degraded)}</span>
                    ) : null}
                  </div>
                  {tipStatus === "up" && !tipDay.incidents?.length && <div className="mt-1 text-muted-foreground">{words.noIncidents}</div>}
                  {tipDay.incidents?.map((incident, index) => (
                    <div key={index} className="mt-1.5 border-t border-border pt-1.5 text-muted-foreground first-of-type:mt-2">
                      {incident.title}
                      {incident.minutes ? <span className="tabular-nums text-muted-foreground"> · {formatDuration(incident.minutes)}</span> : null}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {!compact && (
        <div className="mt-2 flex items-center gap-3 text-[11px] text-muted-foreground">
          <span className="shrink-0 tabular-nums">{firstDate ? formatDate(firstDate, axisFormat) : words.daysAgo(count)}</span>
          <span aria-hidden className="h-px flex-1 bg-border" />
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {loading ? (
              words.loading
            ) : uptime === null ? (
              words.noDataYet
            ) : (
              <RollingText text={words.uptime(`${percentFormat.format(Math.floor(uptime * 100) / 100)}%`)} />
            )}
          </span>
          <span aria-hidden className="h-px flex-1 bg-border" />
          <span className="shrink-0">{words.today}</span>
        </div>
      )}
    </div>
  );
}

export default StatusBars;
