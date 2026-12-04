# jdraw

An infinite canvas you share with your coding agents. You sketch, they build: sticky notes, flows, frames, and working prototypes, videos and live pages you can click, type and play in right on the canvas. Tag Claude Code, Codex, Pi, OpenCode or Antigravity (`agy`) on anything, and talk to them in a thread while they work.

### See it in action

**1 · One comment brings in two agents.** Claude gets full access to the repo; Codex stays on the canvas.

![One comment tags Claude and Codex into a shared thread](docs/demo/1-one-comment-two-agents.gif)

**2 · They split the work.** Claude pulls a GitHub issue onto the canvas and maps the repo, while Codex builds three live designs side by side.

![Claude maps the repo from a GitHub issue while Codex builds three live designs](docs/demo/2-issue-map-and-designs.gif)

**3 · You pick on the canvas.** Try a design, highlight what matters, select it and send it to the thread.

![Picking design B with the highlighter and + Selection](docs/demo/3-pick-with-a-highlight.gif)

**4 · Claude ships it.** It hands dark mode to a Haiku agent, then branches, tests, builds, pushes and opens a pull request.

![Claude hands off dark mode, then builds and opens a pull request](docs/demo/4-ship-it.gif)

**5 · The real build, live on the canvas.** The built app runs right on the board, and you can use it in place.

![The built app running live on the canvas](docs/demo/5-live-build.gif)

**6 · Review and fix.** Codex reviews the pull request beside the diff, Claude fixes the finding, then walks you through it in a guided tour.

![Codex reviews the pull request and Claude fixes it](docs/demo/6-pr-review-and-fix.gif)

All agent work shown is real; only the mouse and keyboard are scripted, and sped-up parts are marked.

It doesn't depend on any one harness. Agents reach it three ways, all backed by the same tools:

| Way in | Use it for |
| --- | --- |
| **MCP (stdio)** `bin/jdraw-mcp.mjs` | Claude Code, Codex, Pi, OpenCode, Antigravity, or anything that launches MCP servers. Starts the jdraw server for you if it isn't running. |
| **MCP (HTTP)** `http://localhost:4747/mcp` | Harnesses that prefer a URL. Needs the server running. |
| **CLI** `bin/jdraw.mjs` | Any agent with a shell, no MCP needed. |

No runtime dependencies: Node 20+ only, no build step. (Playwright is a dev dependency, for the tests.)

## Start

```bash
npm start            # http://localhost:4747
```

Or don't: the first agent that uses jdraw starts it. Boards live in `~/.jdraw` (set `JDRAW_DATA` to change that), one JSON file per board, so one jdraw serves all your projects. Switch or create boards from the picker at the top left, or with `?board=name`.

Each board has a project folder that agents run in. It's set from the first agent that works on the board; change it with `bin/jdraw.mjs workdir /path/to/project --board name`.

Use **Export current board** in the board picker to download a `.jdraw.json` file. To export a different board, right-click its row in the Boards sidebar and choose **Export board**. **Import board…** opens the file as a new board and adds a numeric suffix if the name is taken.

Board files carry canvas elements, locally uploaded media, and HTML stored on the canvas. Links still point to their original URLs. Folder-linked artifacts appear as placeholders. Agent sessions and project folders stay with the original board. Board files can be up to 128 MiB. HTML artifacts run when the board opens, so import files from sources you trust.

## Desktop app

jdraw also runs as a standalone desktop app (Tauri). It bundles its own Node, so it works without Node installed.

```bash
npm run app:build    # → src-tauri/target/release/bundle/macos/jdraw.app (and a .dmg)
npm run app:dev      # run it without bundling
```

Building needs Rust and the Tauri CLI (`cargo install tauri-cli --version "^2"`). The first build downloads the latest LTS Node from nodejs.org into `src-tauri/binaries/` and checks its SHA-256 (set `JDRAW_NODE_VERSION=v24.11.0` to pin one).

