# Release notes

## Unreleased

### Atlas IDE

- Added an IDE: files, editor, search, git, terminal and chat in one window. It is a screen in Atlas, and its own app built with Rust and Tauri.
- The code editor in the app is VS Code's open-source one, and it runs VS Code plugins from Open VSX. It asks before a folder or a new publisher is trusted, and plugins are never updated by themselves.
- Pick Claude models by name: Opus 5.6, Sonnet 5.6, Haiku 5.5, Fable 5.2 or Opus 5.5. They run through Claude Code with your own sign-in.
- The editor starts when you first open it, and can be turned off in Settings to save memory.
- Say what you want on the first page and Atlas makes the project folder and starts building.
- Proof: an agent isn't done until Atlas has opened your app, tried the change and recorded a video of it.
- Time machine: every change an agent, the terminal or you make is kept, and any of it can be undone, deleted files included.
- Point and fix: click something in your running app and say what should change.
- AI race: two agents build the same thing in separate copies and you keep the better one.
- When an agent hits its limit, another one you have connected can pick up the work.

### Reliability

- Atlas no longer keeps running in the background when it is asked to quit while a page is connected.

## 0.5.10 — 2026-11-08

### Chat and work improvements

- Added prompt enhancement, optional automatic teams, parallel model comparisons, and more useful agent customization.
- Reworked integrations and customizations with clearer setup and app-focused discovery.
- Added a community skills pack with 388 open-source skills and source attribution.
- Removed raw logs from Chat and Work activity views.

### Reliability

- Fixed macOS backend startup and made startup diagnostics easier to recover.
- Automatic teams now apply their step budget across native and connected agent runtimes.
- The updater remains enabled: it checks after launch and every six hours, validates the download, then asks before installing.


## 0.5.9 — 2026-11-07

### Clickable files and folders

- File and folder paths in replies are links. Click one to open it, or Option-click to show it in Finder. This covers Markdown links like `[Header.tsx](src/components/Header.tsx)` and paths written as inline code, like `src/app.ts`.
- Relative paths open from the run's own copy of your project first, then the project folder. Atlas only opens files in your home folder or the project.

### Clearer final replies

- When a run finishes, the agent's last message leads with the outcome, links each file it changed with what changed, says how it checked the work, and notes anything left for you.

## 0.5.8 — 2026-11-07

### Updates

- Atlas checks for new versions on its own and asks before updating. Choose **Update Now**, **Later**, or **Skip This Version**. You can also choose **Atlas › Check for Updates…** at any time.
- Updates download from this project's GitHub releases. They're checked against the release's checksum and Atlas's app identity before anything is replaced. If the swap fails, your current version is put back.
- Atlas restarts to finish updating. Anything that was running picks back up afterwards.

### Fixes

- The Dynamic Island no longer shows an empty question and "Thinking" under the list of working chats.
- The session panel now points to the Access menu for attaching a project, and the chat footer explains that git changes ask first.

## 0.5.7 — 2026-11-07

### No step limit

- Agents no longer stop after a fixed number of steps. A run keeps going until the agent finishes, so large multi-file tasks don't end with "Stopped after reaching the step limit".
- An agent that gets stuck repeating the same response still stops on its own.
- The "Effort per task" setting and the per-agent "Max steps" field are gone.

## 0.5.6 — 2026-11-07

### Attachments up to 2 GB

- Attach files up to 2 GB. Text under 200 KB and images under 4 MB still go straight to the model. Anything larger, and binary files such as zips, videos and databases, is streamed to disk instead of being pasted into the prompt.
- Atlas opens large files with its tools: it reads parts of them, searches them, or inspects them with terminal commands. This works in chats without a project too. Only the files you attached are readable, and nothing is copied into your project.
- Each file shows an upload progress bar in the composer. Send waits until uploads finish, and removing a file cancels its upload.
- Deleting a chat also deletes the files uploaded to it.
- Large files upload in 8 MB pieces, so the app never holds a whole file in memory.

### Stability

- If the app window's web content stops (for example under memory pressure), Atlas reloads it instead of leaving a blank window. Running work keeps going and reappears.

## 0.5.5 — 2026-11-06

### Auto-resume

