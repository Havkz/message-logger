# Message Logger

[![BetterDiscord plugin](https://img.shields.io/badge/BetterDiscord-plugin-2563eb?style=flat-square)](https://betterdiscord.app/)
[![GitHub release](https://img.shields.io/github/v/release/Havkz/message-logger?color=2563eb&style=flat-square)](https://github.com/Havkz/message-logger/releases/latest)

A BetterDiscord plugin that shows deleted messages and earlier edits directly in Discord’s DMs and server chats. The history is stored locally, not uploaded.

## Download and install

1. Open the [latest GitHub release](https://github.com/Havkz/message-logger/releases/latest) and download **`MessageLogger.plugin.js`** under **Assets**, or use the [direct download](https://github.com/Havkz/message-logger/releases/latest/download/MessageLogger.plugin.js). You do not need the source ZIP.
2. In Discord, go to **User Settings → BetterDiscord → Plugins → Open Plugins Folder** and place the file there.
3. Enable **Message Logger**. To update, replace the existing `MessageLogger.plugin.js` with the file from the new release.

## What it does

- Displays deleted messages in red and earlier edits in gray alongside the current message, using Discord’s existing chat layout where available.
- Right-click a red copy and choose **Nachricht löschen** to remove that message and its edit history from your local log only. If MessageUtilities is enabled and **Ctrl + left-click** is its active Delete Message binding, the same shortcut removes red copies or individual gray edit versions. You can also clear the whole log in plugin settings.
- Ignores edits to your own messages and leaves messages deleted from this client removed. Deletions by others can still be logged, including deletions of your messages. A deletion from another device on your own account is not reliably distinguishable from a deletion by somebody else.
- Restores supported images, video uploads, and GIF previews while the saved Discord media address still works. A slim red outline marks deleted media without tinting it. Clicking a restored image opens Discord’s media viewer when the native viewer is available. GIF previews follow Discord’s autoplay setting and respect reduced motion.

## Storage and compatibility

Up to 500 changes are saved in the client’s IndexedDB. There is no telemetry, separate service, or external runtime dependency. The plugin cannot retrieve messages it did not observe, and it does not archive media files. Only you see the restored copies on this client. Discord client updates can affect the internal rendering and event hooks the plugin uses. Plugin labels and dialogs are in German.

## Development

Run the syntax check and isolated event/storage tests with Node.js, without installing npm dependencies:

```sh
node --check MessageLogger.plugin.js
node logger.test.cjs
node --test deletion-origin.test.cjs shortcut.test.cjs
```

These tests use mocks, not a live Discord session. To check media rendering, serve the repository over local HTTP and open the [synthetic browser fixture](media-preview-check.html).

Inspired by [MessageLoggerV3](https://github.com/Ashesh3/MessageLoggerV3-BetterDiscord).
