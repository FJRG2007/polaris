/**
 * The outside services a person can link an account of, what linking one buys
 * them, and whether that account may also sign them in.
 *
 * Code, not data: each entry says how an account is authorized, what stops
 * working when it is unlinked, and what Polaris thinks of it as a way in. A
 * matching Integration row records the application the operator connected,
 * without which the provider cannot be offered at all.
 *
 * It lives in the domain layer rather than beside the screens because the auth
 * package names these providers too - a sign-in has to be recorded as the
 * service that proved it - and a provider added in two places is a provider that
 * will one day be half added.
 */

/**
 * The service that already runs an address, where the address itself says so.
 *
 * Somebody signing up as `someone@gmail.com` has a Google account by
 * definition, and linking it proves the address, gives them a way in that is not
 * a password, and makes them harder to impersonate. Suggesting that is worth
 * doing; requiring it is not, which is why this feeds a notification rather than
 * a gate.
 *
 * Consumer domains only. A company on Google Workspace signs in at its own
 * domain and there is no way to tell that from the name - only its MX records
 * say so, and looking those up for every account created would be guessing at a
 * person's employer from a lookup they never asked for.
 */
const MAILBOX_PROVIDERS: Readonly<Record<string, ConnectionProviderSlug>> = {
    "gmail.com": "google",
    "googlemail.com": "google",
    "outlook.com": "microsoft",
    "hotmail.com": "microsoft",
    "live.com": "microsoft",
    "msn.com": "microsoft"
};

/** Which service runs this address, or null when the domain does not say. */
export function providerForMailbox(email: string): ConnectionProviderSlug | null {
    const domain = email.trim().toLowerCase().split("@").at(-1) ?? "";
    return MAILBOX_PROVIDERS[domain] ?? null;
}

export type ConnectionProviderSlug =
    | "github"
    | "gitlab"
    | "gitea"
    | "bitbucket"
    | "google"
    | "microsoft"
    | "dropbox"
    | "steam"
    | "epic"
    | "minecraft"
    | "discord"
    | "spotify"
    | "lastfm"
    | "vercel"
    | "railway"
    | "aws"
    | "circleci"
    | "buildkite"
    | "groundbox";

/**
 * Which section of Connected accounts a service is listed under.
 *
 * "general" is the accounts a person has anyway - their mail, their games, their
 * files. "developer" is the ones somebody links to build and ship with, which
 * most people will never touch and which would otherwise sit between the ones
 * they came for.
 */
export type ConnectionCategory = "general" | "developer";

/** The sections, in the order the screen lists them, with their headings. */
export const CONNECTION_CATEGORIES: readonly { id: ConnectionCategory; label: string }[] = [
    { id: "general", label: "General" },
    { id: "developer", label: "Developers" }
];

/**
 * A list of providers split into the sections above, in section order and with
 * each provider keeping its place within its own. A section with nothing in it
 * is left out rather than drawn as a heading over nothing.
 */
export function connectionSections<T extends { category: ConnectionCategory }>(
    providers: readonly T[]
): { id: ConnectionCategory; label: string; providers: T[] }[] {
    return CONNECTION_CATEGORIES.map((section) => ({
        ...section,
        providers: providers.filter((provider) => provider.category === section.id)
    })).filter((section) => section.providers.length > 0);
}

/** No cap on how many accounts a person links, unless the operator sets one. */
export const UNLIMITED_ACCOUNTS = Number.MAX_SAFE_INTEGER;