- If Atlas quits, crashes or restarts mid-run, agent and Work runs pick back up in the same workspace. The agent is told which steps it already took and continues from there. Each run resumes automatically at most twice, and resumed runs are marked **Resumed**.
- Plain model replies cut off by a restart continue from the text saved so far instead of ending with "Interrupted by restart."
- When the connection drops, a **Reconnecting…** pill appears above the composer. The chat reloads cleanly when it comes back.

### Tools are automatic

- The Tools menu, Read only access and the Ask first toggle are gone. Chats in a project, including Work chats, always get files, terminal, git, memory and connectors, and use them without asking.
- Chats without a project stay plain model chats, so they stream fast. The project picker moved into the Access menu.
- Blocked commands, such as deleting the whole disk, stay blocked. Computer Use still asks for consent.

### Git is the only thing that asks

- Git commands that change history or the remote (commit, push, merge, rebase, reset, tag, revert, clean, branch deletes) ask first unless your message asks for git work. Words like "commit", "push", "merge", "branch" or "PR" count as asking. Status, diff and log never ask.

### Agents

- Tool calls that models print as text in XML-style formats, such as DeepSeek's `<｜DSML｜ invoke>` or `<invoke name="…">`, now run as real tool calls. The markup no longer shows up as the reply.
- Tool steps are clearer: an icon for every tool, plain-English labels, file names highlighted within their path, exit codes on failed commands, and a larger output view.

## 0.5.4 — 2026-11-06

### Multiple chats

- A spinning ring marks every chat that is still working, in both the Chat list and under each Work project. A collapsed project shows it when any of its chats is working.
- The Dynamic Island shows working chats. When closed, it shows a spinner and how many chats are working. When open, it lists them, and you tap one to jump to it.
- The island now also tracks chats that stream straight from a model, not only agent runs.

### Performance

- Streaming replies no longer redraw every message in the chat. Only the reply being written updates, so long chats stay smooth.
- The session panel no longer redraws on every streamed token.

## 0.5.3 — 2026-11-06

### Chat

- Redesigned chat. Replies read as full-width serif text with no header block, your messages sit in a grey bubble, and the copy, read-aloud and model details sit in a quiet row under each reply.
- While a model is working you see a "Thinking" or "Working" line with a live timer that drops open to show each step. Finished runs fold into "Worked for 38s".
- Send a message while Atlas is working to stop the current reply and redirect it. The stopped reply is marked "You stopped after 5s".
- Errors show in a red box, including on replies you stopped.
- The composer is smaller: Agent, Access, Tools and Ask first are icon buttons that only show a label when changed, and the model picker sits beside the send button.

### Multiple chats

- Several chats can run at once, including Work chats that use the same model. The sidebar marks every chat that is still working.
- Open up to four chats side by side with the new split button, each with its own model.
- Switching away from a chat mid-reply and coming back no longer freezes the reply.

### Models

- Models that don't report a context window now get a known size from their name, so the context meter works for most cloud models. Estimates are labeled.

### Dynamic Island

- Redesigned Ask Atlas panel: quick-start chips, a larger multi-line input, a chat-style reply, animated thinking dots, a model status pill and a close button.

## 0.5.2 — 2026-11-06

### Getting started

- First-launch setup offers OpenRouter, Groq, Google Gemini, Mistral, Cohere, NVIDIA NIM, Hugging Face Inference, Cerebras, and Fireworks AI. Free tiers, evaluation access, monthly credits, and one-time trials are labeled separately, with links to current provider limits. Your own account and API key are required.
- Setup tests the connection before saving and lets you choose a model from the provider's live catalog. OpenRouter setup only lists free model routes. Other providers may list paid models; your account plan controls eligibility and billing.
- The model you choose during setup carries into your first chat. A new **Start coding** action opens Work so you can choose a project folder.

## 0.5.1 — 2026-11-06

### Approvals

- "Always allow" now really stops asking: Atlas remembers the exact command you approved and runs it without a prompt next time. Blocked commands stay blocked. It's available in the chat approval card, the Dynamic Island and the menu bar.
- Auto-approve no longer asks about everyday commands that hide errors with `2>/dev/null` or write to temporary folders. Writing into system paths still asks.
- Auto-approve now also applies to Claude Code and Codex agents.

### Menu bar

- The menu bar item uses the Atlas logo, with a dot while Atlas works, a ring when something needs you and a tick when a run finishes, plus a count of pending items.
- The menu has a status header, a "Needs you" section with Allow / Always allow / Deny, quick actions (New Chat, Ask Atlas in the Island, Projects, Open Atlas) with shortcuts, and the Dynamic Island switches.

