// Run with `orca plugin test .`
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from "orca/testing";
import * as worker from "./main.mjs";

const T0 = 1_800_000_000_000;
const PANE = "chat-1:pane";
const realFetch = globalThis.fetch;
let requests = [];
let mounted = null;

beforeEach(() => {
  requests = [];
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ method: init.method, path: new URL(url).pathname, body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ devices_notified: 1 }), { status: 200 });
  };
});

afterEach(async () => {
  await mounted?.deactivate();
  mounted = null;
  globalThis.fetch = realFetch;
});

const listed = (fields) => ({ terminalId: null, title: null, agent: "claude", state: "working", stateStartedAt: T0, sessionId: null, task: null, ...fields });
const status = (state, receivedAt, fields) => ({ workspaceId: null, paneKey: PANE, state, receivedAt, ...fields });

async function start(list) {
  const session = {
    access_token: "test",
    refresh_token: "test",
    access_token_expires_at: Date.now() + 3_600_000,
    token_endpoint: "https://example.test/token",
  };
  mounted = await mountWorker(worker, {
    host: mockHost({
      settings: { liveActivity: true },
      secrets: { session: JSON.stringify(session) },
      results: { "agents.list": () => ({ agents: list() }), "statusBar.update": { ok: true } },
    }),
  });
  return mounted;
}

async function until(find) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const found = find();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return assert.fail(`Not seen. Requests: ${JSON.stringify(requests)}`);
}

const firstUpdate = () => until(() => requests.find((request) => request.method === "PUT"));
const alerts = () => requests.filter((request) => request.method === "POST").map((request) => request.body);

test("names a new chat that has no terminal or session id yet", async () => {
  const app = await start(() => [listed(), listed({ agent: "codex", stateStartedAt: T0 - 60_000 })]);
  await app.emit("agent.status.changed", status("working", T0));
  assert.equal((await firstUpdate()).body.content_state.subtitle, "Claude is working");
});

test("names an agent that Orca lists a moment after its first status", async () => {
  let calls = 0;
  const app = await start(() => (++calls === 1 ? [] : [listed()]));
  await app.emit("agent.status.changed", status("working", T0));
  assert.equal((await firstUpdate()).body.content_state.subtitle, "Claude is working");
});

test("prefers the session id over the start time", async () => {
  const app = await start(() => [listed({ agent: "codex" }), listed({ sessionId: "s1", stateStartedAt: T0 - 90_000 })]);
  await app.emit("agent.status.changed", status("working", T0, { sessionId: "s1" }));
  assert.equal((await firstUpdate()).body.content_state.subtitle, "Claude is working");
});

test("does not guess between two different agents that started together", async () => {
  const app = await start(() => [listed(), listed({ agent: "codex" })]);
  await app.emit("agent.status.changed", status("working", T0));
  assert.equal((await firstUpdate()).body.content_state.subtitle, "Your agent is working");
});

test("counts a run as finished when its first lookup is slow", async () => {
  let calls = 0;
  const app = await start(() => (++calls === 1 ? [] : [listed(), listed({ state: "done", stateStartedAt: T0 + 20_000 })]));
  const working = app.emit("agent.status.changed", status("working", T0));
  const done = app.emit("agent.status.changed", status("done", T0 + 20_000));
  await Promise.all([working, done]);
  await firstUpdate();
  await app.deactivate();
  mounted = null;
  const ended = requests.findLast((request) => request.method === "DELETE");
  assert.deepEqual(ended.body.content_state.metrics.map((metric) => metric.value), [0, 0, 1]);
});

test("sends the agent's name and its Orca task when a run finishes", async () => {
  let state = { state: "working", stateStartedAt: T0 };
  const app = await start(() => [listed({ ...state, task: { title: "Migrate billing tables" } })]);
  await app.emit("agent.status.changed", status("working", T0));
  state = { state: "done", stateStartedAt: T0 + 20_000 };
  await app.emit("agent.status.changed", status("done", T0 + 20_000));
  assert.deepEqual(alerts(), [{ title: "Claude finished", message: "Migrate billing tables · Took 20s" }]);
});

test("keeps the name when a later lookup finds nothing", async () => {
  let agents = [listed()];
  const app = await start(() => agents);
  await app.emit("agent.status.changed", status("working", T0));
  agents = [];
  await app.emit("agent.status.changed", status("waiting", T0 + 5000));
  assert.deepEqual(alerts(), [{ title: "Claude is waiting for you", message: "Open Orca to answer." }]);
});
