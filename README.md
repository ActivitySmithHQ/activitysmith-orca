# ActivitySmith for Orca

Your [Orca](https://orca.dev) agents reporting back to your iPhone with Push Notifications and Live Activities.

![iPhone Lock Screen with Live Activities for Orca agents and a billing migration, and a Push Notification: Claude is waiting for you.](assets/screenshot-lock-screen.png)

## What you get

- **Push Notifications.** Get one when an agent finishes or waits for you, for example "Claude is waiting for you" or "Codex finished · Fix checkout retries · Took 14 min".
- **A Live Activity of your agents.** See how many agents are working, need you, or finished on your Lock Screen and Dynamic Island.
- **Agents that report on their own.** Agents can show the progress of long tasks as Live Activities and ask for your approval before a risky step, through the [ActivitySmith MCP server](https://activitysmith.com/integrations/mcp-server?utm_source=orca&utm_medium=plugin).

## Get started

1. Install [ActivitySmith for iPhone and iPad](https://apps.apple.com/us/app/activitysmith/id6752254835).
2. Create an account, then pair your device.
3. Install ActivitySmith from Orca's plugin directory, or run:

   ```sh
   orca plugin install ActivitySmithHQ/activitysmith-orca
   ```

4. Open the **ActivitySmith** panel in Orca's sidebar.
5. Click **Sign in**, then approve the connection in your browser. Use the same account as on your iPhone.
6. Click **Send a test notification**.

## Choose your alerts

Set these in the ActivitySmith panel:

- **When an agent waits for you.** On by default.
- **When an agent finishes.** On by default. Runs shorter than 15 seconds are skipped.
- **Show your agents on the Lock Screen.** Off by default. The Live Activity ends 5 minutes after the last agent stops.

The panel also lists your recent alerts. The status bar shows how many agents are working and how many need you.

## Let agents report on their own

The panel sends alerts about your agents. To let agents send their own Push Notifications, Live Activities, and approval requests, connect the MCP server too:

1. Open Settings, then MCP servers.
2. Find **activitysmith** under **From plugins**.
3. Click **Sign in**, then approve the connection in your browser.
4. Choose the agents and workspaces that can use ActivitySmith.

Then ask an agent:

```text
Show the progress of this migration as a Live Activity.
```

```text
Ask for my approval before you deploy.
```

If you already added ActivitySmith to an agent yourself, for example in Claude Code or Codex, that agent keeps using your own setup.

## What it can access

When you install the plugin, Orca asks you to approve **Full access**. Orca asks this for every plugin that runs in the background. ActivitySmith runs in the background so alerts reach you when its panel is closed. Here is what it does with that access:

- **Your agents.** It reads their names, status, and task titles to write your alerts.
- **Your workspaces.** It reads workspace names, so an alert can say where the agent is working.
- **The network.** It sends those details, and how long each run took, to ActivitySmith. It contacts no other service.
- **Its own storage.** Orca keeps your sign-in encrypted, and the plugin saves your settings and recent alerts. Click **Sign out** in the panel to remove the sign-in.
- **The MCP server.** Agents can use it only after you sign in to it and choose them.

It does not open your files, terminals, or SSH keys, and it does not run other programs. The [source code](worker) is here to check.

## Links

- [Documentation](https://activitysmith.com/docs?utm_source=orca&utm_medium=plugin)
- [MCP server setup and tools](https://activitysmith.com/integrations/mcp-server?utm_source=orca&utm_medium=plugin)
- [Support](mailto:support@activitysmith.com)
