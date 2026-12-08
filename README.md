# Coside

<img src="src/favicon.svg" width="64" height="64" alt="">

Coside is a local Mac and web sidebar for finding and resuming AI chats. It brings live Codex and Claude Code activity together with saved Claude Chat and Cowork sessions. Search across projects and sources, star important chats or add todos to a chat, and reopen them where you left off.

In a wider window, read local transcripts side by side in Columns, see when work happened in Calendar, or track Codex and Claude allowance and token activity in Usage. Coside uses local data and existing sign-ins.

## Screenshots

All screenshots use fictional data.

| Desktop columns | Mobile chat list |
| --- | --- |
| <a href="docs/screenshots/coside-columns.png"><img src="docs/screenshots/coside-columns.png" width="700" alt="Three Coside chat columns with active and recent conversations"></a> | <a href="docs/screenshots/coside-mobile-list.png"><img src="docs/screenshots/coside-mobile-list.png" width="200" alt="Coside mobile chat list with active chats, previews, and filters"></a> |

| Week calendar | Quarter calendar |
| --- | --- |
| <a href="docs/screenshots/coside-calendar-week.png"><img src="docs/screenshots/coside-calendar-week.png" width="430" alt="Coside week calendar with chat activity blocks grouped by project"></a> | <a href="docs/screenshots/coside-calendar-quarter.png"><img src="docs/screenshots/coside-calendar-quarter.png" width="430" alt="Coside quarter calendar with weekly activity totals and project breakdowns"></a> |

**Usage preview**

<a href="docs/screenshots/coside-usage.png"><img src="docs/screenshots/coside-usage.png" width="880" alt="Coside usage chart showing remaining Codex and Claude allowances over time"></a>

## Build the Mac app

