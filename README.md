# Coside

Coside is a local-only sidebar for jumping back into chats. It combines Codex, Claude Code, and saved Claude Chat and Cowork links, with title search, project and source selection, and Active, Starred, Flagged, and Unread filters. The source filter sits under More filters → Source. Each row opens its source application or web session. Stars, flags, and flag notes are shared by the web and Mac app and keep the usual chat order. Unflagging a chat hides its note until it’s flagged again. Newly read chats stay visible until you leave the Unread view.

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
