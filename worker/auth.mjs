// Signs in to ActivitySmith through the browser (OAuth with PKCE and a loopback callback), the same
// way `activitysmith auth login` does, and keeps the tokens in Orca's encrypted plugin secrets.

import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const ISSUER = "https://activitysmith.com";
// Tokens issued for this resource work only with the REST API.
const API_RESOURCE = "https://activitysmith.com/api";
export const API_BASE = "https://activitysmith.com/api";
// Client ID Metadata Document hosted on activitysmith.com. It registers the portless loopback
// callback http://127.0.0.1/callback, so any free port works per sign-in.
const CLIENT_ID = "https://activitysmith.com/.well-known/oauth-client/activitysmith-orca.json";
// Sending Push Notifications, Live Activities, badges, and widget values. Nothing else.
const SCOPE = "mcp:write";
const SESSION_KEY = "session";
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;
// Refresh a little early so a token does not expire mid-request.
const REFRESH_MARGIN_MS = 60 * 1000;

const base64Url = (buffer) => buffer.toString("base64url");

export class SignedOutError extends Error {}

/** @param {import('orca/worker').OrcaWorkerApi} orca */
export function createAuth(orca) {
  let pending = null;
  let refreshing = null;

  const readSession = async () => {
    const raw = await orca.secrets.get(SESSION_KEY);
    if (!raw) return null;
    try {
      const session = JSON.parse(raw);
      return typeof session?.refresh_token === "string" ? session : null;
    } catch {
      return null;
    }
  };

  const writeSession = (session) => orca.secrets.set(SESSION_KEY, JSON.stringify(session));

  const tokenFields = (token) => ({
    access_token: token.access_token,
    access_token_expires_at: Date.now() + Number(token.expires_in || 3600) * 1000,
    refresh_token: token.refresh_token,
  });

  // Returns a valid access token, refreshing it when it is about to expire. Refreshing rotates the
  // refresh token, so concurrent callers share one refresh.
  const accessToken = async () => {
    const session = await readSession();
    if (!session) throw new SignedOutError("Not signed in.");
    if (session.access_token_expires_at - REFRESH_MARGIN_MS > Date.now()) return session.access_token;
    refreshing ??= (async () => {
      try {
        const token = await requestToken(session.token_endpoint, {
          grant_type: "refresh_token",
          refresh_token: session.refresh_token,
          client_id: CLIENT_ID,
          resource: API_RESOURCE,
        });
        await writeSession({ ...session, ...tokenFields(token) });
        return token.access_token;
      } catch (error) {
        if (error.oauthError === "invalid_grant") {
          // Disconnected from the web app, or expired: the saved sign-in is useless now.
          await orca.secrets.delete(SESSION_KEY);
          orca.panels.post("auth.changed", {});
          throw new SignedOutError("Your ActivitySmith sign-in expired or was disconnected. Sign in again in the ActivitySmith panel.");
        }
        throw error;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  };

  const fetchAccount = async (token) => {
    const response = await fetch(`${API_BASE}/account`, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) return null;
    return response.json();
  };

  return {
    accessToken,

    async status() {
      const session = await readSession();
      return { signedIn: Boolean(session), email: session?.email ?? null, signingIn: Boolean(pending) };
    },

    // Starts listening for the browser's redirect and answers with the URL to open. The panel opens
    // it, since only a press in the panel may open the browser.
    async start() {
      pending?.cancel();
      const metadata = await discover();
      const verifier = base64Url(randomBytes(32));
      const challenge = base64Url(createHash("sha256").update(verifier).digest());
      const state = base64Url(randomBytes(16));
      const callback = await listenForCallback(state);
      const url = new URL(metadata.authorization_endpoint);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: CLIENT_ID,
        redirect_uri: callback.redirectUri,
        scope: SCOPE,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: API_RESOURCE,
      }).toString();

      let timer;
      const attempt = {
        cancel: () => {
          clearTimeout(timer);
          callback.close();
          callback.settle({ cancelled: true });
        },
      };
      pending = attempt;
      timer = setTimeout(attempt.cancel, SIGN_IN_TIMEOUT_MS);

      callback.result
        .then(async (outcome) => {
          if (outcome.cancelled) return;
          if (outcome.error) throw outcome.error;
          const token = await requestToken(metadata.token_endpoint, {
            grant_type: "authorization_code",
            code: outcome.code,
            client_id: CLIENT_ID,
            redirect_uri: callback.redirectUri,
            code_verifier: verifier,
            resource: API_RESOURCE,
          });
          const account = await fetchAccount(token.access_token).catch(() => null);
          const previous = await readSession();
          await writeSession({
            ...tokenFields(token),
            token_endpoint: metadata.token_endpoint,
            revocation_endpoint: metadata.revocation_endpoint ?? null,
            email: account?.email ?? null,
            signed_in_at: Date.now(),
          });
          // A second sign-in replaces the first, so connections do not pile up in the web app.
          if (previous && previous.refresh_token !== token.refresh_token) await revoke(previous);
          orca.log("ActivitySmith: signed in.");
        })
        .catch((error) => {
          orca.log(`ActivitySmith: sign-in failed: ${error instanceof Error ? error.message : String(error)}`);
          orca.panels.post("auth.failed", { message: error instanceof Error ? error.message : String(error) });
        })
        .finally(() => {
          clearTimeout(timer);
          callback.close();
          if (pending === attempt) pending = null;
          orca.panels.post("auth.changed", {});
        });

      return { url: url.toString() };
    },

    cancel() {
      pending?.cancel();
    },

    // Disconnects this sign-in from the account, then forgets it either way.
    async signOut() {
      pending?.cancel();
      const session = await readSession();
      await orca.secrets.delete(SESSION_KEY);
      if (session) await revoke(session);
      orca.panels.post("auth.changed", {});
    },
  };
}

async function discover() {
  const response = await fetch(`${ISSUER}/.well-known/oauth-authorization-server`);
  const metadata = await readJson(response, "OAuth discovery");
  if (typeof metadata?.authorization_endpoint !== "string" || typeof metadata?.token_endpoint !== "string") {
    throw new Error("OAuth discovery response is missing an endpoint.");
  }
  return metadata;
}

async function requestToken(tokenEndpoint, params) {
  const response = await fetch(tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const token = await readJson(response, "Token request");
  if (typeof token?.access_token !== "string" || typeof token?.refresh_token !== "string") {
    throw new Error("Token response did not include an access token and a refresh token.");
  }
  return token;
}

// RFC 7009. Best effort: if the server cannot be reached, the token expires on its own.
async function revoke(session) {
  if (!session.revocation_endpoint || !session.refresh_token) return;
  try {
    await fetch(session.revocation_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: session.refresh_token, token_type_hint: "refresh_token", client_id: CLIENT_ID }).toString(),
    });
  } catch {
    // Ignore.
  }
}

