/**
 * Places, as core sees it: the one object that answers every question the
 * dashboard asks of this app.
 *
 * Core never imports Places' modules; it asks the app extension registry, and
 * this is what is registered there.
 */

import { stepNodeType } from "./automation-nodes";
import "./org-permissions";
import type { AppHostTypes } from "@polaris/app-host";

type AppExtension = AppHostTypes["AppExtension"];

// Places' modules are loaded when a hook runs. This module is loaded with core's
// registry, and what Places is built on reaches the session, the cameras and the
// container runtime.
const sweeps = () => import("./sweeps");
const overviewCards = () => import("./overview-widgets");
const lanDeviceLookup = () => import("./lan-devices");
const tvLookup = () => import("./tv-addresses");

const MINUTE = 60 * 1000;

export const placesExtension: AppExtension = {
    id: "home",

    lanDevices: async (addresses) => (await lanDeviceLookup()).lanDevices(addresses),

    tvsOnNetwork: async (viewer) => (await tvLookup()).tvsOnNetwork(viewer),

    powerOnTv: async (viewer, id, open) => (await tvLookup()).powerOnTv(viewer, id, open),

    televisions: async (user) => (await import("./televisions")).televisions(user),
    noticeRecords: async (user, ask) =>
        (await import("./notice-records")).noticeRecords(user, ask),

    jobs: () => [
        {
            key: "home-recording",
            // A minute, and each pass only tops up: a camera already writing a
            // segment is left alone, and one that has just finished starts the next.
            everyMs: Number(process.env.POLARIS_HOME_RECORDING_MS) || MINUTE,
            // Leased, because two runners would each start a segment on the same
            // camera and write the same footage to the disk twice.
            leaseMs: 20 * MINUTE,
            run: async () => (await sweeps()).sweepContinuousRecording()
        },
        {
            key: "home-availability",
            // A minute. A camera that has gone quiet is only useful to know about
            // quickly, and the pass is one cached frame per camera - which is what
            // the wall already asks for whenever somebody has it open.
            everyMs: Number(process.env.POLARIS_HOME_AVAILABILITY_MS) || MINUTE,
            // Leased: two runners asking the same camera at the same moment would
            // each decide it was the one to write the outage down, and the house
            // would be told twice.
            leaseMs: 5 * MINUTE,
            run: async () => (await import("./reachability")).sweepCameraReachability()
        },
        {
            key: "home-device-availability",
            everyMs: MINUTE,
            // Leased: it reads the accounts, and two runners would read each twice.
            leaseMs: 5 * MINUTE,
            run: async () => (await import("./device-outage")).sweepDeviceAvailability()
        },
        {
            key: "home-warm",
            // A minute. It only tops up and lets go - a relay already holding
            // the right cameras is asked one question and told nothing - and it
            // is also what restarts a relay whose camera connection stalled.
            everyMs: Number(process.env.POLARIS_HOME_WARM_MS) || MINUTE,
            // Leased: two runners telling the same relay to warm the same camera
            // is the camera dropped and dialed twice.
            leaseMs: 5 * MINUTE,
            run: async () => (await import("./warm")).sweepWarmCameras()
        },
        {
            key: "home-retention",
            // Footage is the only part of the house that grows whether or not anybody
            // uses it, so this is the job that decides whether a disk fills.
            everyMs: Number(process.env.POLARIS_HOME_RETENTION_MS) || 15 * MINUTE,
            // Leased: it removes files, and two runners racing on the same clip means
            // one of them fails on a file the other already dropped. Longer than the
            // cadence, so a pass that runs over does not have the next one start
            // beside it.
            leaseMs: 30 * MINUTE,
            run: async () => (await sweeps()).sweepHomeRetention()
        },
        {
            key: "home-readings",
            // Folds a week-old hour of readings into one row and drops what is
            // past the retention. Hourly: it only ever has an hour to fold.
            everyMs: Number(process.env.POLARIS_HOME_READINGS_MS) || 60 * MINUTE,
            // Leased past the hour it runs on: two passes folding the same hour
            // would count it twice.
            leaseMs: 90 * MINUTE,
            run: async () => (await import("./readings")).sweepReadings()
        },
        {
            key: "home-automations",
            // A minute, which is the finest time of day an automation can name.
            // A shorter delay inside a run sets its own timer as well; this is
            // what resumes everything else, including after a restart.
            everyMs: Number(process.env.POLARIS_HOME_AUTOMATIONS_MS) || MINUTE,
            // Leased: one runner asks the devices and walks the clock. The runs
            // themselves are claimed one by one, so a second runner could not
            // double a step - but it would double every call to the accounts.
            leaseMs: 5 * MINUTE,
            run: async () => (await import("./automation-runtime")).tickAutomations()
        }
    ],

    // Its triggers, conditions and steps in the central automations engine. The
    // triggers fire through the Places engine's own rules (automation-central).
    sceneSteps: [stepNodeType("device"), stepNodeType("privacy"), stepNodeType("run")],
    // Its "When / Only if / Do" editor over a graph of those nodes.
    automationBuilder: true,
    automationNodes: async () => (await import("./automation-central")).placesAutomationNodes(),
    // What a moved automation ran before the move, read from the Places tables.
    automationHistory: async (legacyRef) =>
        (await import("./automation-move")).legacyRuns(legacyRef),
    // A ring of automations that would keep setting each other off, said in the editor.
    automationWarnings: async (input) =>
        (await import("./automation-loop-check")).loopWarnings(input),
    // The central list narrowed to its automations: the chips' names, its New
    // menu and what has not moved yet.
    automationsFilter: async (ref) => (await import("./automation-filter")).automationsFilter(ref),

    // The Overview's cards: the devices somebody picks, at a glance, and the
    // controls they reach for. Loaded when a card is drawn or pressed; see
    // `overview-widgets`.
    overviewWidgets: () =>
        (["status", "controls"] as const).map((mode) => ({
            kind: mode === "status" ? "device-status" : "device-controls",
            defaultSize: "md" as const,
            describe: async () => (await overviewCards()).describeCard(mode),
            targets: async () => (await overviewCards()).deviceTargets(mode),
            read: async (targets: readonly string[]) =>
                (await overviewCards()).readDevices(targets, mode),
            act: async (
                targets: readonly string[],
                input: { item: string; control: string; value: boolean | number | string }
            ) => (await overviewCards()).operate(targets, input, mode)
        })),

    // Uninstalling with the data deletes the footage files too, not only the
    // rows that point at them.
    purgeInstallFiles: async (installedAppId) =>
        (await import("./recording")).deleteInstallFootage(installedAppId),

    onBoot: () => {
        // Bring Places' own containers - the camera relay, the vision worker, the
        // recognizer - to the version of Polaris that is running. They are built
        // and published by the same CI run as the dashboard and nothing else
        // upgrades them. Once per build, and only what is meant to be running.
        void import("./side-upgrade")
            .then(({ upgradeHomeServices }) => upgradeHomeServices())
            .catch((error) =>
                console.error("polaris: could not bring Home's own containers up to date:", error)
            );
        // Listen to the cameras that decide for themselves that something moved:
        // one long-poll per camera and no CPU. Does nothing without cameras.
        void import("./watcher")
            .then(({ startCameraWatcher }) => startCameraWatcher())
            .catch((error) => console.error("polaris: could not start the camera watcher:", error));
        // Keep every device account read in the background, as Home Assistant's
        // coordinator does, so what a door is doing is known with no screen
        // open. Once per process; does nothing without device accounts.
        void import("./device-watch")
            .then(({ startDeviceCoordinator }) => startDeviceCoordinator())
            .catch((error) =>
                console.error("polaris: could not start reading the devices:", error)
            );
    },

    // Places is the one app a single item of can be lent to somebody who holds
    // none of its permissions - one door, one camera - and somebody holding a key
    // to a door has an app to open.
    reaches: async (userId) => (await import("./sharing")).reachesPlaces(userId),

    // The weather outside their home, for a connected TV's Home screen.
    outsideWeather: async (user) => (await import("./outside-weather")).outsideWeather(user),

    // What a connected assistant may do in the house: see the devices, and -
    // on the scopes that say so - operate them and run its routines, by the
    // same rules as the screens.
    mcpTools: async () => (await import("./mcp-tools")).placesMcpTools(),

    // Bound to the tools above, so a deck reaches what an assistant does.
    deckActions: async () => (await import("./deck-actions")).placesDeckActions(),

    // What a person reads for each of those tools, in their language.
    mcpToolLabels: async (locale) =>
        (await import("../../messages")).placesCatalogs.pick(locale, ["mcpTools"])
            .mcpTools as Readonly<Record<string, string>>,

    // How `polaris_search` finds its devices, cameras, places, rooms and
    // routines, by the same rules.
    mcpSearch: async () => (await import("./mcp-search")).placesMcpSearch()
};