You’ll need macOS 13 or later, Node.js 24, and Apple’s Command Line Tools. If you’re missing the tools, run `xcode-select --install` and finish the installer. [Download Node.js](https://nodejs.org/en/download) · [Install Apple’s Command Line Tools](https://developer.apple.com/documentation/xcode/installing-the-command-line-tools)

Clone the repository or choose **Code → Download ZIP** on GitHub and unzip it. In Terminal, type `cd` followed by a space, drag the source folder from Finder into Terminal, and press Return. Then run these commands.

```sh
npm ci
npm run mac
open build/Coside.app
```

You can reopen `build/Coside.app` from Finder. The app uses the Node installation you built it with. It reuses a Coside server on port 4317 or starts its own and logs to `~/Library/Logs/Coside.log`. **View → Keep on Top** makes the sidebar float.

### Optional browser history access

For Claude links from browser history, give **Coside.app** Full Disk Access in **System Settings → Privacy & Security**. This permission applies when Coside.app starts its own server. After rebuilding, you may need to toggle that permission off and on again.

### Troubleshooting

- If macOS blocks a native dependency such as `rollup.darwin-arm64.node`, run `npm ci` again to replace `node_modules` with a fresh install from the lockfile, then rerun `npm run mac`.
- If another app uses port 4317, pick a free port when you build, for example `COSIDE_PORT=4319 npm run mac`.

## Run in a browser

With Node.js 24 installed, run `npm ci`, `npm run build`, and `npm start`. Open [Coside on localhost](http://127.0.0.1:4317/). If Coside.app already has a server on that port, you can open it directly.

For development, `npm run dev` loads local chats through the Vite server. `npm test` runs the feed checks.

Experimental Dot support is off by default. To test the Dot cache reader, start the server with `COSIDE_ENABLE_DOT=1`.

## Private Tailnet access

Coside binds to localhost. For Tailscale Serve, set `COSIDE_TAILNET_ORIGIN`
to the exact HTTPS origin, including any port, and `COSIDE_TAILSCALE_USER`
to the allowed Tailscale login. Forward only through Serve, which supplies
the verified identity. Keep the origin and login in local service configuration.

## Chat todos

Use the square on a chat card to add todos. Enter saves the row and gives you another.
Leaving the field also saves it. Completed rows stay visible until you switch views.

Coside saves todos on this Mac by default. To create new todos in Coop instead,
set `COSIDE_COOP_URL=http://127.0.0.1:4357` and `COSIDE_COOP_INBOX` to the
inbox ID you want to use before starting Coside. If you open Coside over
Tailnet, set `COSIDE_COOP_WEB_URL` to Coop’s HTTPS origin for **View in Coop**.
A compatible Coop instance
must be running on the same Mac. Each chat gets one Coop item for its linked
tasks. Creating a todo does not approve agent work. Existing local todos stay
local.

## Wide views

Widen the window to 760 pixels or more to switch between **List**, **Columns**, **Calendar**, and **Usage**. List, Columns, and Calendar share search, project, source, and status filters.

Columns shows active and recent chats side by side. Click the title of a Codex or Claude Code column to read its local transcript. The arrow opens the source app. Claude Chat and Cowork columns use the metadata and previews available to Coside.

Calendar has hourly Day, 3 days, and Week grids, plus Month, Quarter, and Year summaries. Group the activity by Project, Tool, or Model and select a legend entry to filter. Click a work block to open its local transcript or source app. Local turn logs provide work intervals and prompt markers. Cloud chats appear at their latest known activity time.

Usage graphs the remaining session and weekly allowance and observed changes in local token totals for Codex and Claude. Switch metrics, providers, and time ranges, or use the arrow keys on the graph to inspect a sample. Allowance requires an available provider sign-in. Token activity comes from local session history.

Install [CodexBar](https://codexbar.app/) to record usage. Coside captures once per minute while its local server is running and keeps the history in `~/Library/Application Support/Coside/usage`. Gaps reflect sleep, downtime, or unavailable provider data. Claude allowance uses CodexBar’s Claude Code credential access. Coside saves usage totals and quota windows locally.

For a custom CodexBar CLI install, set `COSIDE_CODEXBAR` to the executable path. To use an existing recorder such as Cocodex, start the server with `COSIDE_USAGE_HISTORY_DIR` set to its dated JSONL history directory. Coside reads that directory and leaves capture to the existing recorder.

## Chat sources

- **Codex** — Reads the local thread index, project roots, and latest turn state every five seconds. The active label uses an in-progress turn and, where available, a live writer lock. Archived chats and subagents are excluded. [Codex deep links](https://developers.openai.com/codex/app/commands#deeplinks)
- **Claude Code** — Reads local CLI and Desktop sessions every five seconds and reuses metadata for unchanged files. Activity is inferred from live sessions and unfinished recent local work. Links use Claude Desktop’s resume handler, which can import a CLI session into Desktop. [Claude Code Desktop docs](https://code.claude.com/docs/en/desktop)
- **Claude Chat and Cowork** — Picks up visited session links from local Chrome, Brave and Edge history. Coside reads a private temporary copy because a running browser locks its history. Chats opened only in the Claude desktop app aren’t in browser history; paste their links instead. In **Sources**, import `conversations.json` from a Claude data export or paste a Claude Chat or Cowork URL and title. Cowork URLs open on Claude’s website. Cloud activity is shown as history only. [Claude data exports](https://support.claude.com/en/articles/9450526-export-your-claude-data), [Claude Chat deep links](https://support.claude.com/en/articles/14729294-open-claude-desktop-with-a-link)

- **Cowork** — Lists Cowork sessions from Claude Desktop. Newer builds record each session’s ID and connected folder in `local-agent-mode-sessions/*/*/remote-session-spaces.json`, so these rows show the folder as the project, with “Cowork session” as the title and no date. A title and date from browser history or an export replace the placeholders. Older builds’ `local_*.json` records are still read. Newer builds keep Cowork history inside the desktop VM image (`vm_bundles/claudevm.bundle/sessiondata.img`). Coside logs that it’s there but doesn’t open it.

### Ingest from the command line

- `npm run ingest -- --dry-run` prints the count for each source and three sample rows. It also lists any skipped files. It saves nothing.
- `npm run ingest -- import-export ~/Downloads/data-….zip` saves chat and Cowork links from a Claude data export (Settings → Privacy → Export data). It also accepts an unzipped `conversations.json`. Add `--dry-run` to preview. Rows are matched by conversation ID, so you can import the same export again safely. A running Coside picks up the import within five seconds. On Team and Enterprise plans, an Owner may need to turn on exports first.

**Caveats.** Claude’s local files and export format aren’t documented and can change. Each reader is versioned (the `origin` field, for example `cowork-spaces@1`). A file that can’t be parsed is logged once and skipped, and the rest of the feed carries on. Coside never writes to `~/.claude` or `~/Library/Application Support/Claude`.

The server listens on `127.0.0.1`. It sends chat metadata and short agent-reply previews to the sidebar. When available, active Codex chats show Codex’s displayable thinking summaries, and inactive Codex chats use Codex’s unread receipts. Imports save session links, titles, projects, dates, and a bounded agent-reply preview when one is present under `~/Library/Application Support/Coside`. No accounts or API keys are required.

## Cosuite

<img src="docs/cosuite.svg" width="48" height="48" alt="Cosuite icon">

Cosuite is a collection of local tools for working with AI agents.

- <a href="https://github.com/chris-j20/coop"><img src="https://raw.githubusercontent.com/chris-j20/coop/main/public/coop.svg" width="24" height="24" alt="">&nbsp;Coop</a> — Review messages and commitments, draft replies, and approve agent handoffs from a local inbox.
- <a href="https://github.com/chris-j20/coskill"><img src="https://raw.githubusercontent.com/chris-j20/coskill/main/public/coskill.svg" width="24" height="24" alt="">&nbsp;Coskill</a> — Find, search, and read local agent skills in a Markdown library.
- <a href="https://github.com/chris-j20/cospeak"><img src="https://raw.githubusercontent.com/chris-j20/cospeak/main/static/cospeak-32.png" width="24" height="24" alt="">&nbsp;Cospeak</a> — Record live dictation, transcribe audio, and generate speech with custom voices on your Mac.
- <a href="https://github.com/chris-j20/codash"><img src="https://raw.githubusercontent.com/chris-j20/codash/main/web/mark.svg" width="24" height="24" alt="">&nbsp;Codash</a> — Monitor local services, open their Tailnet or local links, and start or stop configured macOS services.
