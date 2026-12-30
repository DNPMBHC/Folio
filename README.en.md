# Folio（长期记忆）

> A next-generation, local-first long-term memory plugin for **DeepSeek Harness** — **built so your AI genuinely remembers you, stays fast, and keeps everything transparent and under your control.**

[中文说明](./README.md)

---

## What It Feels Like to Use

Most AI chats forget who you are, how you like to work, and what you talked about the moment you open a new thread.

With **Folio**, your AI behaves like someone who genuinely knows you over time:

- **Remembers naturally**: Preferences, routines, important events, and ongoing plans mentioned in chat are captured automatically—no need to repeat yourself every session.
- **Brings back the right context**: When a familiar topic, person, or plan comes up again, Folio recalls the relevant memories so conversations pick up where they left off.
- **Grows with your approval**: When an adjustment to the AI's style or notes is suggested, Folio presents it for your review first. Nothing is silently overwritten, and every change can be rolled back.
- **Stays out of the way when you need a blank slate**: When starting a new chat, choose any memory-enabled AI—or switch to **Memory-Free Mode** for quick one-off tasks with zero carryover.
- **Fully transparent**: Open **Memory** in the sidebar to see everything the AI remembers, how memories connect, and how they have evolved over time. Edit or delete anything whenever you want.

---

## Why Folio's New Architecture Stands Out

Basic memory plugins rely on short summaries or a single search box, which often lose details, overwrite past context, or slow down replies. Folio was designed from the ground up for durable, everyday memory:

- **Built for real recall**: Balances precision and contextual association so meaningful details come back when you need them.
- **Fast and efficient**: Keeps everyday conversations responsive without bloated prompts.
- **Evolves without losing history**: As your life and plans change, Folio updates what it knows while preserving the story of how things changed.
- **Safe and reversible**: Everything stays readable on your device; suggested cleanups show clear diffs before applying and can always be undone.
- **Ready out of the box**: No extra database or cloud account required.

---

## Key Features

- **Multiple Independent Memory AIs**: Create separate memory spaces for different roles—work partner, writing assistant, or everyday companion—so contexts never mix.
- **Live Recall Indicator**: Whenever the AI recalls relevant memories during a conversation, a compact indicator appears in the header so you can inspect exactly what came to mind.
- **Visual Memory Graph & Timeline**: Explore memories in an interactive 2D/3D graph or browse a timeline of changes and edits over the past months.
- **Tracked Fact Updates**: When something changes (a new city, a revised plan), the new fact supersedes the old one while keeping the full history intact.
- **Memory Cleanup & Health Checks**: Spot overly long, duplicated, or outdated notes and review clean before/after diffs before applying changes.
- **Character Cards & Lorebook**: Customize each AI's personality, tone, and background. Keyword-triggered lorebook entries activate only when relevant topics appear.
- **Chat History Import & Full Backups**: Selectively turn past conversations into long-term memories, and export or restore entire memory AIs in one package.
- **Built-in Update Checker**: Check for new releases, read release notes, and verify DeepSeek Harness compatibility directly inside **Memory → Manage → 版本与更新**.

---

## Installation

> Requires **DeepSeek Harness 0.2.2 or later**

### Option 1: Install Inside DeepSeek Harness (Recommended)

Open **DeepSeek Harness → Plugins**, choose to install an external plugin, and enter:

```text
github:DNPMBHC/Folio
```

Restart DeepSeek Harness when finished. **Memory** will appear in the sidebar.

### Option 2: Install via CLI

```bash
# macOS bundled CLI (or use `dsh` directly if it is on your PATH)
DSH="/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"

"$DSH" plugin --profile desktop add github:DNPMBHC/Folio
```

Restart DeepSeek Harness after installing.

---

## Updating

Check for updates inside the plugin under **Memory → Manage → 版本与更新**, or update via CLI:

```bash
DSH="/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"

# Update to the latest version
"$DSH" plugin --profile desktop add github:DNPMBHC/Folio

# Or install a specific release
"$DSH" plugin --profile desktop add github:DNPMBHC/Folio#v0.5.1
```

Restart DeepSeek Harness after updating.

---

## Privacy & License

- **Local-first**: Your memories, character settings, imported history, and backups stay on your own computer. Folio does not upload your memory data to any third-party server.
- **License**: Released under the [GNU GPL v3.0](./LICENSE) license.
