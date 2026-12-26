---
title: "Browser video: fullscreen and cinema mode"
audience: both
summary: "Make a web video or element fullscreen, also on the TV or another display, or turn on cinema mode: fullscreen(), exitFullscreen(), moveToDisplay."
---

# Video and element fullscreen

Return to [Browser automation](./browser.md).

TV: `moveToDisplay('largest')`, then `pages[id].editor.fullscreen()`. Without a selector it chooses a
visible video across the main and descendant frames, preferring playing videos, then largest frame
area. `fullscreen(selector, { tabId? })` chooses the largest visible match in the main frame (an
iframe element may not fullscreen its player). `exitFullscreen({ tabId? })` is idempotent; both return
`{ fullscreen: boolean }` and leave host fullscreen unchanged. Calls require the active visible
registered tab; private pages require agent ownership. If iframe permissions block fullscreen, click
the player's own control. For another window, use `windows[i]`; `getDisplays()` gives zero-based
indexes, and `largest` / `smallest` compare DIP area while `other` is relative to that window.

For cinema mode on an attached video, click `div[title="Cinema Mode"]` when it appears over the
player.
