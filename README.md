# Connect

## Shared Möbius

Connect has **Machines** and **Shared Möbius** tabs. The latter shows **People
with access** first and **Shared with me** second. An owner can use **Invite
person** to enter a verified mobius.you handle. A new recipient sees an unread
invitation in their account inbox; the tab badge shows unread invitations even
while Machines is active. **Accept** agrees to the invitation, while **Not now**
marks it read without removing the later **Accept** action. Accepted entries
show **Open**, which goes to the account sign-in link this Möbius built for that
share. The account holder signs in from each browser; discovery alone does not
grant access.

A recipient never has to wait for the owner to end their access. **Leave** on an
accepted entry, or **Decline** on an invitation, opens the sharing Möbius, which
asks them to confirm and then checks their mobius.you account. Leaving is the
owner's own revoke: every session ends, work the recipient started is stopped,
and the entry leaves both lists. Coming back needs a new invitation. These
buttons appear whenever this Möbius's runtime supplies a leave link, which an
up-to-date runtime does for every share. A sharing Möbius too old to support
leaving shows a page that cannot complete it.

**Full access** on an active account row (never a one-time link) also lets that
person, and the agents they start, delete and recover chats and projects,
permanently erase an uninstalled app (skipping its recovery window), apply
reviewed app and platform updates or cancel one not yet applied, restart this
Möbius, watch and stop a chat's compaction, set an app's badge, and clear or
mark notifications. It is a deliberate subset of a connected Möbius's Full access,
off by default, and turning it off or revoking takes effect on their next
request. It never covers settings or your provider and model, your accounts,
keys and connections, credit, payments or app permissions, sharing and
invitations, push notifications, schedules, reminders and skills, or new
sign-in credentials, nor your own device's shared folders and screen.

An owner can revoke access. Settled revoked rows disappear, but rows awaiting
stop confirmation or directory cleanup remain visible and retryable. A failed
refresh preserves the last list but pauses changes and Open.

One-time link invitations are retired: Connect no longer creates or re-issues
them. Link grants made earlier still appear as **One-time link** rows and can be
revoked. To share with that person again, invite their mobius.you handle.

Lists refresh only while their tab is showing, except **Shared with me**, which
also drives the tab's unread badge. It reads through to mobius.you, so it
refreshes once a minute, when the tab opens, and when the page becomes visible
again.

Sharing requires a directly reachable HTTPS instance. It is not screen sharing,
a private-network tunnel, or isolated accounts. Guests can read shared data and
take powerful workspace actions. Revocation cannot undo copied data or past
changes; a remote command may still be stopping until its machine confirms it.
People with access can also run commands on this Möbius's paired machines.

## Tests

With Node.js 20+ and Python 3 installed, run `npm ci` to install the pinned,
test-only JavaScript dependencies. Install Playwright's Chromium once with
`npx playwright install chromium`, then run `npm test` and
`python3 -m unittest test_mach.py`. The browser tests use an isolated,
intercepted fixture (`fixture.mjs`) and never contact a live Connect service. If Chromium is
already installed outside Playwright's browser cache, set
`CONNECT_TEST_BROWSER_EXECUTABLE=/path/to/chrome` when running `npm test`.
Without that override, the tests use Playwright's Chromium.

Pair an external machine — your laptop, a workstation, or an HPC login node —
with this Möbius instance, so the in-product agent can run things on it from any
device.

## How it works

Möbius stays on its own always-on server. A tiny **runner** (pure Python
stdlib, no dependencies) runs on the target machine and dials *outbound* to this
instance over ordinary HTTPS, holding an event stream open. The current runner
cleanly renews that stream every ten minutes, before common hosting response
limits, while any command keeps running independently. The agent (or this app)
can then run commands on that machine through it. No open ports, no VPN, no
relay account — the machine calls home using the operating system's standard
HTTPS and proxy behavior.

Your Möbius server is the owner-trusted rendezvous, so there is no separate
relay account or service. Each machine authenticates with a per-host bearer
token minted at pairing.

## Pairing

1. In this app, tap **Add machine**, name it, and tap **Continue**.
2. Run the shown one-line command on that machine (`curl -fsSL …/api/connect/i/<code> | sh`).
   For a Windows machine, choose **Windows** and run its command in PowerShell
   (`irm …/api/connect/w/<code> | iex`).
   It works once, for a week; the app shows its last day and can make a new one.
3. It appears here as **Online**.

For an online machine, **Disconnect machine** asks the runner to disconnect from
this Möbius (it uninstalls itself only if this was its last connection), revokes
its access, and removes the saved connection. Connect also shows a local command
as a fallback when Möbius cannot reach the machine:

```sh
python3 ~/.mobius-connect/runner.py --uninstall
```

Running that command on the machine removes Connect from it entirely: it ends
the machine's connection to every Möbius it is paired with, not only this one,
and revokes each saved connection it can reach. If an offline
machine is permanently unavailable, **Remove saved connection** revokes its
access and removes it from the app, but cannot remove the local service files.

## Command lifecycle

