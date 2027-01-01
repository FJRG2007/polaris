/**
 * POST /api/vscode/authorize/claim - where an editor's sign-in request stands,
 * and its key once approved. The CLI's own claim: the row says which kind of
 * key it becomes, so one collector serves every kind, throttle included.
 */

export { POST } from "@/app/api/cli/authorize/claim/route";
