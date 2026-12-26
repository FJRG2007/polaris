/**
 * A request to build an automation (or a routine, scene or mode) is told apart
 * from one to operate something now: "create a cinema mode that turns off the
 * lights" must end as a draft, never with the lights switched off.
 *
 * Pure.
 */

/** A verb that builds, then within a few words the thing being built. */
const BUILDS =
    /(?<!\p{L})(?:create|make|build|set ?up|add|crea(?:r|me)?|haz(?:me)?|hacer|monta(?:r|me)?|configura(?:r|me)?|programa(?:r|me)?)(?!\p{L})(?:\s+[\p{L}\p{N}'-]+){0,4}?\s+(?:automations?|automatizaci[oó]n(?:es)?|routines?|rutinas?|scenes?|escenas?|modes?|modos?)(?!\p{L})/iu;

export function asksForAutomation(text: string): boolean {
    return BUILDS.test(text);
}

/** Loaded from the first step of such a turn, so nothing has to be searched for. */
export const AUTOMATION_TOOLS: readonly string[] = [
    "automations_list",
    "automations_get",
    "automations_node_types",
    "automations_create",
    "automations_update",
    "places_devices",
    "places_light_groups"
];

/** Not sent on such a turn: they act on the house at once. */
export const ACTING_TOOLS: ReadonlySet<string> = new Set([
    "places_device_control",
    "places_devices_switch",
    "places_light_group_control",
    "places_routine_run",
    "places_camera_privacy_set",
    "automations_run"
]);

/** Not sent on such a turn either: a search across every app answered a
 *  "cinema mode" request with mail and tasks about the kitchen, read into the
 *  conversation for nothing. The devices and automations tools above are
 *  what such a turn reads. */
export const SEARCH_TOOLS: ReadonlySet<string> = new Set(["polaris_search"]);