On a Mac with a graphical session, run `python3 scripts/smoke-macos.py` after building. It opens the release bundle, adds a note through its bundled MCP CLI, quits, and checks the note after reopening. Each run uses temporary board data and two unused loopback ports. Pass a path to `jdraw.app` to test another build.

When it opens, the app reuses a jdraw server already on port 4747, such as one an agent started. Otherwise it starts its own, which stops when you quit the app. It uses the same boards in `~/.jdraw`, and it runs the server with your login shell's `PATH` so it can find `claude`, `codex`, `pi` and `opencode`. Links open in your default browser.

### Bundled CLI on macOS

After dragging jdraw to Applications, agents can call its bundled CLI directly. It uses the app's Node runtime and the same boards. It starts a local jdraw server if one isn't already running, even when the desktop window is closed.

```bash
/Applications/jdraw.app/Contents/Resources/cli/jdraw boards
/Applications/jdraw.app/Contents/Resources/cli/jdraw read --board my-board
/Applications/jdraw.app/Contents/Resources/cli/jdraw add --board my-board --as codex '{"type":"note","text":"Added from the CLI"}'
```

To use `jdraw` by name, link it into a directory on your `PATH`. For example, if you use `~/.local/bin`:

```bash
mkdir -p ~/.local/bin
ln -s /Applications/jdraw.app/Contents/Resources/cli/jdraw ~/.local/bin/jdraw
```

For MCP, register the same launcher with the `mcp` subcommand. For example:

```bash
codex mcp add jdraw -- /Applications/jdraw.app/Contents/Resources/cli/jdraw mcp --agent codex
```

## Plug in your agents

```bash
npm run connect                  # registers "jdraw" with claude, codex, pi, opencode and agy (whichever are installed)
npm run connect -- claude        # just one
npm run connect -- --dry-run     # print the commands instead
npm run connect -- --remove      # undo
```

By hand (absolute paths):

```bash
claude mcp add -s user jdraw -- node /path/to/jdraw/bin/jdraw-mcp.mjs --agent claude
codex mcp add jdraw -- node /path/to/jdraw/bin/jdraw-mcp.mjs --agent codex
pi mcp add jdraw -- node /path/to/jdraw/bin/jdraw-mcp.mjs --agent pi
agy mcp add jdraw -- node /path/to/jdraw/bin/jdraw-mcp.mjs --agent agy
```

### OpenCode

OpenCode **1.x** is supported (verified with 1.18.11); V2 uses a different configuration schema. Tag `@opencode` to launch it, then reply in the thread to continue the same session. Configure your model/provider in OpenCode first.

```bash
npm run connect -- opencode
npm run connect -- opencode --dry-run
npm run connect -- opencode --remove
```

Connecting updates only `mcp.jdraw` in `~/.config/opencode/opencode.json` (respects `XDG_CONFIG_HOME`). Existing JSONC files are left untouched; if you use `opencode.jsonc`, add or remove this entry manually:

```json
{
  "mcp": {
    "jdraw": {
      "type": "local",
      "command": ["node", "/absolute/path/to/jdraw/bin/jdraw-mcp.mjs", "--agent", "opencode"],
      "enabled": true,
      "timeout": 1800000
    }
  }
}
```

Background sessions use a per-task agent name to avoid inheriting permissions from an existing `jdraw` agent and inject their own connection, so tagging works without running `connect`. By default they run with full tool access (shell, web, files, and jdraw canvas tools); switch a session to **Canvas only** in the tag dialog (or set `"access": "canvas"` in `jdraw.config.json`) to restrict it to canvas tools and file reads. The generic OpenCode icon is a jdraw UI symbol.

`--agent` is the name shown on the canvas next to that agent's work. Restart open agent sessions after connecting.

## Agent sessions and threads

