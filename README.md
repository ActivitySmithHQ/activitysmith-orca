# ActivitySmith for Orca

[ActivitySmith](https://activitysmith.com) lets the agents you run in [Orca](https://orca.dev) reach your iPhone and iPad.

Your agents can:

- Send Push Notifications when a task finishes, fails, or needs attention.
- Show long-running work with Live Activities on your Lock Screen and Dynamic Island.
- Update numbers in Lock Screen Widgets.
- Ask for your approval and wait for your answer.

The plugin connects Orca's agents to ActivitySmith through its hosted [MCP server](https://activitysmith.com/integrations/mcp-server).

## Get started

1. Install [ActivitySmith for iPhone and iPad](https://apps.apple.com/us/app/activitysmith/id6752254835).
2. Create an account or sign in, then pair your device.

## Install the plugin

Install ActivitySmith from Orca's plugin directory, or run:

```sh
orca plugin install ActivitySmithHQ/activitysmith-orca
```

## Connect your account

1. Open Settings, then MCP servers.
2. Find **activitysmith** under **From plugins**.
3. Click **Sign in**, then approve the connection in your browser. Use the same account as on your iPhone.
4. Choose the agents and workspaces that can use ActivitySmith.

If you already added ActivitySmith to an agent yourself, for example in Claude Code or Codex, that agent keeps using your own setup.

## Try it

Start a new agent session and ask:

```text
Send me a Push Notification when this task is done.
```

```text
Show the progress of this migration as a Live Activity.
```

```text
Ask for my approval before you deploy.
```

## Links

- [MCP server setup and tools](https://activitysmith.com/integrations/mcp-server)
- [Documentation](https://activitysmith.com/docs)
- [Support](mailto:support@activitysmith.com)
