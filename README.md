# Coside

Coside is a local-only sidebar for jumping back into chats. It combines Codex, Claude Code, and saved Claude Chat and Cowork links, with title search, project and source selection, and Active, Starred, Flagged, and Unread filters. The source filter sits under More filters → Source. Each row opens its source application or web session. Stars, flags, and flag notes are shared by the web and Mac app and keep the usual chat order. Unflagging a chat hides its note until it’s flagged again. Newly read chats stay visible until you leave the Unread view.

## Run on this Mac

Install Node 24 LTS or a recent Node release with `node:sqlite`.

- **Mac app** — Run `npm ci`, then `npm run mac` and `open build/Coside.app`. Launching the app reuses a Coside server already on port 4317, or starts its own bundled copy and logs to `~/Library/Logs/Coside.log`. To read browser history, give **Coside.app** Full Disk Access in **System Settings → Privacy & Security**. That covers only the server the app starts, not other Node scripts or a server started elsewhere. The app is signed only locally, so after `npm run mac` you may need to turn its Full Disk Access off and on again. The app opens at 322 points and resizes to 258 points. **View → Keep on Top** makes the sidebar float. The Mac build requires the Swift command-line tools and uses the Node installation present at build time.
- **Browser** — Run `npm ci`, `npm run build`, and `npm start`. Open [Coside on localhost](http://127.0.0.1:4317/). If the Mac app is running, its server is available at the same address.
- **Development** — `npm run dev` loads real local chats through the Vite server. `npm test` runs the feed checks.

## Chat sources

- **Codex** — Reads the local thread index, project roots, and latest turn state every five seconds. The active label uses an in-progress turn and, where available, a live writer lock. Archived chats and subagents are excluded. [Codex deep links](https://developers.openai.com/codex/app/commands#deeplinks)
- **Claude Code** — Reads local CLI and Desktop sessions every five seconds and reuses metadata for unchanged files. Activity is inferred from live sessions and unfinished recent local work. Links use Claude Desktop’s resume handler, which can import a CLI session into Desktop. [Claude Code Desktop docs](https://code.claude.com/docs/en/desktop)
- **Claude Chat and Cowork** — Picks up visited session links from local Chrome, Brave and Edge history. Coside reads a private temporary copy, because a running browser locks its history, so no extra permission is needed. Chats opened only in the Claude desktop app aren’t in browser history; paste their links instead. In **Sources**, import `conversations.json` from a Claude data export or paste a Claude Chat or Cowork URL and title. Cowork URLs open on Claude’s website. Cloud activity is shown as history only. [Claude data exports](https://support.claude.com/en/articles/9450526-export-your-claude-data), [Claude Chat deep links](https://support.claude.com/en/articles/14729294-open-claude-desktop-with-a-link)

- **Cowork** — Lists Cowork sessions from Claude Desktop. Newer builds record each session’s ID and connected folder in `local-agent-mode-sessions/*/*/remote-session-spaces.json`, so these rows show the folder as the project, with “Cowork session” as the title and no date. A title and date from browser history or an export replace the placeholders. Older builds’ `local_*.json` records are still read. Newer builds keep Cowork history inside the desktop VM image (`vm_bundles/claudevm.bundle/sessiondata.img`). Coside logs that it’s there but doesn’t open it.

### Ingest from the command line

- `npm run ingest -- --dry-run` prints the count for each source and three sample rows. It also lists any skipped files. It saves nothing.
- `npm run ingest -- import-export ~/Downloads/data-….zip` saves chat and Cowork links from a Claude data export (Settings → Privacy → Export data). It also accepts an unzipped `conversations.json`. Add `--dry-run` to preview. Rows are matched by conversation ID, so you can import the same export again safely. A running Coside picks up the import within five seconds. On Team and Enterprise plans, an Owner may need to turn on exports first.

**Caveats.** Claude’s local files and export format aren’t documented and can change. Each reader is versioned (the `origin` field, for example `cowork-spaces@1`). A file that can’t be parsed is logged once and skipped, and the rest of the feed carries on. Coside never writes to `~/.claude` or `~/Library/Application Support/Claude`.

The server listens on `127.0.0.1`. It sends chat metadata and short agent-reply previews to the sidebar. When available, active Codex chats show Codex’s displayable thinking summaries, and inactive Codex chats use Codex’s unread receipts. Imports save session links, titles, projects, dates, and a bounded agent-reply preview when one is present under `~/Library/Application Support/Coside`. No accounts or API keys are required.