async function readJson(response, label) {
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // Fall through with the raw text.
  }
  if (!response.ok) {
    const error = new Error(`${label} failed (${response.status}): ${body?.error_description || body?.error || text || response.statusText}`);
    error.oauthError = body?.error;
    throw error;
  }
  return body;
}

function parseCallback(url, expectedState) {
  const params = url.searchParams;
  if (params.get("state") !== expectedState) return { error: new Error("The sign-in response did not match this sign-in. Try again.") };
  const oauthError = params.get("error");
  if (oauthError) {
    return { error: new Error(oauthError === "access_denied" ? "Sign-in was cancelled in the browser." : `Sign-in failed: ${params.get("error_description") || oauthError}`) };
  }
  const code = params.get("code");
  return code ? { code } : { error: new Error("The sign-in response did not include an authorization code.") };
}

const page = (title, message) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#000;color:#fff;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{max-width:28rem;padding:1.5rem;text-align:center}p{color:#a1a1aa}</style>
</head><body><main><h1>${title}</h1><p>${message}</p></main></body></html>`;

async function listenForCallback(state) {
  let settle;
  const result = new Promise((resolve) => {
    settle = resolve;
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
      return;
    }
    const outcome = parseCallback(url, state);
    const [title, message] = outcome.error
      ? ["Sign-in failed", `${outcome.error.message} You can close this tab.`]
      : ["You're signed in", "ActivitySmith is connected to Orca. You can close this tab."];
    res.writeHead(outcome.error ? 400 : 200, { "Content-Type": "text/html; charset=utf-8" }).end(page(title, message));
    settle(outcome);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    redirectUri: `http://127.0.0.1:${server.address().port}/callback`,
    result,
    settle,
    close: () => server.close(),
  };
}
