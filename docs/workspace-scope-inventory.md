# Workspace scope inventory

Which apps keep records that a person or a team owns, and whether those records
follow the workspace that is open (the personal shelf or an organization). The
pattern every row is held against is the one Deploy and Tasks use:

1. a nullable `orgId` column with an index - null is the personal shelf, so rows
   made before the column existed stay where their owner left them;
2. creating a record stamps the shelf that is open;
3. lists and pickers filter by the open shelf;
4. an organization's role grants access, checked live, so a removed member loses
   it on the next request.

Status: `done` follows all four, `fixed` was brought in line on
`fix/workspace-scope-every-app`, `open` still lacks scope.

## Priority apps

| App             | Records                                                                                            | orgId     | Stamps on create | Lists by shelf | Org roles grant                                       | Status                                                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------- | --------- | ---------------- | -------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drive           | `StorageConnection` (sources)                                                                      | yes       | yes              | yes            | yes                                                   | done                                                                                                                                                     |
| Drive           | `DriveItemMeta`, `DriveAcl`, `Share`                                                               | no        | -                | -              | -                                                     | open: per-file metadata hangs off a source, which is scoped; per-item org ownership is a separate design                                                 |
| Notes           | `NoteSpace`                                                                                        | yes       | yes              | yes            | yes                                                   | done                                                                                                                                                     |
| Office          | `OfficeDocument`                                                                                   | yes       | yes              | yes            | yes                                                   | done                                                                                                                                                     |
| Mail            | `MailAccount`, `MailServer`                                                                        | yes       | yes              | yes            | yes                                                   | done                                                                                                                                                     |
| Places          | `Place`                                                                                            | yes (new) | yes              | yes            | yes (`places.manage`)                                 | fixed                                                                                                                                                    |
| Game servers    | `InstalledApp` (game catalog ids)                                                                  | yes (new) | yes              | yes            | yes                                                   | fixed                                                                                                                                                    |
| Hospitality     | `HospitalityVenue`                                                                                 | yes (new) | yes              | yes            | yes (`hospitality.manage`)                            | fixed: venues from before stay on every shelf until a manager assigns one under "Belongs to" in the venue's settings; a linked device stays on its venue |
| Vault           | `VaultCipher`, `VaultCollection`, `VaultOrgUser`                                                   | yes       | yes              | yes            | yes                                                   | done                                                                                                                                                     |
| Agents          | `AgentSession`, `AgentSessionSchedule`, `AgentEnvironment`                                         | yes (new) | yes              | yes            | yes                                                   | fixed                                                                                                                                                    |
| Agents / Polar  | `PolarProject`, `PolarAgent`, `PolarSkill`, `AgentRepo`                                            | no        | -                | -              | -                                                     | open                                                                                                                                                     |
| Analytics       | `AnalyticsSite` (scoped by application), `AnalyticsAlert`, `AnalyticsReport`, `AnalyticsShareLink` | no        | -                | -              | -                                                     | per site by design: a site follows its application's project, which is scoped; alerts and reports are per person                                         |
| CRM             | `Crm*`                                                                                             | yes       | yes              | yes            | yes                                                   | done                                                                                                                                                     |
| Remote desktops | `RemoteComputer`                                                                                   | yes       | yes              | yes            | yes (`remote-desktops.view` / `.connect` / `.manage`) | done                                                                                                                                                     |

## Already scoped elsewhere

`Automation*`, `ChatSpace`/`ChatChannel`, `CloudAccount`, `DeployImport`,
`LauncherSnippet`, `OwnerDomain`, `PortShare`, `Project`, `Quicklink`,
`RegistryCredential`, `RemoteNetworkPath`, `SsoProvider`, `TaskSpace`,
`TelemetryProject`, `VariableGroup`.

## Still without scope

`StatusPage`, `Alarm`, `Calendar`/`BookingPage`, `Snippet`, `Contact`, `Host`,
`DeployTarget`, `BackupPlan`.
