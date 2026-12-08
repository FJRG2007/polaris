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

| App | Records | orgId | Stamps on create | Lists by shelf | Org roles grant | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Drive | `StorageConnection` (sources) | yes | yes | yes | yes | done |
| Drive | `DriveItemMeta`, `DriveAcl`, `Share` | no | - | - | - | open: per-file metadata hangs off a source, which is scoped; per-item org ownership is a separate design |
| Notes | `NoteSpace` | yes | yes | yes | yes | done |
| Office | `OfficeDocument` | yes | yes | yes | yes | done |
| Mail | `MailAccount`, `MailServer` | yes | yes | yes | yes | done |
| Places | `Place` (via `installedAppId`) | through `InstalledApp` | no | no | no | open: places belong to one app-wide install, not to a person's install; needs its own column |
| Game servers | `InstalledApp` (game catalog ids) | yes (new) | yes | yes | yes | fixed |
| Hospitality | `HospitalityVenue` | no | - | - | - | open: venues are instance-wide by design (one restaurant per instance) |
| Vault | `VaultCipher`, `VaultCollection`, `VaultOrgUser` | yes | yes | yes | yes | done |
| Agents / Polar | `PolarProject`, `PolarAgent`, `PolarSkill`, `AgentRepo`, `AgentEnvironment` | no | - | - | - | open |
| Analytics | `AnalyticsSite` (scoped by application), `AnalyticsAlert`, `AnalyticsReport`, `AnalyticsShareLink` | no | - | - | - | open: sites follow the application's project, which is scoped; alerts and reports are per person |
| CRM | `Crm*` | yes | yes | yes | yes | done |

## Already scoped elsewhere

`Automation*`, `ChatSpace`/`ChatChannel`, `CloudAccount`, `DeployImport`,
`LauncherSnippet`, `OwnerDomain`, `PortShare`, `Project`, `Quicklink`,
`RegistryCredential`, `RemoteNetworkPath`, `SsoProvider`, `TaskSpace`,
`TelemetryProject`, `VariableGroup`.

## Still without scope

`StatusPage`, `Alarm`, `Calendar`/`BookingPage`, `Snippet`, `Contact`, `Host`,
`DeployTarget`, `BackupPlan`.

Remote desktops are left out of this pass: that app is being reworked on another
branch.
