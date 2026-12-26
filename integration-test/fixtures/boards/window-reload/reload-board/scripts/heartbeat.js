const fs = require("node:fs");

const file = process.argv[2];
setInterval(() => fs.appendFileSync(file, "."), 100);
// A test that fails must not leave a process behind.
setTimeout(() => process.exit(0), 60000);
