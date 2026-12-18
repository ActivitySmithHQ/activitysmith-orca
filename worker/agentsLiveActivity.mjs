// Keeps one Live Activity on the Lock Screen with what your Orca agents are doing: how many are
// working, how many wait for you, and how many runs finished. It starts when an agent starts work
// and ends a few minutes after the last one goes quiet.

import { API_BASE } from "./auth.mjs";

const STREAM_KEY = "orca-agents";
// Live Activity updates go through Apple's push budget, so changes are batched.
const MIN_UPDATE_INTERVAL_MS = 10_000;
const END_AFTER_IDLE_MS = 5 * 60 * 1000;
const NEEDS_YOU = new Set(["waiting", "blocked"]);

/**
 * @param {import('orca/worker').OrcaWorkerApi} orca
 * @param {{ accessToken(): Promise<string> }} auth
 */
export function createAgentsLiveActivity(orca, auth) {
  // paneKey -> { state, name, task }
  const panes = new Map();
  let finished = 0;
  let live = false;
  let lastSentAt = 0;
  let lastSent = "";
  let updateTimer = null;
  let endTimer = null;

  const enabled = async () => {
    try {
      return (await orca.settings.get("liveActivity")) === true;
    } catch {
      return false;
    }
  };

  const counts = () => {
    let working = 0;
    let waiting = 0;
    for (const pane of panes.values()) {
      if (pane.state === "working") working += 1;
      else if (NEEDS_YOU.has(pane.state)) waiting += 1;
    }
    return { working, waiting };
  };

  const subtitle = () => {
    const list = [...panes.values()];
    const pick = list.find((pane) => NEEDS_YOU.has(pane.state)) ?? list.find((pane) => pane.state === "working");
    if (!pick) return "All agents are idle";
    const verb = NEEDS_YOU.has(pick.state) ? "is waiting for you" : "is working";
    // The task would not fit next to the status on the Lock Screen.
    return `${pick.name} ${verb}`;
  };

  const contentState = () => {
    const { working, waiting } = counts();
    return {
      type: "stats",
      title: "Orca agents",
      subtitle: subtitle(),
      icon: { symbol: "sparkles", color: waiting > 0 ? "orange" : "purple" },
      metrics: [
        { label: "Working", value: working, color: "purple" },
        { label: "Need you", value: waiting, color: "orange" },
        { label: "Finished", value: finished, color: "green" },
      ],
    };
  };

  const request = async (method, body) => {
    const token = await auth.accessToken();
    const response = await fetch(`${API_BASE}/live-activity/stream/${STREAM_KEY}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-ActivitySmith-Agent": "orca" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`Live Activity ${method === "DELETE" ? "end" : "update"} failed (${response.status}): ${text.slice(0, 200)}`);
    }
  };

  const flush = async () => {
    updateTimer = null;
    if (!(await enabled())) return;
    const state = contentState();
    const serialized = JSON.stringify(state);
    if (serialized === lastSent) return;
    lastSent = serialized;
    lastSentAt = Date.now();
    live = true;
    try {
      await request("PUT", { content_state: state });
    } catch (error) {
      orca.log(`ActivitySmith: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const schedule = () => {
    if (updateTimer) return;
    const wait = Math.max(0, lastSentAt + MIN_UPDATE_INTERVAL_MS - Date.now());
    updateTimer = setTimeout(() => void flush(), wait);
  };

  const end = async () => {
    if (endTimer) clearTimeout(endTimer);
    endTimer = null;
    if (updateTimer) {
      clearTimeout(updateTimer);
      updateTimer = null;
    }
    if (!live) return;
    live = false;
    lastSent = "";
    const state = contentState();
    finished = 0;
    try {
      await request("DELETE", { content_state: { ...state, auto_dismiss_minutes: 5 } });
    } catch (error) {
      orca.log(`ActivitySmith: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return {
    /** Called for every agent status change, with the agent's display name and task. */
    async onAgent(event, { name, task }) {
      const previous = panes.get(event.paneKey);
      panes.set(event.paneKey, { state: event.state, name, task: task || previous?.task || "" });
      if (previous?.state === "working" && event.state === "done") finished += 1;
      if (!(await enabled())) return;

      const { working, waiting } = counts();
      if (working + waiting > 0) {
        if (endTimer) {
          clearTimeout(endTimer);
          endTimer = null;
        }
        schedule();
      } else if (live) {
        schedule();
        endTimer ??= setTimeout(() => void end(), END_AFTER_IDLE_MS);
      }
    },

    /** Turning the switch off ends the Live Activity right away. */
    async onSettingChanged() {
      if (!(await enabled())) {
        if (endTimer) clearTimeout(endTimer);
        await end();
      } else if (counts().working + counts().waiting > 0) {
        schedule();
      }
    },

    // Ends the Live Activity when the worker stops, so it never shows a stale state.
    stop: () => end(),

    // A worker that starts again knows no agents yet, so it ends any Live Activity a previous run
    // left behind instead of showing old counts. A missing stream is fine.
    async cleanUp() {
      if (!(await enabled())) return;
      try {
        await request("DELETE", {});
      } catch {
        // Nothing to end, or signed out.
      }
    },
  };
}
