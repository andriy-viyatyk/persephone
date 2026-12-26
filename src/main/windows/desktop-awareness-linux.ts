/**
 * Linux lock detection. Electron emits `lock-screen` / `unlock-screen` only on Windows and macOS, but on GNOME
 * the lock state is only visible by sampling (the caller's sample reads `getSystemIdleState()`), so it is polled.
 */

/** How often the lock state is sampled; a lock or unlock is reported at most this late. */
const LOCK_POLL_INTERVAL_MS = 2000;

/** Calls `onChange` with the sampled lock state; returns the function that stops sampling. */
export function watchLinuxSessionLock(sample: () => boolean, onChange: (locked: boolean) => void): () => void {
    const timer = setInterval(() => onChange(sample()), LOCK_POLL_INTERVAL_MS);
    timer.unref();
    return () => clearInterval(timer);
}
