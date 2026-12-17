// Sends a Push Notification through ActivitySmith when an agent in Orca needs you or finishes.

const API_URL = "https://activitysmith.com/api/push-notification";
// Short runs finish while you are still watching; only longer ones are worth a notification.
const MIN_WORK_MS = 15_000;
const NEEDS_YOU = new Set(["waiting", "blocked"]);

/** @param {import('orca/worker').OrcaWorkerApi} orca */
export default function activate(orca) {
  // paneKey -> { state, workingSince }
  const panes = new Map();

  orca.events.on("agent.status.changed", async (event) => {
    const previous = panes.get(event.paneKey);
    const workingSince =
      event.state === "working" ? (previous?.state === "working" ? previous.workingSince : event.receivedAt) : previous?.workingSince;
    panes.set(event.paneKey, { state: event.state, workingSince });

    // Only a change of state is news; Orca repeats the current state now and then.
    if (previous?.state === event.state) return;

    const notification = await describe(orca, event, workingSince);
    if (!notification) return;

    try {
      await send(orca, notification);
    } catch (error) {
      orca.log(`ActivitySmith: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

async function describe(orca, event, workingSince) {
  const notifyWhenDone = await setting(orca, "notifyWhenDone", true);
  const notifyWhenWaiting = await setting(orca, "notifyWhenWaiting", true);
  const info = await agentInfo(orca, event);
  const agent = info.name;
  const workspace = await workspaceName(orca, event);
  const task = cleanTitle(event.title) || cleanTitle(info.title);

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

async function send(orca, notification) {
  const apiKey = String((await setting(orca, "apiKey", "")) ?? "").trim();
  if (!apiKey) {
    orca.log("ActivitySmith: add your API key in Settings → Plugins → ActivitySmith to get Push Notifications.");
    return;
  }
  const response = await fetch(API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      // Names Orca as the sender, so the notification shows Orca's icon.
      "X-ActivitySmith-Agent": "orca",
    },
    body: JSON.stringify({ title: notification.title, message: notification.message }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Push Notification failed with HTTP ${response.status} ${body.slice(0, 200)}`);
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

// The agent's kind and task title, from Orca's list of agents in that workspace.
async function agentInfo(orca, event) {
  try {
    const { agents } = await orca.host.call("agents.list", event.workspaceListId ? { workspaceId: event.workspaceListId } : {});
    const match =
      agents.find((agent) => event.sessionId && agent.sessionId === event.sessionId) ??
      agents.find((agent) => event.terminalId && agent.terminalId === event.terminalId);
    const kind = match?.agent ?? "";
    return { name: AGENT_NAMES[kind] ?? (kind ? kind[0].toUpperCase() + kind.slice(1) : "Your agent"), title: match?.title ?? match?.task ?? null };
  } catch {
    return { name: "Your agent", title: null };
  }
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
