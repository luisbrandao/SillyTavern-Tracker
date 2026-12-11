# SillyTavern Tracker Enhanced Extension

A tracker extension for SillyTavern that monitors character and scene state across a chat. It generates a structured "tracker" alongside each message using a separate, dedicated connection, with a drag‑and‑drop field editor and one‑click HTML template generation.

## Changelog

### 11-12-2026 (2.1.4)
- Fixed: the stop button now works while the tracker is being generated. Pressing it right after sending used to hide the button and nothing else: the tracker request ran to the end and the reply was requested afterwards anyway (always with streaming on). Now it cancels the tracker request, any tracker request queued behind it, and the reply. Your message stays in the chat without a tracker.

### 23-11-2026 (2.1.3)
- Fixed: a previous tracker kept being sent to the model when no tracker applied any more. With tool-call injection on, switching to a chat that had no tracker yet (a new chat, for instance) sent the last tracker of the previous chat as the `get_scene_state` result until the new chat got its first tracker. In both injection modes the same happened after deleting messages back to before the first tracker, and after disabling the extension. Clearing the injection failed on an empty tracker; it also aborted the chat-changed handler, so an open Tracker Interface did not refresh when switching chats. Thanks to Keroborus for the report and diagnosis.

### 02-10-2026 (2.1.0)
- **Raw tab in the Tracker Interface**: edit the whole tracker as text (JSON or YAML, following the Tracker Format setting) with Copy, Format, Apply (Ctrl+Enter) and Cancel. Apply stores the document exactly as typed after schema normalization, so removed fields stay removed and unknown keys are kept under `_extraFields`; parse errors are shown under the editor.
- Manual saves from the interface (structured or raw) now mark the tracker as matching the swipe on screen, so the lazy stale check no longer regenerates over a hand edit made after switching swipes.

### 24-09-2026 (2.0.0)
- **Tracker agent requests are now structured chat messages** instead of one flat user message: `system` = the agent's rules, `user` = context (characters, world info, examples, recent messages up to the one before the analysed message), `assistant` = the current tracker as the agent's own previous output, `user` = the analysed message plus the request. The default templates lost their hard-coded Llama 3 tokens and HTML comment markers; saved templates equal to an old default are upgraded automatically, customised ones keep working (moved macros render empty, legacy tokens are stripped at render time). New request macro `{{latestMessage}}`. Text completion profiles get the same messages rendered through the profile's instruct template.
- **Inline generation mode removed.** It made the main model prepend a `<tracker>` block to every reply, which contradicts the independent-agent design and produced pre-state trackers. Settings and presets using it are moved to Single-Stage; the `Default-Inline` preset is dropped.

### 23-09-2026
- **Tracker semantics are now post-state.** The tracker stored on a message describes the scene *after* that message (it is generated from the chat up to and including it). Before, it described the scene *before* the message, which made every fresh reply see a state two messages old with the *Character* target, and made swipes/regenerates reuse the tracker of the text being replaced. Now the model always gets the latest tracker before the message being generated, and redoing a reply drops that reply's tracker so it is regenerated for the new text. **Generation Target defaults to User** (recommended: complete state, swipe-proof, one tracker generation per send). Existing chats need no migration: their old trackers are off by one message and are superseded by the first new tracker.
- Fixed: swiping or regenerating a reply whose tracker was empty injected nothing instead of falling back to the previous tracker.
- With the *Character* or *Both* target, a reply's tracker now remembers which swipe it was generated for. Swiping back to an older swipe, or editing the reply, marks it stale; it is regenerated once, for the text actually shown, the next time it is needed (your next send). Navigating swipes never triggers generations by itself.
- Experimental **Inject tracker as a tool-call result** toggle (settings, below Injection Role). On chat completion APIs the tracker is appended after your turn as a completed `get_scene_state` call and its result instead of a text block, so the model reads it as external data. Needs SillyTavern's *Enable function calling* on and prompt post-processing set to *None* or a *with tools* variant. On Gemini models (detected by model name) the injected call carries Google's `skip_thought_signature_validator` signature, since Gemini 3+ rejects function calls in history without a `thought_signature`.

### 13-06-2026
- Added a global **enable/disable toggle** directly in the Tracker Interface window header, so you can turn the extension on/off without opening the settings panel (mirrors the settings checkbox).
- Maintenance under new ownership (see Credits): replaced the hand‑rolled YAML parser with SillyTavern's bundled library, fixed generation mutex leaks, hardened tracker templates against XSS, corrected settings migration, and removed deprecated event handlers and the old object‑editor UI.

### 28-09-2025
- No longer automatically sends a tracker generation request when you merely open an old chat.
   - SillyTavern uses a dry‑run while reconstructing the chat page when you open an old chat. The extension used to treat that as a real new message; a guard now skips it.
   - This saves one tracker generation every time you open an old chat.
- Removed the unrelated Development Test section (character/group creation, editing, and management). The extension now focuses solely on tracker generation.