### Previews

- Runs show the images and 3D models an agent creates or changes, right in the chat, including files made by commands such as Blender exports.
- 3D models (glTF/GLB, OBJ, STL, PLY) open in a built-in viewer you can rotate and zoom, with a large view. Images open full size.
- Only image and model files from the run's own folder can be previewed.

## 0.5.0 — 2026-11-06

### Dynamic Island

- Atlas now lives in the notch (or a virtual notch on displays without one) as a Dynamic Island with a glowing orb. The orb blinks, follows the pointer and reacts to what Atlas is doing: planning, working, done, or needing you.
- While agents work, the island shows the latest step, such as the command it ran or the file it edited.
- Hover or click to open it. Ask Atlas a question right from the island and pick the model to use; replies stream in and can be opened in the main window.
- Approve, always allow, or deny commands and answer agent questions from the island or the new menu bar menu. Approving anywhere clears the request everywhere.
- Atlas reports its runs to Coucou as the agent "atlas". When Coucou or Vorssaint is running, Atlas's island leaves the notch to them and shows approvals as a card under the menu bar.
- Closing the main window keeps Atlas running for the island and menu bar; reopen it from the Dock or the menu.

### Agents and projects

- Project chats run as agents with file, terminal and Git tools, so Atlas runs commands instead of printing them.
- Auto-approve per chat: everyday commands run without asking, while deleting files, git push or reset, chmod, kill, piping downloads to a shell and publishing still ask. Blocked commands stay blocked.
- Runs show a live, Claude-style list of each command and file action with its output. The Session panel shows progress, changed files and context.
- Projects in the Work sidebar are collapsible groups with their chats, newest first. Project chats stay in Work and no longer appear in Chat history.

### Interface and fixes

- Interface size uses native page zoom, so everything scales evenly.
- Resizing the window no longer flashes grey; side panels no longer cover the chat; composer controls wrap with Send kept in place.
- Fixed the previous chat briefly showing when switching chats.
- Softer spring motion, press feedback, system reduced-motion support, and a quiet starfield on the empty Chat and Work screens in dark theme.

## 0.4.0 — 2026-11-05

### Chat access and computer use

- Chat access now offers Read only and Workspace presets. Workspace remains the default; the backend enforces the selected permission ceiling for agent and team runs.
- Atlas-managed agents can ask a question in chat and resume the same run after an answer.
- Work projects show their chats in the project list. New project chats open in the regular Chat workspace and keep the selected project attached.
- Added opt-in Atlas Computer Use for eligible models, with per-chat screen disclosure, approval before clicks/typing/key presses, macOS Screen Recording and Accessibility permissions, and a run Stop control. Custom localhost endpoints also require screen disclosure.
- Atlas can build within the selected project and inspect a local browser preview through Computer Use. Screen captures are not saved by default. Stop prevents later actions; a Mac action already in progress may finish.
- Models known to lack image or tool support are blocked. Models whose capabilities are unknown can be tried after confirmation; the backend still rejects models that explicitly report they cannot handle the request. Team and CLI modes are not available for Computer Use in this version.

## 0.3.4 — 2026-11-05

### Projects and models

- Work starts with a local folder, with Git repository cloning available as an alternative. Project sessions use a chat-style composer; Git checkouts remain on this Mac.
- Welcome can connect OpenRouter's free-model router. Setup explains rate limits and that prompts go to OpenRouter and its selected provider.
- Corrected the macOS executable target so it matches the advertised macOS 13 minimum.

### Claude Code and Codex

- Both continue to use their own installed CLI and sign-in. Atlas selects the available CLI model but does not alter subscription limits.

## 0.3.3 — 2026-11-05

### Interface

- A collapsible icon sidebar with persistent state and profile access in either layout.
- Personalized setup with name, photo, workspace label, and welcome-greeting controls.
- An animated launch sequence that opens the workspace automatically, with an Appearance setting and reduced-motion support.
- Refreshed model, team, agent, and profile management, with clearer spacing and theme contrast.
- A chat model picker with provider groups, descriptions, selected states, and exact model IDs.
- Codex model discovery from its local catalog; only selectable model metadata is exposed.

### Reliability

