// The ActivitySmith sidebar panel: sign in, choose which agent alerts you get, turn on the agents
// Live Activity, see recent alerts, send a test.
// No build step: Orca strips the types and compiles the JSX when it loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  Image,
  Link,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  settings,
  shell,
  Spinner,
  Stack,
  Switch,
  Text,
  type PanelContext,
} from 'orca'

type Status = { signedIn: boolean; email: string | null; signingIn: boolean }
type Result = { tone: 'success' | 'danger'; text: string } | null
type Alert = { title: string; message: string; at: number }

const APP_STORE_URL = 'https://apps.apple.com/us/app/activitysmith/id6752254835'
const PAIRING_URL = 'https://activitysmith.com/app/setup'

const status = atom<Status | null>(null)
const waiting = atom(true)
const done = atom(true)
const liveActivity = atom(false)
const busy = atom(false)
const result = atom<Result>(null)
// The worker writes the alerts it sends; the panel redraws when they change.
const recentAlerts = atom<Alert[]>('recentAlerts', [], { persist: 'storage' })

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

async function refresh(): Promise<void> {
  set(status, (await plugin.request('auth.status')) as Status)
  void plugin.request('statusBar.refresh').catch(() => undefined)
}

async function loadSettings(): Promise<void> {
  set(waiting, (await settings.get('notifyWhenWaiting')) !== false)
  set(done, (await settings.get('notifyWhenDone')) !== false)
  set(liveActivity, (await settings.get('liveActivity')) === true)
}

async function signIn(): Promise<void> {
  set(result, null)
  try {
    const { url } = (await plugin.request('auth.start')) as { url: string }
    set(status, { signedIn: false, email: null, signingIn: true })
    const { opened } = await shell.openExternal(url)
    if (!opened) {
      await plugin.request('auth.cancel')
      await refresh()
    }
  } catch (error) {
    set(result, { tone: 'danger', text: message(error) })
  }
}

async function cancelSignIn(): Promise<void> {
  await plugin.request('auth.cancel')
  await refresh()
}

async function signOut(): Promise<void> {
  set(result, null)
  await plugin.request('auth.signOut')
  await refresh()
}

async function sendTest(): Promise<void> {
  set(busy, true)
  set(result, null)
  try {
    const { devices } = (await plugin.request('test.send')) as { devices: number | null }
    set(
      result,
      devices === 0
        ? { tone: 'danger', text: 'Sent, but no iPhone or iPad is paired to this account yet.' }
        : { tone: 'success', text: devices === 1 ? 'Sent to 1 device.' : `Sent to ${devices ?? 'your'} devices.` },
    )
  } catch (error) {
    set(result, { tone: 'danger', text: message(error) })
  } finally {
    set(busy, false)
  }
}

async function toggle(key: 'notifyWhenWaiting' | 'notifyWhenDone' | 'liveActivity', value: boolean): Promise<void> {
  set(key === 'notifyWhenWaiting' ? waiting : key === 'notifyWhenDone' ? done : liveActivity, value)
  await settings.set(key, value)
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('auth.changed', () => void refresh()),
    plugin.on('auth.failed', ({ message: text }: { message: string }) => set(result, { tone: 'danger', text })),
    settings.onDidChange(() => void loadSettings()),
  )
  void refresh().catch((error) => set(result, { tone: 'danger', text: message(error) }))
  void loadSettings()
}

function Header({ current }: { current: Status | null }) {
  return (
    <Row gap="sm" align="center">
      <Image src="assets/icon.png" alt="" size="xs" rounded />
      <Text weight="semibold">ActivitySmith</Text>
      {current?.signedIn ? <Badge tone="success">Connected</Badge> : null}
    </Row>
  )
}

function SectionTitle({ children }: { children: string }) {
  return (
    <Text size="sm" weight="medium" muted>
      {children}
    </Text>
  )
}

function ResultLine() {
  const current = read(result)
  return current ? (
    <Text tone={current.tone} size="sm">
      {current.text}
    </Text>
  ) : null
}