## 🚀 Features

### 🎯 Prompt Maker (field editor)
- **Visual field editor**: Define the fields your tracker should track (name, type, presence, nested fields).
- **Drag & drop reordering**: Reorder fields by dragging the hamburger handle (☰), with automatic scrolling so the dragged field stays in view in long forms.
- **One‑click template generation**: Generate an HTML template from your field definitions with the **Generate Template** button — no hand‑writing HTML.

### 🔄 Independent connection
- **Separate connection from your main chat**: Tracker generation runs through its own connection profile and completion preset, so it never switches or interrupts the connection you use for the actual roleplay.
- **Use a cheaper model for tracking**: Because it's independent, you can point the tracker at an inexpensive model while keeping your premium model for the main chat.

### 🪟 Tracker Interface window
Open it from the magic‑wand (Extensions) menu → **Tracker**, or from the **Show Message Tracker** button on any message (the `</>` icon in the message's button row).

The window lets you:
- **Enable/Disable** the whole extension globally via the toggle in the header.
- **View** the tracker for the selected message.
- **Edit** the tracker fields inline.
- **Raw** edit: the whole tracker as JSON/YAML text, for cut, paste and bulk changes.
- **Regenerate** the tracker (with a dropdown to choose *No Static Fields*, *All Fields*, or *Static Only*).
- **Delete** the tracker from the message.

## 🎮 How to Use

### 1. Set up fields
1. Open SillyTavern Settings → **Extensions** → **Tracker Enhanced** drawer.
2. Click **Prompt Maker** to open the field editor.
3. **Add fields** with "Add Field" and configure each one's name, type, and presence.
4. **Reorder** fields by dragging the hamburger handle (☰).

### 2. Generate a template
1. After defining your fields, click **Generate Template** (in the Preset Settings section).
2. An HTML template is generated and applied automatically.
3. Adjust the generated **Message Tracker HTML** if you want a custom look.

### 3. Pick a connection & preset
The tracker uses an **🔒 Independent Connection Profile** and an optional **🎯 Dedicated Completion Preset**, both set in the extension drawer. The original tracker forced a matching connection profile and completion preset; here they are unlinked for flexibility, with compatibility hints on the preset dropdown:
- **✅** — Compatible: the preset matches your connection profile's API. Recommended.
- **⚠️ (May have compatibility issues)** — the preset may work but could have parameter conflicts. Use with caution.
- **❌ (Likely incompatible - different API)** — the preset is for a different API and may cause errors. Not recommended.

*You can still select any preset, but ✅ ones give the most reliable results.*

## ⌨️ Slash Commands

| Command | Aliases | Description |
|---------|---------|-------------|
| `/generate-tracker-enhanced` | `/gen-tracker-enhanced` | Generate a tracker for a message (`message=`, `include=`). Defaults to the last non‑system message. |
| `/get-tracker-enhanced` | — | Retrieve the tracker JSON for a message (`message=`). |
| `/save-tracker-enhanced` | — | Save a tracker to a message (`message=`, `tracker=`). |
| `/remove-tracker-enhanced` | `/delete-tracker-enhanced` | Remove the tracker from a message (`message=`). |
| `/tracker-enhanced-override` | — | Override the tracker used for the next generation (`tracker=`). |
| `/tracker-enhanced-state` | `/toggle-tracker-enhanced` | Get or set the extension's enabled state (`enabled=true|false`). |

## 📚 Migration from the Original

Use either the original tracker or this enhanced version — not both at once. Their settings and message data are separate, so running both will produce duplicate trackers and confusion.

## 🛠️ Troubleshooting

- **Token cost too high**:
   - You don't need an expensive model (Gemini, Claude, etc.) for the tracker. Keep those for the main connection and use a cheap model (e.g. DeepSeek) for tracking.
   - The default **Number of Recent Messages to Include** is **5**, which costs roughly 9k tokens per generation in typical use — it scales with how long your messages are. Lower it if that's too much.
   - At the default, ~100 messages costs about 1M tokens; on DeepSeek that's roughly $0.30.
- **Preset compatibility warnings**: Prefer presets marked ✅, or create a new preset tuned to your connection profile.
- **Template errors**: Use **Generate Template** to produce properly formatted HTML.
- **Connection issues**: The tracker uses an independent connection, so it shouldn't interfere with your main chat. If generation fails, check the dedicated connection profile and preset first.
- **Something else breaks**: Most often it's the connection profile. Try a clean profile with no extra prompts before reporting a bug.

## 📜 Credits

This extension has passed through several hands:

- **Original Tracker** by **kaldigo** — https://github.com/kaldigo/SillyTavern-Tracker
- **Tracker Enhanced** fork by **harrywenjie** — https://github.com/harrywenjie/SillyTavern-Tracker-Enhanced
- **Current maintainer**: this repository — https://github.com/luisbrandao/SillyTavern-Tracker

Built for **SillyTavern** — https://github.com/SillyTavern/SillyTavern