- Fixed team suggestion errors and automatic model assignment during team creation.
- Cancelled obsolete page requests so late responses cannot overwrite newer results.
- Recover safely from invalid saved navigation state.
- Shut down background health checks and download tasks cleanly, including CLI subprocess cleanup.

### Repository

- Updated documentation and screenshots using fictional demo data.
- Excluded local plans, browser recordings, and database files from version control.


## 0.3.2 — 2026-11-05 (chat attachments and team routing)

### New
* **Download tray.** Track model downloads from any screen, see progress, stop a download, and retry
  after an error.
* **Chat attachments.** Attach text files from the file picker or drag and drop; paste or pick images
  for vision-capable models.
* **Role-based team models.** Template teams choose a suitable connected model for each agent tier, and
  existing teams can fill missing assignments from their endpoints.

### Fixed
* **Ollama downloads.** Atlas starts its managed local Ollama service when needed and reports registry
  connection failures with clearer guidance.
* **Teams and forms.** Suggested teams no longer inherit the model from your last chat. The team Agents
  tab is reduced to agent, role, model and status. Modal inputs keep focus while typing.
* **Desktop file picker.** The composer’s plus button opens the native macOS file chooser.
* **Theme contrast.** Model names and hints stay readable in both Light and Dark themes.

## 0.3.1 — 2026-11-05 (refined Mac look)

### Changed
* **One design system.** One set of corner sizes and one set of text sizes across the whole app,
  instead of dozens of hand-picked values.
* **Neutral macOS colours.** Greys in the style of #1d1d1f and #f5f5f7, softer shadows and a neutral
  focus ring. No blue tint is left in Dark.
* **Rebuilt controls.** Buttons, inputs, Mac-style switches, tabs, segmented controls, menus, modals
  and toasts are rebuilt on the new design system.
* **Sidebar.** Compact rows, small section labels, a slim Chat/Work switch and a lighter profile row.
* **Chat.** A calmer home with one heading and starter suggestions, and a composer toolbar with
  pill-style buttons.
* **Work.** A titled "New session" screen with a grouped folder picker.
* **Settings** looks like System Settings, with rounded groups of rows.

### Fixed
* The Ollama, Apple and xAI logos were nearly invisible in Light mode.
* Provider rows on the Models page no longer cut names short in narrow windows.

## 0.3.0 — 2026-11-04 (Atlas: Chat and Work, skills, extensions)

### New
* **Renamed to Atlas.** The app bundle, menus and window title now say Atlas. Your existing data
  folder is kept, so chats and keys carry over.
* **Chat and Work.** A switch under the wordmark changes the sidebar between chat history and project
  folders. Work opens a "New session" screen: pick a project, continue uncommitted work, and type.
* **Session panel** beside a chat shows the environment, context used, connectors and git changes.
* **Skills.**
  * 26 built-in skill packs with 125 step-by-step skills, covering coding, git, research, writing,
    design, product, data, security, DevOps, web, Python, JS/TS, mobile, APIs, AI and prompting,
    business, careers, docs, games (including Roblox Luau), fiction, finance, support, testing,
    shell and maths.
  * Type `/` in the composer to pick a skill.
  * A GitHub finder lists open-source skills (open-source licences only).
  * You can write your own skill or add one from a folder.
* **Plugins and hooks.** Add plugins with an on/off switch. Hooks run your own commands before or
  after a tool. Hooks are off until you turn them on.
* **Integrations.** Connect an integration in one step, from a gallery of popular ones, with plain
  questions instead of raw config.
* **Import.** Finds the project folders and skills you already use with Claude Code, Codex, OpenCode,
  Cursor and VS Code.
* **Models.**
  * A Download models window with categories, company logos and a folder picker for where models are saved.
  * **Find the best model for me** reads your Mac's memory and recommends a model after two questions.
  * Provider logos in colour, a rebuilt chat model picker, and plain-language connection errors.
* **Teams and agents.**
  * Teams and agents are now shown as card grids.
  * Teams have a **Help me choose** button, where a model (or keyword matching, if no model is
    connected) suggests preset teams.
  * Runs have simpler controls.
* **Settings** is now a searchable popup with grouped sections. New options include the default
  abilities for new agents, the default team template, confirm-before-delete, the launch view, text
  size, notifications, settings export and import, and a profile (name, photo, workspace label).
