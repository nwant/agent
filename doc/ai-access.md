# AI access

AI access lets an AI assistant on your computer read and change your keymaps and macros in Agent. Claude Code, Codex and Ollama (through the ollmcp client) are supported. The assistant connects to an MCP server (Model Context Protocol, the standard way AI assistants connect to tools) that runs inside Agent and listens only on this computer.

The assistant's changes become unsaved changes in Agent, like your own edits. They reach the keyboard when you click **Save to keyboard**, or when the assistant saves, if you allow that.

## Turn it on

1. Open **Settings** (bottom of the sidebar) and scroll to **AI access**.
2. Tick **Allow AI clients to read and change your keymaps and macros**.

AI access settings take effect at once. You don't need to click **Save to keyboard** for them.

The server listens on 127.0.0.1, port 53417 unless you change it. It keeps running while Agent is minimized to the system tray and stops when Agent quits.

## Connect an assistant

Choose your assistant under **AI access** and click the copy button in the corner of the box. The copy contains your access token, even while the eye button hides it on screen. Keep it out of the assistant's chat.

- **Claude Code:** run the copied `claude mcp add` command in a terminal, in the folder where you use Claude Code. To use it in every folder, add `--scope user` after `claude mcp add`. Then start a new Claude Code session.
- **Codex:** add the copied entry to `~/.codex/config.toml`, then restart Codex.
- **Ollama:** Ollama has no MCP client of its own, so use [ollmcp](https://github.com/jonigl/mcp-client-for-ollama). Save the copied JSON as `~/.config/ollmcp/mcp-servers/config.json`, then run `ollmcp -j ~/.config/ollmcp/mcp-servers/config.json`. Pick a model that can call tools.

To check the connection, ask the assistant to call `get_device_info`. It should report your keyboard model and firmware version.

## What the assistant can do

| Area | Tools |
| --- | --- |
| Keyboard | `get_device_info`, `get_unsaved_changes`, `save_to_keyboard` |
| Keymaps | `list_keymaps`, `get_layer`, `set_key_action`, `duplicate_keymap`, `rename_keymap`, `delete_keymap`, `set_default_keymap` |
| Macros | `list_macros`, `get_macro`, `create_macro`, `update_macro`, `rename_macro`, `delete_macro` |
| Smart macros | `get_reference_manual`, `get_macro_errors` |

- Agent refuses changes that would break the configuration. Examples: a key in a layer the keymap lacks, deleting a macro that keys still play, or deleting a keymap that other keys switch to.
- Agent checks smart-macro command names against the reference manual for the keyboard's firmware. If Agent has no manual for that firmware, it skips the check and says so in its reply.
- After a save, the assistant can read the firmware's macro errors and `setStatus` output with `get_macro_errors`.

Passing Agent's checks means the configuration loads, not that it does what you want. Press the key to find out.

## Let the assistant save

By default, only your click on **Save to keyboard** saves. Tick **Let AI clients save to the keyboard** to let the assistant save with `save_to_keyboard`.

- **Agent does not check what the assistant saves.** A mistaken or manipulated assistant can save any key or macro. That includes macros that run on their own when the keyboard starts, such as `$onInit`, and macros that type commands into your computer.
- **A save includes every unsaved change,** your own too.
- Your assistant may ask you before it saves, depending on its own permission settings. Don't count on it.
- Agent shows a notice after each save by the assistant.
- To go back, open **Configuration** under **Device** and click **Restore** next to an earlier entry in **Configuration history**.

Regenerating the token or turning AI access off also turns this setting off.

## Automatic saves

Agent saves by itself after you pair a dongle, add newly paired Bluetooth devices or delete a host connection. While the assistant has unsaved changes, Agent skips that automatic save and asks you to save, so the assistant's changes reach the keyboard only through a save you or the assistant chose.

## Privacy and the access token

- The assistant can read every keymap and macro, text macros included. Don't keep passwords in macros while AI access is on.
- Each assistant stores the token in plain text: `~/.claude.json` for Claude Code, `~/.codex/config.toml` for Codex, and the ollmcp file you saved. Anyone who can read that file can read and change your keymaps and macros while Agent runs. If you let AI clients save, they can save too.
- **Regenerate token** disconnects every assistant. Copy the new command or entry and connect again.

## If something goes wrong

- **The assistant has no `uhk-agent` tools:** check that AI access is on and Agent is running, then start a new assistant session.
- **The assistant gets an authentication error:** the token was regenerated. Copy the command or entry again.
- **`save_to_keyboard` is refused:** the reply says why, for example that "Let AI clients save to the keyboard" is off, the keyboard is busy, or the firmware needs an update.
- **A save replies `failed` or `unknown`:** the keyboard may have been written anyway. Check the key, and restore an earlier configuration if needed.