Online and available are distinct. Connect shows **Working** while a machine
runs commands. A current runner runs several commands at once; each has its
own id, time limit, live output, and **Stop**, and nothing ever waits in a
hidden queue. Stopping a command terminates its shell and every process it
started. A command that is not acknowledged promptly expires before the runner
is allowed to spawn it, so caller timeouts cannot become delayed side effects.

Every command has a time limit — 60 seconds unless the caller asks for more,
up to a year. Output streams to Möbius while the command runs, and the
app shows the latest lines under each running command. The final result also
carries the head and tail of each stream for callers that never read live
output.

Commands keep one stable identity while the runner reconnects. The runner
retains an unsent result until Möbius accepts it, and Möbius retains active
commands plus short-lived completed results so a lost caller can retry or
re-attach without repeating the work. A routine ten-minute stream renewal
therefore does not impose a ten-minute command limit. Command text is
discarded from durable state as soon as execution starts.

Runners from before parallel commands keep working one command at a time,
with final results only, and show an in-place update command. A runner that
another Möbius supervises (through **Can control this Möbius**) is updated by
that Möbius instead: it installs the current runner whenever it starts it.

## Shared access

Another Möbius can create its normal one-line Connect command. Paste that
command under **Can control this Möbius**, give the connection a recognizable
name, and Connect pairs the two instances without exposing either owner's
credentials in the app.

The connection grants command access until it is revoked. Its status stays
visible in Connect, and the owner can revoke or remove it from the same section
at any time. Revocation happens here and never depends on the other Möbius: it
stops the supervised outbound runner, tries once to tell the other Möbius with
the saved credential, then deletes the credentials. The revoke waits for that
attempt but succeeds either way. If the other Möbius couldn't be told, Connect
says so; it may keep listing the machine as offline, but can no longer use it.

**Full access** (the checkbox when granting, or the switch on an existing
connection) gives commands that arrive through it an agent sign-in, so the
other Möbius's agent can run `mapi` against this instance — for example to
drive an update end to end. This is broad owner-scoped API authority, not a
human browser login. An authenticated agent may answer ordinary cards it can
read, subject to current-card checks; sealed input and human-only operations
retain their own boundaries. Turning the switch off, or revoking the
connection, ends it immediately; it survives restarts until then.

## Agent command helper

`mach` keeps a simple remote command short, passes a working directory as
structured data, and accepts literal scripts without nested shell escaping:

```bash
/data/apps/connect/mach -m Host -C /srv/app 'git status --short'
/data/apps/connect/mach -m Host -- '--command-that-starts-with-a-dash'

/data/apps/connect/mach -m Host -C /srv/app --script --shell bash <<'MACH'
set -euo pipefail
docker compose ps --format json
MACH
```

Output prints as it arrives. `-t <seconds>` sets the time limit (default 60).
If `mach` is killed, the command keeps running; Ctrl-C stops it:

```bash
/data/apps/connect/mach -m Host --commands          # running ids and labels
/data/apps/connect/mach -m Host --attach <id>       # resume with its latest output
/data/apps/connect/mach -m Host --output <id>       # read all retained output
```

The quoted heredoc delimiter keeps the script literal in the local shell.
`mach` selects the requested interpreter on the paired machine and reports its
real exit status. Script mode defaults to `sh` on POSIX and PowerShell on
Windows. Use `--` when a remote command begins with a dash. For authenticated
calls to Möbius, `mach` ignores proxy environment variables and refuses
redirects so owner authorization stays on the configured destination.

Literal scripts travel through stdin rather than command-line arguments, so
they have no 64 KiB command-size ceiling. Their complete UTF-8 JSON request
(including escaping and metadata) must fit Möbius's shared 64 MiB HTTP body
limit. `mach` bounds input reading and checks that encoded size before sending;
current POSIX runners execute long inline commands from a private file without
using stdin for command source. Windows cmd.exe retains its genuine command-line
limit; use literal PowerShell scripts for larger Windows programs.

## Platform compatibility

The app and Möbius platform update separately. Shared access requires the
platform's `/api/connect/outbound` routes and supervised outbound runner.
A missing route (404/501) is not proof that a restart is pending: check for a
platform update, and restart only when that installed update requests it.
A 503 means the service is unavailable and may need diagnosis. Each direction
loads independently so an unavailable feature does not hide the other one.

## Output and recovery

Full numbered text output is retained privately on the Möbius instance, separate
from the 60,000-character head/tail result preview. The app shows recent commands
and pages through their output; `mach --output` reads all retained pages. No
automatic history cleanup is enabled. Intentionally removing a saved machine
also removes its retained command output, so save anything needed first.

Acknowledged output survives backend restarts. Pending uploads spool to private
anonymous disk scratch on the machine and survive connection outages, not runner
process death or machine reboot. Capture/write failure is marked incomplete;
execution and cancellation remain supervised. This protocol carries UTF-8 text,
not an exact binary byte stream. Output may contain sensitive command data.

Retries reuse one request ID and original admission deadline. Finished identity
outlives the short recent-result cache; an expired unknown submission is rejected
rather than silently executed again. New runners carry reconnect inventories in
a POST body instead of a size-limited URL; GET remains for older external servers.

A shared-access service being alive does not prove the other Möbius is connected.
Revoking always ends access locally, even when the other instance is offline;
Connect reports when the other side could not be told rather than claiming it
was.