* **Welcome** now has steps to personalise Atlas, set up teams and add skills.
* **Themes:** Light and Dark only. Dark is pure black and white.

### Fixed
* The legal documents render bold text and links correctly.
* The welcome summary shows the teams and skills you actually added.
* Overlapping menus paint above the rows below them.

## 0.2.0 — 2026-11-04 (chat-first, open source)

### New
* **Chat-first interface.** The app opens on a conversation. Pure-black monochrome design and a new
  angular "A" monogram, used in the app and the app icon.
* **Persistent conversations** (schema v2): grouped by day, searchable, renamable and deletable.
  Replies stream token by token. Text-file attachments and deep links (`#/chat/<id>`) are supported.
* **Composer:**
  * The Agent menu chooses no agent, one agent or a team.
  * The Model menu lists every model with live provider status.
  * The Tools menu sets the project, project context, read, edit, terminal, git, memory and MCP access.
  * A model given tools runs as the sandboxed **Atlas Assistant** agent. For an agent, the selected
    tools can only narrow its permissions (`tasks.config.tool_limit`).
* **Run panels in chat:** sub-runs, live events, inline approvals and a stop button. The result becomes the reply.
* **34 provider presets**, 25 of them cloud APIs. Every endpoint URL was checked. Each preset has a
  link to the provider's key page. Custom headers and fixed model lists are supported. Base URLs that
  have a path are used exactly as given.
* **Model library:** 49 Ollama models checked against the registry, including abliterated builds, plus
  any tag or Hugging Face GGUF.
* **Motion:** a sliding navigation highlight, a staggered welcome screen, messages that rise in, menus
  that open from their trigger and smooth disclosure panels. All of it is disabled by Reduce Motion.
* **Other:** a display name setting, links that open in the default browser, and a fix for a monitor
  crash when macOS denies process memory info.
* **Open source** under AGPL-3.0-or-later, with CI, contributor and security docs.


## 0.1.0 — 2026-11-04 (first vertical slice)

### Included
* Native macOS app (Swift shell + WKWebView) with a bundled Python backend; installs to `~/Applications`
  without admin rights.
* Providers: Ollama (with user-local install, start/stop, pull, unload, delete), OpenAI-compatible
  servers (MLX-LM, llama.cpp, LM Studio, vLLM, OpenRouter, OpenAI incl. Codex models), Anthropic Claude
  API, Claude Code CLI, Codex CLI (cloud or `--oss` with a local model).
* Per-model capability probing with real requests; text tool protocol for models without tool calling
  (abliterated and community models).
* Teams from five templates, custom agents, presets, cloning, moving between teams, team lead.
* Objective planning by the lead, task DAG with validation, dependency-aware parallel scheduling, shared
  per-provider inference queue, approvals, cancellation, bounded retries, review/verification task,
  final report, structured agent messages.
* Git worktree isolation, diff viewer, merge preview, protected-branch confirmation, revert.
* Team/project memory with verification flags; context compaction to per-agent budgets.
* Live execution viewer, kanban, dependency graph, approval queue, model manager, system monitor,
  audit log, settings, command palette, keyboard shortcuts, light/dark themes.

### Known limitations
* **Python 3.9 dependency.** The backend runs on the macOS Command Line Tools Python. OpenHands SDK,
  LangGraph and LiteLLM were therefore not adopted (they need ≥ 3.10/3.12).
* **Codex CLI not exercised end-to-end here.** Its flags were verified against `codex-cli 0.166.0`
  (`exec --json --cd --sandbox --skip-git-repo-check --ephemeral --oss --local-provider`), but no Codex
  sign-in was available in the test environment, so no Codex task was run.
* **Claude API / OpenAI API** adapters were not exercised against live keys (none configured). Claude
  Code was exercised live.
* **Pause** takes effect between tasks; an in-flight model request is not interrupted (use Cancel).
* **CLI agents** (Claude Code, Codex) apply their own permission systems; ATLAS restricts their tools
  and working directory but cannot show per-command approval prompts for them.
* **Small local models** (≈7B) follow the tool protocol but often struggle with multi-step plans; the
  loop guard and step limit stop runaway agents. Larger models give much better results.
* Unsigned (ad-hoc) build: fine for your own Mac; distributing to others needs a Developer ID.
* Windows/Linux shells are not implemented (the backend and UI are portable).
* No vector index yet; retrieval is search + targeted file reads.
