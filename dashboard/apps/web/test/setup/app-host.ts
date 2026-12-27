// The dashboard's services for installable apps, as the running dashboard provides them.
import { serverHost } from "@/lib/app-host/server";

// Nobody in a test is under an access limit unless the test puts them there:
// asking for one reads tables a test about something else does not mock.
serverHost.resourceScopes.scopeFor = async () => null;
