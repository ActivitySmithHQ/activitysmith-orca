// Sends a Push Notification through ActivitySmith when an agent in Orca needs you or finishes, keeps
// an optional Live Activity of your agents, shows them in the status bar, and answers the
// ActivitySmith panel: sign in, sign out, a test Push Notification.

import { createAgentsLiveActivity } from "./agentsLiveActivity.mjs";
import { API_BASE, SignedOutError, createAuth } from "./auth.mjs";

// Short runs finish while you are still watching; only longer ones are worth a notification.
const MIN_WORK_MS = 15_000;
const NEEDS_YOU = new Set(["waiting", "blocked"]);
const RECENT_KEY = "recentAlerts";
const RECENT_LIMIT = 8;
// A new agent can report its first status before Orca lists it, so the lookup tries again.
const LOOKUP_RETRY_MS = [250, 750];
// How far apart the event's time and the listed start time of the same status may be.
const SAME_STATUS_MS = 1000;

let liveActivity = null;

/** @param {import('orca/worker').OrcaWorkerApi} orca */
export default async function activate(orca) {
  const auth = createAuth(orca);
  liveActivity = createAgentsLiveActivity(orca, auth);
  // paneKey -> { state, workingSince }
  const panes = new Map();
  // paneKey -> the agent's name, for when a later lookup finds nothing.
  const names = new Map();
  // paneKey -> the last lookup, so a slow one never lets a newer status overtake it.
  const lookups = new Map();

  const updateStatusBar = async () => {
    let working = 0;
    let waiting = 0;
    for (const pane of panes.values()) {
      if (pane.state === "working") working += 1;
      else if (NEEDS_YOU.has(pane.state)) waiting += 1;
    }
    const { signedIn } = await auth.status();
    const parts = [working && `${working} working`, waiting && `${waiting} need${waiting === 1 ? "s" : ""} you`].filter(Boolean);
    await orca.host
      .call("statusBar.update", {
        id: "agents",
        text: signedIn ? (parts.length ? parts.join(" · ") : "ActivitySmith") : "ActivitySmith: sign in",
        tone: !signedIn || waiting ? "warning" : "neutral",
        tooltip: signedIn
          ? "ActivitySmith sends a Push Notification when an agent finishes or waits for you."
          : "Sign in from the ActivitySmith panel to get Push Notifications.",
      })
      .catch(() => undefined);
  };

  const sendAndRemember = async (notification) => {
    const result = await send(auth, notification);
    const recent = (await orca.storage.get(RECENT_KEY).catch(() => null)) ?? [];
    const list = Array.isArray(recent) ? recent : [];
    await orca.storage
      .set(RECENT_KEY, [{ title: notification.title, message: notification.message, at: Date.now() }, ...list].slice(0, RECENT_LIMIT))
      .catch(() => undefined);
    return result;
  };

  orca.panels.handle("auth.status", () => auth.status());
  orca.panels.handle("auth.start", () => auth.start());
  orca.panels.handle("auth.cancel", () => {
    auth.cancel();
    return null;
  });
  orca.panels.handle("auth.signOut", async () => {
    await liveActivity.stop();
    await auth.signOut();
    return null;
  });
  orca.panels.handle("test.send", async () => {
    const result = await sendAndRemember({
      title: "ActivitySmith is connected",
      message: "You'll get a Push Notification when an Orca agent finishes or waits for you.",
    });
    return { devices: result?.devices_notified ?? null };
  });

  orca.settings.onDidChange(({ key }) => {
    if (key === "liveActivity") void liveActivity.onSettingChanged();
  });
  orca.panels.handle("statusBar.refresh", async () => {
    await updateStatusBar();
    return null;
  });

  const identify = async (event) => {
    const found = await agentInfo(orca, event);
    if (found) names.set(event.paneKey, found.name);
    const name = names.get(event.paneKey) ?? "Your agent";
    const task = cleanTitle(event.title) || cleanTitle(found?.title);
    void liveActivity.onAgent(event, { name, task }).catch((error) => orca.log(`ActivitySmith: ${String(error)}`));
    return { name, task };
  };

  orca.events.on("agent.status.changed", async (event) => {
    const previous = panes.get(event.paneKey);
    const workingSince =
      event.state === "working" ? (previous?.state === "working" ? previous.workingSince : event.receivedAt) : previous?.workingSince;
    panes.set(event.paneKey, { state: event.state, workingSince });

    // Only a change of state is news; Orca repeats the current state now and then.
    if (previous?.state === event.state) return;

    void updateStatusBar();
    const lookup = (lookups.get(event.paneKey) ?? Promise.resolve()).then(() => identify(event));
    lookups.set(event.paneKey, lookup);
    const { name, task } = await lookup;
    if (lookups.get(event.paneKey) === lookup) lookups.delete(event.paneKey);

    const notification = await describe(orca, event, workingSince, name, task);
    if (!notification) return;

    try {
      await sendAndRemember(notification);
    } catch (error) {
      orca.log(
        error instanceof SignedOutError
          ? "ActivitySmith: sign in from the ActivitySmith panel to get Push Notifications."
          : `ActivitySmith: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  });

  await updateStatusBar();
  void liveActivity.cleanUp();
}

// Ends the agents Live Activity when Orca quits or the plugin is turned off, so it never shows a
// stale state.
export async function deactivate() {
  await liveActivity?.stop();
}

async function describe(orca, event, workingSince, agent, task) {
  const notifyWhenDone = await setting(orca, "notifyWhenDone", true);
  const notifyWhenWaiting = await setting(orca, "notifyWhenWaiting", true);
  const workspace = await workspaceName(orca, event);

  if (NEEDS_YOU.has(event.state)) {
    if (!notifyWhenWaiting) return null;
    return { title: `${agent} is waiting for you`, message: join([task, workspace && `In ${workspace}`]) || "Open Orca to answer." };
  }

  if (event.state === "done") {
    if (!notifyWhenDone) return null;
    if (!workingSince || event.receivedAt - workingSince < MIN_WORK_MS) return null;
    const outcome = event.mainAgent?.outcome;
    if (outcome === "cancellation" || outcome === "interruption" || outcome === "superseded") return null;
    const failed = outcome === "failure";
    const took = formatDuration(event.receivedAt - workingSince);
    return {
      title: failed ? `${agent} failed` : `${agent} finished`,
      message: join([task, workspace && `In ${workspace}`, `Took ${took}`]),
    };
  }

  return null;
}

async function send(auth, notification) {
  const token = await auth.accessToken();
  const response = await fetch(`${API_BASE}/push-notification`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      // Names Orca as the sender, so the notification shows Orca's icon.
      "X-ActivitySmith-Agent": "orca",
    },
    body: JSON.stringify({ title: notification.title, message: notification.message }),
  });
  const body = await response.text().catch(() => "");
  if (!response.ok) {
    let detail = body.slice(0, 200);
    try {
      detail = JSON.parse(body)?.error?.message ?? JSON.parse(body)?.message ?? detail;
    } catch {
      // Keep the raw text.
    }
    throw new Error(`Push Notification failed (${response.status}): ${detail}`);
  }
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

async function setting(orca, key, fallback) {
  try {
    const value = await orca.settings.get(key);
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

const AGENT_NAMES = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
  opencode: "OpenCode",
  copilot: "Copilot",
  cursor: "Cursor",
  amp: "Amp",
  grok: "Grok",
  droid: "Droid",
  pi: "Pi",
};

// The agent's name and task title, from Orca's list of agents in that workspace, or null.
async function agentInfo(orca, event) {
  for (const delay of [0, ...LOOKUP_RETRY_MS]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      const { agents } = await orca.host.call("agents.list", event.workspaceListId ? { workspaceId: event.workspaceListId } : {});
      const match = findAgent(agents, event);
      if (match?.agent) {
        const kind = match.agent;
        return { name: AGENT_NAMES[kind] ?? kind[0].toUpperCase() + kind.slice(1), title: match.title ?? match.task?.title ?? null };
      }
    } catch {
      // Try again, then go without a name.
    }
  }
  return null;
}

// A new chat has no terminal and no session id yet, so it is found by its status and when that
// status started. Two different agents that fit equally well are not guessed between.
function findAgent(agents, event) {
  const known =
    agents.find((agent) => event.sessionId && agent.sessionId === event.sessionId) ??
    agents.find((agent) => event.terminalId && agent.terminalId === event.terminalId);
  if (known) return known;
  const distance = (agent) => Math.abs(agent.stateStartedAt - event.receivedAt);
  const [first, second] = agents
    .filter((agent) => agent.state === event.state && distance(agent) <= SAME_STATUS_MS)
    .sort((a, b) => distance(a) - distance(b));
  if (second && distance(second) === distance(first) && second.agent !== first.agent) return undefined;
  return first;
}

async function workspaceName(orca, event) {
  const ids = [event.workspaceId, event.workspaceListId].filter(Boolean);
  if (ids.length === 0) return null;
  try {
    const { workspaces } = await orca.host.call("workspace.list", {});
    const match = workspaces.find((workspace) => ids.includes(workspace.id));
    // A folder workspace at the home folder is named "~", which says nothing.
    const name = match?.name;
    return name && name !== "~" ? name : null;
  } catch {
    return null;
  }
}

function join(parts) {
  return parts.filter(Boolean).join(" · ");
}

// Agents put a spinner or status glyph in front of their terminal title.
function cleanTitle(title) {
  if (typeof title !== "string") return "";
  return title.replace(/^[^\p{L}\p{N}]+/u, "").trim().slice(0, 80);
}

function formatDuration(ms) {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min`;
}