Select something (or nothing, for the whole board) and press **@**, or click **@ Tag agent**, or an agent's chip at the top right. Pick Claude, Codex, Pi, OpenCode or agy, say what you want. Writing `@codex make this darker` in a note does the same, with that note as the target.

Each tag starts a **session**: `claude #1`, `claude #2`, `codex #1`… A harness can run several sessions at once (3 by default), each with its own conversation thread.

- **Talk while it works.** Open a session (its pill on the canvas, the sessions panel, or the toast) and type. Your message reaches the agent on its next canvas tool call, attached to the result as `humanMessages`.
- **It talks back.** Agents post progress and answers with `canvas_reply`, and can stop to ask you with `canvas_ask`. The session shows **needs you** until you answer.
- **Keep going after it's done.** Replying to a finished session resumes the same harness session, with the full context of the conversation: Claude `--resume`, Codex `exec resume`, Pi `--session-id`, OpenCode `--session`, agy `--conversation`. In the tag dialog, choose an existing session to continue it instead of starting a new one.
- **See what they're touching.** While a session runs, its tagged elements glow in the agent's colour, and so does anything an agent edits.
- **Shared transcript context.** Every session and comment thread's transcript (and raw run log) is shared context across agents. Newly launched sessions receive prior board transcripts automatically, `canvas_read` includes them, and `canvas_transcripts` searches across agents, resolved threads, raw logs, and boards so any agent already knows past design decisions.
- **Stop or clear.** Stop a running session from its thread; delete finished ones.

By default, background sessions have **full access** (shell, web, files, and canvas tools) so agents can run tools like `gh` or `git`, inspect repos, and pull tickets directly. Choose **Canvas only (read-only)** in the tag dialog — or set `"access": "canvas"` in `jdraw.config.json` — to restrict sessions to the canvas and read-only file access.

| Harness | Launched as (default `full` access) |
| --- | --- |
| Claude Code | `claude -p … --session-id <id>` (then `--resume <id>`) `--mcp-config <jdraw> --strict-mcp-config --permission-mode bypassPermissions` |
| Codex | `codex exec` (then `codex exec resume <id>`) with jdraw added by `-c mcp_servers.jdraw…`, its tools pre-approved, `sandbox_mode="danger-full-access"` |
| OpenCode 1.x | `opencode run --format json --agent jdraw-<task>` (then `--session <id>`), with jdraw MCP and permissions injected through `OPENCODE_CONFIG_CONTENT` |
| Antigravity | `agy -p --dangerously-skip-permissions --output-format json` (then `--conversation <id>`), or `--settings` denying writes/shell/URLs in `canvas` mode (uses the server from `npm run connect`) |
| Pi | `pi -p --session-id <id> --tools read,bash,edit,write,grep,find,ls,codemode,mcp__jdraw__*` (uses the server from `npm run connect`) |

To change the default access level, customize flags, or add another harness, create `jdraw.config.json` here:

```json
{
  "access": "full",
  "maxParallel": 3,
  "maxMinutes": 20,
  "harnesses": {
    "custom": { "cmd": "my-agent", "args": ["run", "{prompt}"] }
  }
}
```

Placeholders: `{prompt}` `{sessionId}` `{task}` `{agent}` `{bridge}` `{node}` `{mcpJson}` `{lastFile}` `{workdir}`. A harness with `resumeArgs` can be continued; any harness listed appears in the tag picker.

Agents you run yourself (an open Claude Code or Codex session) can pick up sessions too: say *"check jdraw"* and they'll call `canvas_tasks`, claim one, and your messages reach them the same way.

## Artifacts

Agents (and you) can put anything a web page can be onto the canvas, and it stays live:

