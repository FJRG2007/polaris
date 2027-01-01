/**
 * The app this run acts as. Every deployment registers a GitHub App of its own
 * under a name of its own, so the login is asked of GitHub (`learnAppIdentity`)
 * and never assumed.
 */
interface AppIdentity {
  /** As GitHub writes it, `name[bot]`. */
  login: string;
  id: number;
}

let app: AppIdentity | null = null;

const plain = (login: string) => login.toLowerCase().replace("[bot]", "");

/**
 * true when a GitHub login belongs to the Polaris app: the one this run acts
 * as, or one called plainly "polaris".
 */
export function isPolaris(actor: string | null | undefined): boolean {
  if (!actor) return false;
  const login = plain(actor);
  return login === "polaris" || (app !== null && login === plain(app.login));
}

/** Who the run's commits are by, for a checkout with no identity of its own.
 *  No id while the app is unknown: an id names an account, whoever's it is. */
export function botIdentity(): { name: string; email: string } {
  const name = app?.login ?? "polaris[bot]";
  const address = app ? `${app.id}+${name}` : name;
  return { name, email: `${address}@users.noreply.github.com` };
}

/**
 * Ask GitHub which app the token is, before anything compares a login with
 * ours. A person's token names a person and is left out: their comments are
 * theirs. Best effort: unknown only means the plain name is all that matches.
 */
export async function learnAppIdentity(octokit: {
  graphql: (query: string) => Promise<unknown>;
}): Promise<void> {
  app = null;
  try {
    const { viewer } = (await octokit.graphql("query { viewer { login databaseId } }")) as {
      viewer?: { login?: unknown; databaseId?: unknown };
    };
    if (typeof viewer?.login !== "string" || typeof viewer.databaseId !== "number") return;
    // The shape of an app's login, and nothing git or a prompt could misread.
    if (!/^[a-z0-9-]+\[bot\]$/i.test(viewer.login)) return;
    app = { login: viewer.login, id: viewer.databaseId };
  } catch {
    // Unknown, as said above.
  }
}