function SignedOut({ signingIn }: { signingIn: boolean }) {
  return (
    <Stack gap="md">
      <Text>Your Orca agents on your iPhone.</Text>
      <List>
        <ListItem
          icon="bell"
          title="Push Notifications"
          description="When an agent finishes or waits for you."
        />
        <ListItem
          icon="activity"
          title="Live Activity"
          description="Your agents at a glance on the Lock Screen."
        />
        <ListItem
          icon="check"
          title="Approvals"
          description="Agents ask for your approval before a risky step."
        />
      </List>
      {signingIn ? (
        <Stack gap="sm">
          <Spinner label="Waiting for you to approve in your browser" />
          <Text muted size="sm">
            Approve the connection in your browser, then come back here.
          </Text>
          <Stack align="start">
            <Button variant="ghost" onPress={() => void cancelSignIn()}>
              Cancel
            </Button>
          </Stack>
        </Stack>
      ) : (
        <Stack align="start">
          <Button icon="open-external" onPress={() => void signIn()}>
            Sign in
          </Button>
        </Stack>
      )}
      <ResultLine />
      <Text muted size="sm">
        New to ActivitySmith? Get the <Link href={APP_STORE_URL}>iPhone app</Link>, create an account, and pair your
        device.
      </Text>
    </Stack>
  )
}

function RecentAlerts() {
  const alerts = read(recentAlerts)
  return (
    <Stack gap="sm">
      <SectionTitle>Recent alerts</SectionTitle>
      {alerts.length === 0 ? (
        <Text muted size="sm">
          None yet. Alerts show here after an agent finishes or waits for you.
        </Text>
      ) : (
        alerts.map((alert) => (
          <Stack key={`${alert.at}-${alert.title}`} gap="none">
            <Row justify="between" gap="sm">
              <Text size="sm" weight="medium" truncate>
                {alert.title}
              </Text>
              <RelativeTime at={alert.at} format="short" muted />
            </Row>
            <Text size="sm" muted truncate>
              {alert.message}
            </Text>
          </Stack>
        ))
      )}
    </Stack>
  )
}

function SignedIn({ email }: { email: string | null }) {
  return (
    <Stack gap="md">
      {email ? (
        <Text muted size="sm">
          Signed in as {email}
        </Text>
      ) : null}
      <Stack gap="sm">
        <SectionTitle>Push Notifications</SectionTitle>
        <Switch
          label="When an agent waits for you"
          checked={read(waiting)}
          onChange={(value) => void toggle('notifyWhenWaiting', value)}
        />
        <Switch
          label="When an agent finishes"
          checked={read(done)}
          onChange={(value) => void toggle('notifyWhenDone', value)}
        />
        <Text muted size="xs">
          Runs shorter than 15 seconds are skipped.
        </Text>
      </Stack>
      <Stack gap="sm">
        <SectionTitle>Live Activity</SectionTitle>
        <Switch
          label="Show your agents on the Lock Screen"
          checked={read(liveActivity)}
          onChange={(value) => void toggle('liveActivity', value)}
        />
        <Text muted size="xs">
          Shows how many agents are working, need you, or finished.
        </Text>
      </Stack>
      <Stack gap="sm" align="start">
        <Button variant="outline" icon="bell" disabled={read(busy)} onPress={() => void sendTest()}>
          {read(busy) ? 'Sending...' : 'Send a test notification'}
        </Button>
        <ResultLine />
      </Stack>
      <Separator />
      <RecentAlerts />
      <Separator />
      <Callout tone="neutral" title="Let agents send their own">
        <Text size="sm">
          To let agents show progress and ask for your approval, sign in to the activitysmith server in Settings, then
          MCP servers.
        </Text>
      </Callout>
      <Row gap="xs" align="center">
        <Text muted size="sm">
          Nothing arriving?
        </Text>
        <Text size="sm">
          <Link href={PAIRING_URL}>Pair your iPhone</Link>
        </Text>
      </Row>
      <Separator />
      <Stack align="start">
        <Button variant="outline" size="sm" onPress={() => void signOut()}>
          Sign out
        </Button>
      </Stack>
    </Stack>
  )
}

export default function Panel() {
  const current = read(status)
  return (
    <Stack gap="md">
      <Header current={current} />
      {current ? (
        current.signedIn ? (
          <SignedIn email={current.email} />
        ) : (
          <SignedOut signingIn={current.signingIn} />
        )
      ) : (
        <Stack gap="sm">
          <Spinner label="Loading" />
          <ResultLine />
        </Stack>
      )}
    </Stack>
  )
}
