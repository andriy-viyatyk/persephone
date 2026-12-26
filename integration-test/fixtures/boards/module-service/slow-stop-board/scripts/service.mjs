import fs from "node:fs";
import path from "node:path";

persephone.service.onRequest(() => ({ pid: process.pid }));

// The marker says that the stop began; the promise never settles, so the process is killed after the timeout.
persephone.service.onShutdown(() => {
    fs.writeFileSync(path.join(process.env.PERSEPHONE_BOARD_ROOT, "shutdown.started"), "");
    return new Promise(() => {});
});
