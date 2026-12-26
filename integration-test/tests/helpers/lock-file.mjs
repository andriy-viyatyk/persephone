import { spawn } from "node:child_process";

/**
 * Hold `file` open from another process, as a virus scanner or a backup tool can (Windows).
 * `share` is what others may still do: "None" refuses everything, "Read" lets them read but not
 * delete or rename it. Resolves with the release function.
 */
export async function lockFile(file, share = "None") {
    const script = `$f=[IO.File]::Open('${file.replaceAll("'", "''")}','Open','Read','${share}'); 'locked'; [Console]::In.ReadLine(); $f.Close()`;
    const child = spawn("powershell.exe", ["-NoProfile", "-Command", script], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    let output = "";
    let errors = "";
    child.stderr.on("data", (chunk) => { errors += chunk; });
    await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code) => reject(new Error(`The lock process exited with ${code}: ${errors}`)));
        child.stdout.on("data", (chunk) => {
            output += chunk;
            if (output.includes("locked")) resolve();
        });
    });
    return async () => {
        child.stdin.end();
        await exited;
    };
}
