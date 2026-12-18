# Monkeytype

Monkeytype brings the minimalistic, ultra-crisp typing test experience to Nimi Desktop and Hosted Web—fully playable offline and locally with zero cloud account required. Practice with hundreds of built-in wordlists, quotes, themes, key sounds, WPM/consistency charts, and custom text mode, then invoke the collapsible **Nimi AI Typing Coach** to turn your missed keys and weak bigrams into custom playable drill passages or sync your local personal bests and saved drills to your Nimi PC.

## First steps

1. Open Monkeytype and start typing immediately—no login or Nimi PC connection is required for timed tests, word tests, quotes, custom text mode, themes, sound effects, keymap visualization, or WPM/consistency charts.
2. Press `Tab` + `Enter` (or click the restart button) to start a fresh test, or press `Esc` / `Ctrl+Shift+P` to open the command palette for instant theme, language, and sound switching.
3. Click **AI Coach** in the top navigation bar (or **AI Coach Drill** on the completed test results screen) to open the collapsible Nimi AI Typing Coach drawer:
   - **Weakness Drill:** Inspects missed keys, weak bigrams, slow characters, and missed words from your recent test, streams ergonomic coaching notes and a tailored practice passage via Nimi Runtime, and loads it directly into Monkeytype custom text mode in one click.
   - **Topic / Code Drill:** Enter any topic, writing style, or programming language (such as TypeScript, Rust, Python, or bilingual quotes) to generate a clean, typer-friendly passage ready to practice immediately.
   - **Nimi PC Sync:** Explicitly save or restore your local personal bests, recent typing session stats, and saved AI drill library via Nimi Runtime managed storage.

## Models and configuration

All AI model selection and credentials are managed by Nimi Center on your Nimi PC. Monkeytype never asks for or stores third-party AI API keys.

- **AI Typing Coach & Drill Generator (`coach`, required for AI actions):** Streams targeted weakness drills, custom topic/code passages, and concise typing ergonomics/accuracy advice.

## Data handling and storage

- **Guest Preview mode (before connecting Nimi):** Typing preferences, themes, local personal bests, session history, and guest AI drills stay strictly inside your browser (`localStorage`) and are **not** synced to your Nimi PC.
- **Connected Nimi PC mode:** Use explicit **Save to Nimi PC** and **Restore from Nimi PC** actions inside the Nimi AI Typing Coach drawer to persist your personal bests, session stats, and saved AI drills in Nimi Runtime managed storage (`monkeytype/v1/history.json`).
- **Account isolation:** Guest local typing history and authenticated Nimi PC records remain strictly isolated. If non-empty guest history or drills exist when you connect a Nimi account, Monkeytype prompts you once to explicitly import or keep them separate—never merging silently. Signing out or revoking authorization immediately aborts in-flight AI streams and clears authenticated in-memory caches.

## Known limitations

- **Offline-first local mode:** Upstream Monkeytype cloud accounts, Firebase login, global online leaderboards, and cloud anti-cheat submissions are disabled in this Nimi local adaptation so every test runs cleanly offline without backend errors.
- **Compact wordlist packaging:** Ultra-large 100k–650k wordlists are trimmed to representative high-frequency subsets during packaging to stay within Nimi Desktop's 64 MiB bundle budget while keeping all language entries functional.
- **Carrier storage partitions:** Nimi Desktop (`managed-web`) and Hosted Web (`web`) use separate Nimi Runtime app storage partitions.

## Help and source

- Nimi adaptation repository: https://github.com/nimiplatform/monkeytype
- Issue tracker and support: https://github.com/nimiplatform/monkeytype/issues
- Upstream project (GPL-3.0): https://github.com/monkeytypegame/monkeytype