| Type | What it is | Content |
| --- | --- | --- |
| `html` | A running web app or page | `html` (one page), `files` (`{"index.html": …, "app.js": …}`, relative links work) or `dir` (a folder on disk, e.g. a build output) |
| `embed` | Any live URL: a localhost dev server, YouTube/Vimeo/Loom, a Figma embed | `url` |
| `video` | Video with controls | `src` URL or `path` to a local mp4/webm/mov; `autoplay`, `loop`, `muted`, `poster` |
| `audio` | Audio player | `src` or `path` (mp3/wav/ogg/m4a) |
| `image` | Image | `src` or `path` |

`html` artifacts are served from their own origin (`http://localhost:4748/a/<board>/<id>/`), so everything works: scripts, ES modules, CDN libraries, canvas/WebGL, audio, forms, `localStorage`, `fetch` of their own files, fullscreen. Because that origin is separate from the canvas, an artifact can't read or change the board.

- **Use them in place.** Click, type and scroll inside an artifact. Pinch or ⌘-scroll over one still zooms the canvas. While you drag, pan (Space), use another tool or zoom out below 30%, artifacts stop taking the mouse.
- **Header bar.** Drag the title to move an artifact, double-click to rename. ⟳ reloads, ↗ opens it in a tab, ⛶ goes fullscreen.
- **Errors come back to the agent.** Uncaught errors and `console.error`/`warn` show as a red count on the header, and in `canvas_read` under `console`, so agents can fix what they built.
- **Add your own.** Paste a URL (becomes an embed; YouTube/Vimeo/Loom links are converted), paste HTML (becomes an artifact), or paste/drop images, video and audio.

## Tools

| Tool | What it does |
| --- | --- |
| `canvas_read` | All elements, artifact console output, the human's selection and viewport, board agent transcripts, and the board version. |
| `canvas_add` / `canvas_update` / `canvas_delete` | Change elements. Omit x/y to auto-place; `parent: frameId` makes x/y relative to a frame. |
| `canvas_changes` | Changes since a version, with who made each one (`you` = the human). |
| `canvas_selection` | What the human has selected right now. "Make *this* bigger" works. |
| `canvas_focus` | Pan the human's view to elements and flash them. |
| `canvas_tour` | Publish or clear an interactive guided walkthrough (ordered stops with element ids and short captions). |
| `canvas_tasks` | Your open sessions and their threads. |
| `canvas_task_update` | Claim a session (`running`), or finish it (`done` / `failed`) with a result. |
| `canvas_reply` | Write to the human in your thread. |
| `canvas_ask` | Ask the human and wait for the answer. |
| `canvas_thread` | Read a session's complete conversation (and optional raw run log). |
| `canvas_transcripts` | Read or search all agent and comment transcripts (across agents, resolved threads, raw run logs, or all boards). |
| `canvas_tag` | Start a session for another agent. |
| `canvas_boards` | List boards. |

### CLI

```bash
export JDRAW_AGENT=codex                       # who you are on the canvas
bin/jdraw.mjs read                             # everything + what the human selected
bin/jdraw.mjs add '{"type":"note","text":"Idea","color":"pink"}'
bin/jdraw.mjs update '{"id":"abc123","text":"Better idea"}'
bin/jdraw.mjs focus abc123
bin/jdraw.mjs tasks                            # sessions waiting for you
bin/jdraw.mjs reply t-1a2b3c "On it"
bin/jdraw.mjs say t-1a2b3c "Use blue instead"  # as the human
bin/jdraw.mjs transcripts "dock" --all-boards  # search all agent transcripts
bin/jdraw.mjs tag pi "Mock up this screen" f1
bin/jdraw.mjs help
```

## Using the canvas

