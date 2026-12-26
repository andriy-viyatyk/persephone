---
title: "Browser automation: frames and shadow DOM"
audience: both
summary: "Click or read inside an iframe with frame= selector steps, reach open shadow roots, understand frame refs and unread frames in a snapshot, and know what stays in the main frame."
---

# Frames and shadow DOM

Return to [Browser automation](./browser.md). Selector engines and chains are in
[Actions, selectors, and locator reads](./browser-automation.md).

## Frames in a snapshot

The content of a frame is indented below its `Iframe` line, also in nested frames:

```
- Iframe "Payment" [ref=e19]
  - button "Pay" [ref=e39]
- Iframe [ref=e23]
  - button "Pay" [ref=f1-e9]
```

A plain ref (`e39`) belongs to a frame of the page's own process. A prefix (`f1-e9`) marks a frame of
another process, usually a cross-site or sandboxed one; its number stays the same while the frame lives.
Pass both as usual: `click({ ref: "f1-e9" })`. A hidden frame is not in the snapshot.

A frame that was not read says why on its line, for example
`- Iframe [ref=e30] [content not shown: cross-origin frame]`.

A browser page reads all its frames. A board reads only the frames that its own document can read, so a
cross-origin or sandboxed frame is named and not entered, and a `frame=` step into it fails. `window.screen`
does not show a browser tab's content (use `pages[id].editor.snapshot()`); it can use a board-frame ref to
scope a snapshot or type into a field.

## The `frame=` step

A selector without `frame=` reads the main frame only. `frame=<step>` finds an `<iframe>`, and the steps
after it run inside that frame:

```js
const editor = pages[id].editor;
// One frame
await editor.type('frame=title="Payment" >> label=Coupon', "SAVE10");
// Nested frames: one frame= per level
await editor.click('frame=#checkout >> frame=#pay >> role=button[name="Pay"]');
// Repeated frames: nth= right after the step picks one (zero-based)
await editor.click("frame=iframe.ad >> nth=1 >> text=Close");
```

- The step is CSS or an engine (`frame=title="Payment"`, `frame=ref=e19`). Steps before it narrow the search
  for the iframe.
- Several matching frames without `nth=` are an error. A frame that is not there yet is waited for, like an
  element.
- `frame=` cannot be the last step. For the iframe element itself, leave `frame=` out.
- It also works in `waitFor`, `fillForm` fields, screenshot and drag targets, `within` of an object locator
  and `snapshot({ root })`.

## Shadow DOM

Every selector engine enters open shadow roots, never closed ones, and CSS combinators cross them
(`x-card button`). `css=` names the CSS engine in a string (`css=x-card button`).

`nth`, strictness and `query` use one order: a host, its light children, then its shadow content. A selector
can therefore match several elements where the light DOM holds one: scope it (`x-card >> button`) or pass
`{ nth }`.

A bare ref such as `"e39"` is read as CSS and finds nothing; the error says to pass `{ ref: "e39" }` (in a
chain, `ref=e39 >> …`). An action reports this at once.

## Main frame only

- `evaluate` and `waitForFunction` run in the main frame. Read a frame with a `frame=` selector
  (`innerText`, `count`, `query`).
- `waitFor({ text })` and `textGone` read the main frame, its open shadow roots included. In a frame, wait for
  a selector: `waitFor({ selector: "frame=#pay >> text=Paid" })`.
- A drag cannot go into or out of a cross-site frame.