export interface ConnectionProvider {
    slug: ConnectionProviderSlug;
    name: string;
    /** Which section of the screen it is listed under. */
    category: ConnectionCategory;
    /** One line on the card, in the second person: this is somebody's own account. */
    summary: string;
    /** What the link is used for, shown under the accounts. */
    description: string;
    /** Whether a personal access token may be pasted instead of authorizing. */
    acceptsToken: boolean;
    tokenLabel?: string;
    tokenHelp?: string;
    /** Where to get one, for the token form. */
    tokenUrl?: string;
    /**
     * For a service people run themselves: whether the token form asks where it
     * is. "optional" means the vendor's own when left empty.
     */
    instance?: "optional" | "required";
    /** Where a server of theirs hands out tokens, after its address. */
    instanceTokenPath?: string;
    /**
     * Whether somebody may type their name on this service instead of proving
     * it. Such a link is held as not verified: it says what its owner claims to
     * be called and nothing more, and a verified link replaces it.
     */
    acceptsTypedName?: boolean;
    /**
     * Whether a typed name is the only way this service is ever linked. Such a
     * name is not "not verified" - there is nothing to verify it against - so
     * the card says nothing about verification at all.
     */
    typedOnly?: boolean;
    /** How many accounts one person may link when the operator has set no limit. */
    defaultLimit: number;
    /** What the operator has to connect first, named so the empty state can say it. */
    requires: string;
    /**
     * Whether this service arrives allowed as a way in, on the platform and on
     * each newly linked account.
     *
     * True for the services Polaris trusts with a sign-in, so an operator who
     * connects the application does not then have to find two more switches
     * before anybody can use it. False for one whose own account is easier to
     * take over than a Polaris one: that arrives closed on both sides, with
     * signInWarning saying why, and only opens if somebody decides it should.
     */
    signInDefault: boolean;
    /**
     * Why this service is not recommended as a way in, or undefined when there
     * is nothing to warn about. Shown next to both switches, so the person
     * turning it on reads the reason first.
     */
    signInWarning?: string;
    /**
     * Whether this service's word is taken as proof that somebody reads mail at
     * the address it hands over, on a deployment that has not said otherwise.
     *
     * Undefined for a service that vouches for no address at all: there is
     * nothing to take anybody's word about, so no switch is offered for it.
     *
     * True only where the provider states in its own response that it confirmed
     * the address, and where losing that account is already as bad as losing a
     * Polaris one. False elsewhere - the address is still held for its owner,
     * because that is what stops a second account being created under it, but it
     * arrives unconfirmed and the owner proves it the ordinary way.
     */
    emailTrustDefault?: boolean;
}

