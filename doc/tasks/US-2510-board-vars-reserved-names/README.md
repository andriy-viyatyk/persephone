# US-2510: Board variables with names that every object has

Found while planning US-2504 ([EPIC-264](../../epics/EPIC-264.md)). **Done** in the same epic, before its commit.

## Goal

A board can use any variable name and profile name, and none of them reaches the app's own objects.

## Background

`BoardEnvStore` (`src/renderer/api/board-vars/BoardEnvStore.ts`) indexes plain objects with the `name` and the `env` a board passes:

- `set(name, value, "__proto__")` finds `Object.prototype` at the profile level and writes the value on it: a board changes the base object of
  the Persephone window. `delete(name, "__proto__")` removes members from it.
- `set("__proto__", value)` loses the value. `get("toString")` is safe only because the value is not a string.

PLAT-B17 was the same pattern in `storage.get()` and is fixed in US-2504.

## Implementation plan

- [x] Every level of the store is an object without a prototype: `parseBoardVarsStore` builds them when the file is read and `bareLevel` creates
      new ones (`src/renderer/api/board-vars/types.ts`). `get`, `list`, `set` and `delete` are unchanged.
- [x] Existing files stay readable, also with an own `__proto__` key (`JSON.parse` creates one).
- [x] UI test "board variables treat names every object has as ordinary names" (`boards/bridge`), failed on the old code and passes now: a board sets, reads and deletes a variable in the profile `__proto__` and one named `toString`; afterwards `({}).<name>` in the
      window is still undefined.

## Acceptance criteria

- No board call can change `Object.prototype` in the renderer.
- Such names are stored, listed, read and deleted like any other.