| | |
| --- | --- |
| Pan | Scroll, Space+drag, or H |
| Zoom | ⌘/Ctrl+scroll or pinch, ⌘+ / ⌘−, ⇧1 fit all |
| Tag an agent | @ (or `@claude …` in a note) |
| Tools | V select · N note · T text · R rect · O ellipse · A arrow · P pen · F frame |
| Guided tour | G (or the tour button next to zoom) to step through agent walkthroughs, `step` badges, or arrow flows |
| Edit | Double-click (an artifact's title to rename it) |
| Arrange | Drag, Shift+click, marquee, arrow keys, `[` `]` back/front, ⌘D duplicate, ⌥-drag copy |
| Media & links | Paste or drop images, video, audio; paste a URL or HTML |
| Undo | ⌘Z / ⇧⌘Z |

Moving a frame moves everything inside it. Drag on a frame's empty body to marquee-select inside it; drag its title to move it. **Copy ref** in the selection bar copies a line like `look at: f1 (frame "Dock v1")` to paste into any agent.

## Testing

End-to-end tests drive the real app in Chromium with Playwright:

```bash
npm install && npx playwright install chromium   # once
npm test                                         # headless, ~10s
node --test tests/unit/*.test.mjs                 # connector and output parsing
npm run test:ui                                  # watch them run
npm run test:report                              # last run's report, with traces of failures
```

| Suite | Covers |
| --- | --- |
| `drawing` | notes, shapes, resize, move + undo/redo, arrows attaching to shapes, marquee + delete, pen, frames carrying children, double-click editing, two tabs in sync, agent edits glowing |
| `pasting` | text → note, links → embeds (YouTube/Vimeo/Loom converted), video links, HTML → running artifact, image and video files, drop to place, copy/paste of elements, pasting while editing |
| `artifacts` | multi-file apps (css, ES modules, localStorage), state kept when moved, errors reported to agents and cleared on fix, own origin (can't touch the canvas), folders without path escapes, header rename/open/reload, when artifacts take the mouse, pinch-zoom over them, video playback |
| `threads` | tagging from the canvas, the working glow and pills, ask-and-answer from the pill, messages reaching a running agent, resuming a finished session, continuing from the tag dialog, parallel sessions and the queue, stopping, `@mentions`, failures, deleting |

The tests run their own jdraw on ports 4790/4791 with throwaway data (`.e2e-data`), so they never touch your boards. Agent sessions use `tests/fixtures/fake-agent.mjs`, a scripted stand-in that jdraw launches exactly like Claude, Codex, Pi or agy (via `tests/fixtures/jdraw.config.json`), so they cost no tokens and run in seconds. They don't check that the real CLIs still accept jdraw's flags; after updating a harness, tag it once on a scratch board.

## Layout

```
server.mjs          HTTP server: UI, REST, SSE live updates, MCP endpoint
lib/store.mjs       boards, op log, sessions and threads, persistence
lib/tools.mjs       the agent tools (shared by MCP, REST and CLI)
lib/dispatch.mjs    launches and resumes harness sessions
lib/artifacts.mjs   serves html artifacts on their own origin (port + 1)
lib/assets.mjs      image, video and audio storage
lib/paths.mjs       where data lives (~/.jdraw)
lib/client.mjs      finds or starts the server for the CLI and bridge
bin/jdraw.mjs       CLI
bin/jdraw-mcp.mjs   stdio MCP bridge
bin/connect.mjs     registers jdraw with Claude Code, Codex, Pi, OpenCode and Antigravity
public/             the canvas UI (vanilla JS); icons/ has the harness logos
tests/e2e/          Playwright tests; tests/fixtures/ has the fake agent and media
```

Env: `JDRAW_PORT` (default 4747), `JDRAW_CONFIG` (harness config file), `JDRAW_ARTIFACT_PORT` (default port + 1), `JDRAW_DATA` (default `~/.jdraw`), `JDRAW_BOARD` (default board), `JDRAW_WORKDIR` (fallback project folder), `JDRAW_URL` / `JDRAW_AGENT` / `JDRAW_TASK` (CLI and bridge). Both servers listen only on 127.0.0.1, and the canvas API refuses writes from other web origins.

The Claude and Codex marks in `public/icons` are their makers' trademarks, used to label those harnesses; Pi's logo is from pi.dev. Antigravity is shown with a plain initial rather than its logo.