export const CONNECTION_PROVIDERS: readonly ConnectionProvider[] = [
    {
        slug: "github",
        name: "GitHub",
        category: "developer",
        summary: "Deploy your repositories and let a runner pool serve them.",
        description:
            "Polaris lists the repositories your account reaches, builds the private ones, and can point a runner pool at them. Unlinking stops all three.",
        acceptsToken: true,
        tokenLabel: "Personal access token",
        tokenHelp:
            "A fine-grained token on the repositories you want to deploy, with Contents: Read and Deployments: Read and write, or a classic token with the 'repo' scope.",
        tokenUrl: "https://github.com/settings/tokens",
        defaultLimit: UNLIMITED_ACCOUNTS,
        requires: "a GitHub App",
        signInDefault: true,
        // GitHub only lets an address be published once it has been confirmed, so
        // the one it hands back is one GitHub itself proved.
        emailTrustDefault: true
    },
    {
        slug: "gitlab",
        name: "GitLab",
        category: "developer",
        summary: "Deploy your GitLab projects, and have merge requests reviewed by Polar.",
        description:
            "Polaris lists the projects your token reaches, builds the ones you deploy and follows their branches. On gitlab.com it can also review merge requests and post each review as you. Unlinking stops both.",
        acceptsToken: true,
        tokenLabel: "Personal access token",
        tokenHelp:
            "A personal access token. To deploy, 'read_api' and 'read_repository' are enough. Reviews need 'api' and the Maintainer role on the project.",
        tokenUrl: "https://gitlab.com/-/user_settings/personal_access_tokens",
        instance: "optional",
        instanceTokenPath: "/-/user_settings/personal_access_tokens",
        defaultLimit: 5,
        requires: "nothing",
        // A token for machines, not an account anybody signs in with here.
        signInDefault: false,
        signInWarning:
            "This is an access token rather than an account you sign in to, so it cannot prove who you are."
    },
    {
        slug: "gitea",
        name: "Gitea or Forgejo",
        category: "developer",
        summary: "Deploy the repositories on your own Gitea or Forgejo, or on Codeberg.",
        description:
            "Polaris lists the repositories your token reaches, builds the ones you deploy and follows their branches. Services already deployed keep running if you unlink it, but stop updating.",
        acceptsToken: true,
        tokenLabel: "Access token",
        tokenHelp: "An access token with read permission on user and repository.",
        instance: "required",
        instanceTokenPath: "/user/settings/applications",
        defaultLimit: 5,
        requires: "nothing",
        // A token for machines, not an account anybody signs in with here.
        signInDefault: false,
        signInWarning:
            "This is an access token rather than an account you sign in to, so it cannot prove who you are."
    },
    {
        slug: "bitbucket",
        name: "Bitbucket",
        category: "developer",
        summary: "Deploy the repositories in your Bitbucket workspaces.",
        description:
            "Polaris lists the repositories your token reaches, builds the ones you deploy and follows their branches. Services already deployed keep running if you unlink it, but stop updating.",
        acceptsToken: true,
        tokenLabel: "API token",
        tokenHelp:
            "An API token with scopes, for Bitbucket: read on user, workspace, repository and pull request.",
        tokenUrl: "https://id.atlassian.com/manage-profile/security/api-tokens",
        defaultLimit: 5,
        requires: "nothing",
        // A token for machines, not an account anybody signs in with here.
        signInDefault: false,
        signInWarning:
            "This is an access token rather than an account you sign in to, so it cannot prove who you are."
    },
    {
        slug: "vercel",
        name: "Vercel",
        category: "developer",
        summary: "Run some of your services on Vercel and keep watching them from here.",
        description:
            "Polaris lists the projects your token reaches, shows what each one has deployed and can redeploy it. Vercel still does the building and the serving; unlinking stops Polaris seeing any of it.",
        acceptsToken: true,
        tokenLabel: "Access token",
        tokenHelp:
            "An account token from Vercel's own settings. Give it access to the team the projects are under, or it will only see your personal ones.",
        tokenUrl: "https://vercel.com/account/tokens",
        defaultLimit: 2,
        requires: "nothing",
        // Never a way in. A deployment token is a credential for machines, and a
        // service that holds one has no business proving who anybody is.
        signInDefault: false,
        signInWarning:
            "This is a deployment token rather than an account you sign in to, so it cannot prove who you are."
    },
    {
        slug: "railway",
        name: "Railway",
        category: "developer",
        summary: "Run some of your services on Railway and keep watching them from here.",
        description:
            "Polaris lists the projects your token reaches, shows what each service has deployed and can redeploy it. Railway still does the building and the serving; unlinking stops Polaris seeing any of it.",
        acceptsToken: true,
        tokenLabel: "Account token",
        tokenHelp:
            "An account token from Railway's own settings, which reaches every workspace you are in. A project token reaches one project and cannot list the rest.",
        tokenUrl: "https://railway.com/account/tokens",
        defaultLimit: 2,
        requires: "nothing",
        signInDefault: false,
        signInWarning:
            "This is a deployment token rather than an account you sign in to, so it cannot prove who you are."
    },
    {
        slug: "circleci",
        name: "CircleCI",
        category: "developer",
        summary: "Let your Polaris runners borrow CircleCI's machines.",
        description:
            "Apps > Runners can boot a one-job runner on this account when your own machines are busy or off. CircleCI allows one free-plan account per person.",
        acceptsToken: true,
        tokenLabel: "Personal API token",
        tokenHelp:
            "A personal API token from CircleCI's user settings.",
        tokenUrl: "https://app.circleci.com/settings/user/tokens",
        defaultLimit: UNLIMITED_ACCOUNTS,
        requires: "nothing",
        signInDefault: false,
        signInWarning:
            "This is a CI token rather than an account you sign in to, so it cannot prove who you are."
    },
    {
        slug: "buildkite",
        name: "Buildkite",
        category: "developer",
        summary: "Let your Polaris runners borrow Buildkite's hosted agents.",
        description:
            "Apps > Runners can boot a one-job runner on a Buildkite hosted agent when your own machines are busy or off.",
        acceptsToken: true,
        tokenLabel: "API access token",
        tokenHelp:
            "A token with read_user, read_pipelines, write_pipelines, read_builds, write_builds, read_clusters, read_secrets and write_secrets.",
        tokenUrl: "https://buildkite.com/user/api-access-tokens",
        defaultLimit: UNLIMITED_ACCOUNTS,
        requires: "nothing",
        signInDefault: false,
        signInWarning:
            "This is a CI token rather than an account you sign in to, so it cannot prove who you are."
    },
    {
        slug: "groundbox",
        name: "Groundbox",
        category: "developer",
        summary: "Let your Polaris runners borrow Groundbox's machines.",
        description:
            "Apps > Runners can boot a one-job Linux, macOS or Windows runner on Groundbox when your own machines are busy or off.",
        acceptsToken: true,
        tokenLabel: "API key",
        tokenHelp: "A live key with ci:read, ci:write and account:read. The runners API needs a paid plan.",
        tokenUrl: "https://groundbox.dev/docs/keys",
        defaultLimit: UNLIMITED_ACCOUNTS,
        requires: "nothing",
        signInDefault: false,
        signInWarning:
            "This is a CI key rather than an account you sign in to, so it cannot prove who you are."
    },
    {
        slug: "aws",
        name: "AWS",
        category: "developer",
        summary: "Watch what you run on ECS or Amplify, and release it again from here.",
        description:
            "Polaris lists the ECS services and Amplify branches your key can see in one region, shows what each last released and can ask for another. AWS still does the building and the serving; unlinking stops Polaris seeing any of it. App Runner is not offered - AWS closed it to new customers in March 2026.",
        acceptsToken: true,
        tokenLabel: "Access key",
        tokenHelp:
            "An access key from IAM, its secret, and the region your services are in. A key is not regional and everything it reaches is, so the wrong region lists nothing and says nothing about why. Read-only is enough to watch; releasing again needs ecs:UpdateService or amplify:StartJob.",
        tokenUrl: "https://console.aws.amazon.com/iam/home#/security_credentials",
        defaultLimit: 2,
        requires: "nothing",
        // Never a way in, and more so than the others: this is a key that signs
        // requests to somebody's whole account, not a token scoped to deployments.
        signInDefault: false,
        signInWarning:
            "This is an access key for machines rather than an account you sign in to, so it cannot prove who you are."
    },
    {
        slug: "google",
        name: "Google",
        category: "general",
        summary: "Show your calendar next to your work, and keep backups in your Drive.",
        description:
            "Read-only access to your calendar, so the schedule views can put your meetings beside your tasks. Polaris never writes to it. Connecting Drive as a backup destination asks separately, and only for the folder it creates.",
        acceptsToken: false,
        defaultLimit: 1,
        requires: "a Google OAuth client",
        signInDefault: true,
        // Google states on the token itself whether it confirmed the address, and
        // nothing is held unless it says so.
        emailTrustDefault: true
    },
    {
        slug: "microsoft",
        name: "Microsoft",
        category: "general",
        summary: "Keep backups in your OneDrive.",
        description:
            "Access to the files Polaris creates in your OneDrive, so a backup can be copied somewhere that survives this machine. Unlinking stops the copies; the ones already there stay where they are.",
        acceptsToken: false,
        defaultLimit: 1,
        requires: "a Microsoft Entra application",
        // An account that unlocks a work mailbox and a company tenant is a larger
        // prize than a Polaris one, and it is linked here for file storage - not
        // as a way in. Somebody can still allow it, having read why.
        signInDefault: false,
        signInWarning:
            "This account often reaches a work mailbox and a company tenant. It is linked here to store files, and allowing it to sign in makes it a way into Polaris too.",
        // Graph returns the mailbox on the account without saying whether anybody
        // proved they read it, and on a tenant an administrator can set it to
        // anything. The address is held; confirming it stays the owner's to do.
        emailTrustDefault: false
    },
    {
        slug: "steam",
        name: "Steam",
        category: "general",
        summary: "Be let onto a game server without anybody asking for your Steam id.",
        description:
            "ARK closes its door by Steam id, not by name. Linking your account is what lets whoever runs a server add you by your Polaris name and have the right id arrive with it. Polaris reads nothing else from Steam and can do nothing with your account.",
        acceptsToken: false,
        defaultLimit: 1,
        // Reads as "connects Steam under Integrations" on the card that cannot
        // offer a link yet. Steam speaks OpenID rather than OAuth, so there is no
        // application to register - switching it on is the whole of it.
        requires: "Steam",
        // A gaming account, phished at scale and shared between friends far more
        // often than an email one. It is linked here to be recognized on a game
        // server, and that is all it should ever unlock.
        signInDefault: false,
        signInWarning:
            "Steam accounts are traded and phished more than most. This one is linked to be recognized on a game server; letting it sign in makes it a way into Polaris as well."
    },
    {
        slug: "epic",
        name: "Epic Games",
        category: "general",
        summary: "Be recognized on a game server you own the game on through Epic.",
        description:
            "Games bought on the Epic Store identify a player by an Epic account id rather than a Steam one. Linking yours is what lets whoever runs a server know which of those you are. Polaris reads your account id and display name and nothing else.",
        acceptsToken: false,
        defaultLimit: 1,
        requires: "an Epic product",
        // Another gaming account, and worth no more as a way into Polaris than
        // the Steam one beside it.
        signInDefault: false,
        signInWarning:
            "This account is linked to be recognized on a game server. Letting it sign in makes it a way into Polaris as well."
    },
    {
        slug: "minecraft",
        name: "Minecraft",
        category: "general",
        summary: "Be added to a Minecraft server by name, spelled the way Mojang spells it.",
        description:
            "A Minecraft server lets people in by username, and one wrong letter is a player who cannot join with nothing saying why. Linking your account hands over the name and the account id it belongs to, so whoever runs a server can add you by your Polaris name instead. Polaris reads your profile once and keeps nothing it could act with.",
        acceptsToken: false,
        // Most deployments have no Microsoft application approved for the
        // Minecraft API, and plenty of players have no account it could prove
        // anyway. A typed name is what lets them be added by their Polaris name
        // regardless - marked as unverified wherever it is shown.
        acceptsTypedName: true,
        defaultLimit: 1,
        requires: "a Microsoft application approved for the Minecraft API",
        // The account behind it is a Microsoft one, with everything that reaches -
        // and it is linked here to name a Minecraft profile.
        signInDefault: false,
        signInWarning:
            "The account behind a Minecraft profile is a Microsoft account, which often reaches an inbox as well. It is linked here to name a player on a server."
    },
    {
        slug: "discord",
        name: "Discord",
        category: "general",
        summary: "Be recognized by the servers and screens that know you by your Discord account.",
        description:
            "A FiveM server identifies a player by their Discord account and nothing else. Linking yours records that account id and the name you go by against your Polaris account, so it is held here in a form that cannot be mistyped rather than copied out of Discord and sent over chat. It also hands over your address and the list of servers you are in - their names, and nothing inside them. Polaris never posts as you and never reads your messages.",
        acceptsToken: false,
        defaultLimit: 1,
        requires: "a Discord application",
        // The account most likely to be shared with a friend, phished in a game
        // chat, or signed in on a machine at a LAN party - and the one whose
        // takeover people notice last. It is linked here to name a player, and
        // that is all it should unlock. An operator can still allow it, having
        // read why.
        signInDefault: false,
        signInWarning:
            "Discord accounts are phished and shared more than most, and a stolen one is often noticed late. This one is linked to be recognized on a game server; letting it sign in makes it a way into Polaris as well.",
        // Discord does state whether it confirmed the address, and an unconfirmed
        // one is dropped before it ever gets here. It still arrives held rather
        // than trusted: this is the account the warning above calls easy to take
        // over, and taking its word for who somebody is would be doing quietly
        // what that switch exists to make deliberate.
        emailTrustDefault: false
    },
    {
        slug: "spotify",
        name: "Spotify",
        category: "general",
        summary: "Show what you are listening to, and listen along with your friends.",
        description:
            "Polaris reads what your Spotify is playing, while you are here and have sharing switched on, and shows it beside your name to the people your privacy settings allow. It also lets you listen along with somebody else: your Spotify plays what theirs is playing, which Spotify only allows on a Premium account. Polaris reads nothing else - not your library, your playlists or your address.",
        acceptsToken: false,
        defaultLimit: 1,
        requires: "a Spotify app",
        // A music account proves nothing about who somebody is to anybody here,
        // and it is linked to show a song. Never a way in unless an operator
        // decides otherwise, having read why.
        signInDefault: false,
        signInWarning:
            "This account is linked to show what you are listening to. Letting it sign in makes it a way into Polaris as well."
    },
    {
        slug: "lastfm",
        name: "Last.fm",
        category: "general",
        summary: "Show what you are listening to, from any player that scrobbles to Last.fm.",
        description:
            "Type your Last.fm username and Polaris shows the song you are scrobbling beside your name, to the people your privacy settings allow - no Premium and no invitation needed. To scrobble from Spotify, open Last.fm -> Settings -> Applications and press Connect next to Spotify Scrobbling. Polaris only reads your public recent tracks.",
        acceptsToken: false,
        acceptsTypedName: true,
        typedOnly: true,
        defaultLimit: 1,
        requires: "a Last.fm API key",
        // A name somebody typed proves nothing, and a sign-in needs proof.
        signInDefault: false
    },
    {
        slug: "dropbox",
        name: "Dropbox",
        category: "general",
        summary: "Keep backups in your Dropbox.",
        description:
            "Access to the folder Polaris creates in your Dropbox, so a backup can be copied off this machine. Unlinking stops the copies; the ones already there stay where they are.",
        acceptsToken: false,
        defaultLimit: 1,
        requires: "a Dropbox app",
        signInDefault: false,
        signInWarning:
            "This account is linked here to store files. Allowing it to sign in makes whoever holds it able to reach Polaris as well.",
        // Dropbox does say it confirmed the address. It arrives off all the same:
        // this is a file store somebody linked to keep backups in, and it is not
        // what a deployment should be taking anybody's identity from by default.
        emailTrustDefault: false
    }
];

export function findConnectionProvider(slug: string): ConnectionProvider | undefined {
    return CONNECTION_PROVIDERS.find((entry) => entry.slug === slug);
}

/** The Setting key holding how many accounts of one provider a person may link. */
export function connectionLimitKey(slug: string): string {
    return `connections.${slug}.limit`;
}

/** The Setting key holding whether this service may sign anybody in here at all.
 *  Absent, the provider's own default applies. */
export function connectionSignInKey(slug: string): string {
    return `connections.${slug}.signin`;
}

/** The Setting key holding whether this service's word confirms the address it
 *  hands over. Absent, the provider's own default applies. */
export function connectionEmailTrustKey(slug: string): string {
    return `connections.${slug}.email-trust`;
}
