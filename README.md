# Port Killer for Raycast

Find the processes listening on local TCP ports and kill them without leaving Raycast. Inspired by the open-source [PortKiller](https://github.com/productdevbook/port-killer) menu bar app.

macOS only.

## Install from source

Until the extension is in the Raycast Store, install it from this repository (requires [Node.js](https://nodejs.org) and [pnpm](https://pnpm.io)):

```bash
git clone https://github.com/gzimbron/raycast-port-killer.git
cd raycast-port-killer
pnpm install
pnpm dev
```

`pnpm dev` imports the extension into Raycast. You can stop it with `Ctrl+C`; the extension stays installed.

## Commands

| Command               | Mode     | What it does                                                                                                  |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| **List Ports**        | View     | Browse every listening TCP port, search by port, process name or PID, filter by category, and kill processes. |
| **Kill Port**         | No view  | Type `kill port 3000` (or `3000 5173`, `:8080`) and every process listening on those ports is killed.         |
| **Ports in Menu Bar** | Menu bar | Shows the listening ports in the menu bar. Click **Kill Process**; hold ⌥ to **Force Kill**.                  |

## List Ports shortcuts

| Action                                                      | Shortcut             |
| ----------------------------------------------------------- | -------------------- |
| Kill process (SIGTERM, then SIGKILL after 500 ms)           | ↵                    |
| Force kill (SIGKILL)                                        | ⌃⇧X                  |
| Kill as administrator (password prompt)                     | ⌃⌥X                  |
| Kill all shown processes (asks first)                       | ⌘⇧⌫                  |
| Open `http://localhost:<port>`                              | ⌘O                   |
| Add / remove favorite                                       | ⌘⇧F                  |
| Tree view (group ports by process)                          | ⌘T                   |
| Show / hide details (command, working directory, addresses) | ⌘D                   |
| Refresh                                                     | ⌘R                   |
| Copy port / PID / URL / command                             | ⌘. / ⌘⇧. / ⌘⇧U / ⌘⇧C |
| Show executable in Finder (the `.app` bundle for apps)      | ⌘⇧E                  |
| Show working directory in Finder                            | ⌘⇧O                  |

Favorites are pinned at the top of the list and the menu bar. "Kill All Shown" only kills the ports that match the current search and category, lists the processes before asking, and skips System processes (ControlCenter, rapportd…) unless the System category is selected. It also skips processes owned by other users (root), which need Kill as Administrator.

## Preferences

- **Auto Refresh**: how often the list refreshes while open (off, 2, 5, 10 or 30 seconds; default 5).
- **Confirmation**: ask before killing a single process in List Ports (default off; the menu bar cannot show dialogs). Kill All always asks.
- **Menu Bar Title** (menu bar command): show the number of listening ports next to the icon.

## How it works

- Executable paths come from `ps -o comm=`, falling back to the first `txt` file reported by `lsof`.
- Ports come from `lsof -nP -iTCP -sTCP:LISTEN -F pcLtn +c 0`. Listeners lsof cannot see without root (root and other users' processes) are added from `netstat -anv -p tcp`. Command lines come from `ps`, and working directories from `lsof -d cwd`.
- Categories (Web Server, Database, Development, System, Other) use the same process-name rules as PortKiller.
- A normal kill sends `SIGTERM`, waits up to 500 ms and sends `SIGKILL` only if the process is still alive.
- Processes owned by other users (for example root) need **Kill as Administrator**, which uses the macOS password prompt.
- PID 1 (launchd, which owns socket-activated ports such as :22) is never killed: doing so would bring down macOS.

Not included from PortKiller: Kubernetes port forwarding, Cloudflare Tunnels, watched-port notifications and auto-kill rules.

## Development

Dependencies are managed with [pnpm](https://pnpm.io) and pinned to exact versions (`.npmrc` sets `save-exact=true`). `pnpm-workspace.yaml` allows only esbuild's install script, which Raycast's build needs.

```bash
pnpm install
pnpm dev           # load the extension into Raycast
pnpm test          # unit + integration tests (vitest)
pnpm lint
pnpm build
```

Publishing to the Raycast Store: Raycast's CI installs with npm and asks for a `package-lock.json`, so generate one (`npm install --package-lock-only`) in the PR to `raycast/extensions`.
