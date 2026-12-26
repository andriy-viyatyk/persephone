// Needs "execute": true in board-manifest.json: without it Persephone does not run this script.
// Backend script, started by persephone.executeNode() (see app.js) on Persephone's own Node runtime,
// so the user needs no Node install. Replace it with your own logic.
// Write diagnostics to stderr. Write the result to stdout on one line that starts with the
// @@RESULT@@ marker; the page reads it with getJson(/@@RESULT@@(.*)/).

console.error("hello.mjs: working");

const result = { messageKey: "starter.scriptResult", params: { version: process.versions.node } };

console.log("@@RESULT@@" + JSON.stringify(result));
