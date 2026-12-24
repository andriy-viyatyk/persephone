//! The indexing worker of a root: at most one thread per root, which everything else only asks.
//!
//! A **pass** scans the root and writes the document rows (text search is current then), then embeds
//! what has no vectors, one batch at a time. Between batches it takes the requests that arrived:
//! it scans again and goes on embedding. To stay fair, it embeds at least as long as the last scan
//! took (at most [`MAX_RESCAN_WAIT`]) before it scans again.
//!
//! The thread ends only inside `begin_pass`, under the state lock, when nothing is asked, so no
//! request falls between two steps and an idle root has no thread.
//!
//! The job lock is a leaf: no other lock is taken and no disk work or embedding is done while it is
//! held (the thread spawn is the one call).

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use tokio_util::sync::CancellationToken;

use crate::error::{MnemeError, Result};
use crate::roots::Root;

use super::{scan, ReconcileStats, Scan};

/// Chunks in one embed job.
const PASSAGE_BATCH: usize = 8;
/// Documents in a row that must fail for the engine to be the cause.
const ENGINE_FAILURES: usize = 5;
/// How often a waiter looks for progress and at its token.
const WAIT_TICK: Duration = Duration::from_millis(200);
/// Most embedding time before a waiting scan.
const MAX_RESCAN_WAIT: Duration = Duration::from_secs(10);

/// Coarse phase of a pass, surfaced in `status`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Phase {
    #[default]
    Idle,
    Scanning,
    Embedding,
    Done,
    Cancelled,
    Error,
}

impl Phase {
    /// Lowercase label for the `status` DTO.
    pub fn as_str(self) -> &'static str {
        match self {
            Phase::Idle => "idle",
            Phase::Scanning => "scanning",
            Phase::Embedding => "embedding",
            Phase::Done => "done",
            Phase::Cancelled => "cancelled",
            Phase::Error => "error",
        }
    }
}

/// A progress snapshot. During `Scanning`, `processed`/`total` count files walked; during
/// `Embedding`, documents embedded.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReindexProgress {
    pub phase: Phase,
    pub processed: usize,
    pub total: usize,
    /// Files and folders that the last scan could not index or read, and documents that have no
    /// vectors because they failed.
    pub errors: usize,
    /// The last such problem, or why a pass failed.
    pub error: Option<String>,
}

#[derive(Default)]
pub(crate) struct IndexJob {
    state: Mutex<JobState>,
    /// `running` became false.
    idle: Condvar,
}

#[derive(Default)]
struct JobState {
    /// The thread exists.
    running: bool,
    /// A scan was asked without a waiter.
    background: bool,
    /// The running pass took such a request and has not scanned yet.
    owes_scan: bool,
    /// Served by the running pass.
    current: Vec<Waiter>,
    /// Served by the next scan.
    next: Vec<Waiter>,
    last_waiter: u64,
    /// Documents to embed first, not yet taken by a pass.
    first: HashSet<String>,
    /// Of the running pass.
    token: CancellationToken,
    /// Documents not to embed again.
    failed: HashMap<String, Failure>,
    /// Failures in a row of the running pass, not yet in `failed`: the engine may be the cause.
    suspects: Vec<(String, Failure)>,
    /// The document that failed last.
    last_failed: String,
    /// Of the last snapshot; `errors` and `error` are filled in when it is read.
    progress: Option<ReindexProgress>,
    /// Of the last complete scan.
    scan_errors: usize,
    scan_error: Option<String>,
    scanned: (usize, usize),
    /// Why a pass failed, until a scan completes.
    pass_error: Option<String>,
    /// A pass with problems is asked again then.
    retry_at: Option<Instant>,
    /// Zero: no problem yet.
    retry_delay: Duration,
}

struct Waiter {
    id: u64,
    /// Has the counts of a scan.
    scanned: bool,
    stats: ReconcileStats,
    /// Room for the one answer.
    reply: crossbeam_channel::Sender<Result<ReconcileStats>>,
}

impl Waiter {
    fn answer(self, result: Result<ReconcileStats>) {
        let _ = self.reply.send(result);
    }
}

struct Failure {
    /// `documents.content_hash` at the failure.
    hash: String,
    reason: String,
}

/// What `begin_pass` took from the requests.
struct PassStart {
    token: CancellationToken,
    /// False: only the documents in `first` are asked for.
    scan: bool,
    first: HashSet<String>,
}

impl JobState {
    fn scan_wanted(&self) -> bool {
        self.background || !self.next.is_empty()
    }

    /// Is there a pass to run?
    fn wanted(&self) -> bool {
        self.scan_wanted() || !self.first.is_empty()
    }

    fn snapshot(&self) -> Option<ReindexProgress> {
        let mut progress = self.progress.clone()?;
        progress.errors = self.scan_errors + self.failed.len() + self.suspects.len();
        let failure = self
            .suspects
            .iter()
            .map(|(rel, failure)| (rel, failure))
            .chain(&self.failed)
            .max_by_key(|(rel, _)| **rel == self.last_failed)
            .map(|(rel, failure)| format!("{rel}: {}", failure.reason));
        progress.error = self.pass_error.clone().or(failure).or_else(|| self.scan_error.clone());
        Some(progress)
    }

    fn set_phase(&mut self, phase: Phase) {
        self.progress.get_or_insert_with(Default::default).phase = phase;
    }

    fn set_progress(&mut self, phase: Phase, processed: usize, total: usize) {
        self.progress = Some(ReindexProgress { phase, processed, total, ..Default::default() });
    }

    /// The waiting callers join the running pass. A `reindex` asks to try failed documents again.
    fn admit_waiters(&mut self) {
        if self.next.is_empty() {
            return;
        }
        self.failed.clear();
        self.suspects.clear();
        let mut next = std::mem::take(&mut self.next);
        self.current.append(&mut next);
    }

    fn answer_all(&mut self, error: impl Fn() -> MnemeError) {
        for waiter in self.current.drain(..).chain(self.next.drain(..)) {
            waiter.answer(Err(error()));
        }
    }

    fn plan_retry(&mut self, now: Instant, first: Duration) {
        if self.retry_at.is_none() {
            self.retry_at = Some(now + self.retry_delay.max(first));
        }
    }

    fn clear_retry(&mut self) {
        self.retry_at = None;
        self.retry_delay = Duration::ZERO;
    }

    /// True once when the planned retry is due; the next one waits twice as long.
    fn retry_due(&mut self, now: Instant, first: Duration, max: Duration) -> bool {
        if self.retry_at.is_none_or(|at| at > now) {
            return false;
        }
        self.retry_at = None;
        self.retry_delay = (self.retry_delay.max(first) * 2).min(max);
        true
    }
}

impl IndexJob {
    fn lock(&self) -> MutexGuard<'_, JobState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The state for the running pass; `None` once that pass is cancelled, so that it writes nothing.
    fn pass_state(&self, token: &CancellationToken) -> Option<MutexGuard<'_, JobState>> {
        let state = self.lock();
        (!token.is_cancelled()).then_some(state)
    }

    /// Ask for a scan that nobody waits for.
    pub(crate) fn request(&self, root: &Arc<Root>) {
        let mut state = self.lock();
        if root.cancel.is_cancelled() {
            return;
        }
        state.background = true;
        self.start_if_idle(&mut state, root);
    }

    /// Embed this document before others. Asks for no scan.
    pub(crate) fn embed_first(&self, root: &Arc<Root>, rel: &str) {
        let mut state = self.lock();
        if root.cancel.is_cancelled() {
            return;
        }
        state.first.insert(rel.to_string());
        self.start_if_idle(&mut state, root);
    }

    /// The filters changed: the running pass is cancelled and its waiters move to a new one.
    pub(crate) fn restart(&self, root: &Arc<Root>) {
        let mut state = self.lock();
        if root.cancel.is_cancelled() {
            return;
        }
        state.background = true;
        if !state.running {
            return self.start_if_idle(&mut state, root);
        }
        let mut moved = std::mem::take(&mut state.current);
        for waiter in &mut moved {
            waiter.scanned = false;
            waiter.stats = ReconcileStats::default();
        }
        moved.append(&mut state.next);
        state.next = moved;
        state.owes_scan = false;
        state.token.cancel();
    }

    /// Ask for a pass and wait until it has scanned and embedded. A cancelled `cancel` leaves at
    /// once with what is counted so far. `on_progress` runs on the calling thread.
    pub(crate) fn request_and_wait(
        &self,
        root: &Arc<Root>,
        cancel: CancellationToken,
        mut on_progress: impl FnMut(&ReindexProgress),
    ) -> Result<ReconcileStats> {
        if cancel.is_cancelled() {
            let snapshot = {
                let mut state = self.lock();
                if !state.running {
                    state.set_phase(Phase::Cancelled);
                }
                state.snapshot()
            };
            if let Some(snapshot) = snapshot {
                on_progress(&snapshot);
            }
            return Ok(ReconcileStats::default());
        }

        let (reply, answer) = crossbeam_channel::bounded(1);
        let id = {
            let mut state = self.lock();
            if root.cancel.is_cancelled() {
                return Err(root.unavailable("root removed"));
            }
            state.last_waiter += 1;
            let id = state.last_waiter;
            state.next.push(Waiter { id, scanned: false, stats: ReconcileStats::default(), reply });
            self.start_if_idle(&mut state, root);
            id
        };

        let mut last = None;
        loop {
            match answer.recv_timeout(WAIT_TICK) {
                Ok(result) => {
                    if let Some(snapshot) = self.progress() {
                        on_progress(&snapshot);
                    }
                    return result;
                }
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
                Err(crossbeam_channel::RecvTimeoutError::Disconnected) => {
                    return Err(MnemeError::Internal("indexing stopped".into()))
                }
            }
            if cancel.is_cancelled() {
                // Not found: the answer is in the channel.
                if let Some(stats) = self.leave(id) {
                    let mut snapshot = self.progress().unwrap_or_default();
                    snapshot.phase = Phase::Cancelled;
                    on_progress(&snapshot);
                    return Ok(stats);
                }
            }
            let now = self.progress();
            if now != last {
                if let Some(snapshot) = &now {
                    on_progress(snapshot);
                }
                last = now;
            }
        }
    }

    /// Take a waiter out. The pass stops with its last one.
    fn leave(&self, id: u64) -> Option<ReconcileStats> {
        let mut state = self.lock();
        if let Some(i) = state.next.iter().position(|w| w.id == id) {
            return Some(state.next.remove(i).stats);
        }
        let i = state.current.iter().position(|w| w.id == id)?;
        let stats = state.current.remove(i).stats;
        if state.current.is_empty() {
            // A request that this pass has not scanned for is asked again.
            if std::mem::take(&mut state.owes_scan) {
                state.background = true;
            }
            state.token.cancel();
            state.set_phase(Phase::Cancelled);
        }
        Some(stats)
    }

    /// The root is lost, removed or shut down: drop every request and cancel the pass. Does not
    /// wait; see [`Self::wait_idle`].
    pub(crate) fn stop(&self, name: &str, reason: &str) {
        let mut state = self.lock();
        state.background = false;
        state.owes_scan = false;
        state.retry_at = None;
        state.first.clear();
        state.answer_all(|| MnemeError::RootUnavailable {
            name: name.to_string(),
            reason: reason.to_string(),
        });
        state.token.cancel();
        if state.running {
            state.set_phase(Phase::Cancelled);
        }
    }

    /// Wait at most `limit` for the thread to end, so that the index can be closed. False when it
    /// did not.
    pub(crate) fn wait_idle(&self, limit: Duration) -> bool {
        let (_state, timeout) = self
            .idle
            .wait_timeout_while(self.lock(), limit, |state| state.running)
            .unwrap_or_else(PoisonError::into_inner);
        !timeout.timed_out()
    }

    /// True once when a pass with problems is to be asked again (the delays double up to `max`).
    pub(crate) fn retry_due(&self, now: Instant, first: Duration, max: Duration) -> bool {
        self.lock().retry_due(now, first, max)
    }

    pub(crate) fn progress(&self) -> Option<ReindexProgress> {
        self.lock().snapshot()
    }

    fn start_if_idle(&self, state: &mut JobState, root: &Arc<Root>) {
        if state.running {
            return;
        }
        state.running = true;
        let worker = Arc::clone(root);
        let spawned = std::thread::Builder::new()
            .name(format!("mneme-index-{}", root.name()))
            .spawn(move || run(worker));
        if let Err(e) = spawned {
            tracing::warn!(root = %root.name(), "cannot start the indexing thread: {e}");
            state.running = false;
            state.background = false;
            let reason = format!("cannot start the indexing thread: {e}");
            state.answer_all(|| MnemeError::Internal(reason.clone()));
            state.pass_error = Some(reason);
            state.set_phase(Phase::Error);
        }
    }

    /// The next pass, taking everything that asks for one. `None` ends the thread.
    fn begin_pass(&self, root_cancel: &CancellationToken) -> Option<PassStart> {
        let mut state = self.lock();
        if !state.wanted() {
            state.running = false;
            self.idle.notify_all();
            return None;
        }
        state.token = root_cancel.child_token();
        let scan = state.scan_wanted();
        if scan {
            // The walk comes before the first report of the scan: do not show the last pass until then.
            state.set_progress(Phase::Scanning, 0, 0);
        }
        state.admit_waiters();
        state.owes_scan = std::mem::take(&mut state.background);
        state.suspects.clear();
        Some(PassStart {
            token: state.token.clone(),
            scan,
            first: std::mem::take(&mut state.first),
        })
    }

    fn scan_progress(&self, token: &CancellationToken, progress: ReindexProgress) {
        if let Some(mut state) = self.pass_state(token) {
            state.progress = Some(progress);
        }
    }

    fn scan_done(&self, token: &CancellationToken, done: &Scan) {
        let Some(mut state) = self.pass_state(token) else { return };
        for waiter in state.current.iter_mut().filter(|w| !w.scanned) {
            waiter.scanned = true;
            let stats = &mut waiter.stats;
            stats.scanned += done.stats.scanned;
            stats.indexed += done.stats.indexed;
            stats.refreshed += done.stats.refreshed;
            stats.skipped += done.stats.skipped;
            stats.deleted += done.stats.deleted;
            stats.errors += done.stats.errors;
        }
        state.owes_scan = false;
        state.scanned = (done.stats.scanned, done.total);
        state.scan_errors = done.stats.errors;
        state.scan_error = done.error.clone();
        state.pass_error = None;
    }

    /// Take the requests that arrived during the pass. True when it has to scan again.
    fn take_requests(&self, token: &CancellationToken) -> bool {
        let Some(mut state) = self.pass_state(token) else { return false };
        if !state.scan_wanted() {
            return false;
        }
        state.admit_waiters();
        state.owes_scan |= std::mem::take(&mut state.background);
        true
    }

    fn take_first(&self, token: &CancellationToken) -> HashSet<String> {
        self.pass_state(token).map(|mut s| std::mem::take(&mut s.first)).unwrap_or_default()
    }

    /// The documents to embed: those without vectors that did not fail, `first` ones in front.
    /// Without a scan (`all` false) only those in `first`.
    fn queue(
        &self,
        docs: Vec<(String, String)>,
        first: &HashSet<String>,
        all: bool,
    ) -> VecDeque<(String, String)> {
        let mut state = self.lock();
        // A failure counts while the document is still the one that failed.
        let hashes: HashMap<&str, &str> = docs.iter().map(|(r, h)| (r.as_str(), h.as_str())).collect();
        state.failed.retain(|rel, f| hashes.get(rel.as_str()) == Some(&f.hash.as_str()));
        let mut queue: Vec<(String, String)> = docs
            .into_iter()
            .filter(|(rel, _)| {
                (all || first.contains(rel))
                    && !state.failed.contains_key(rel)
                    && !state.suspects.iter().any(|(suspect, _)| suspect == rel)
            })
            .collect();
        queue.sort_by_key(|(rel, _)| !first.contains(rel));
        queue.into()
    }

    fn doc_done(&self, token: &CancellationToken) {
        let Some(mut state) = self.pass_state(token) else { return };
        for waiter in state.current.iter_mut().filter(|w| w.scanned) {
            waiter.stats.vectorized += 1;
        }
    }

    /// One document failed. An error ends the pass: too many in a row are the engine's fault.
    fn doc_failed(&self, token: &CancellationToken, rel: String, hash: String, reason: String) -> Result<()> {
        let Some(mut state) = self.pass_state(token) else { return Ok(()) };
        tracing::warn!(file = %rel, "embedding failed: {reason}");
        for waiter in state.current.iter_mut().filter(|w| w.scanned) {
            waiter.stats.errors += 1;
        }
        state.last_failed = rel.clone();
        state.suspects.push((rel, Failure { hash, reason: reason.clone() }));
        if state.suspects.len() >= ENGINE_FAILURES {
            return Err(MnemeError::Embed(format!("five documents in a row failed: {reason}")));
        }
        Ok(())
    }

    /// The engine works, so the failures in a row were their documents' fault.
    fn commit_suspects(&self, token: &CancellationToken) {
        let Some(mut state) = self.pass_state(token) else { return };
        let suspects = std::mem::take(&mut state.suspects);
        state.failed.extend(suspects);
    }

    /// The pass is complete: answer its waiters.
    fn finish(&self, token: &CancellationToken, scanned: bool, retry_first: Duration) {
        let Some(mut state) = self.pass_state(token) else { return };
        // A pass without a scan leaves the retry as it is.
        if scanned {
            if state.scan_errors > 0 {
                state.plan_retry(Instant::now(), retry_first);
            } else {
                state.clear_retry();
            }
        }
        let (processed, total) = state.scanned;
        state.set_progress(Phase::Done, processed, total);
        state.owes_scan = false;
        for mut waiter in std::mem::take(&mut state.current) {
            let stats = std::mem::take(&mut waiter.stats);
            waiter.answer(Ok(stats));
        }
    }

    /// The root has no index: not a failed pass, as the root's thread asks again when it has one.
    fn not_ready(&self, token: &CancellationToken, error: &MnemeError) {
        let Some(mut state) = self.pass_state(token) else { return };
        state.owes_scan = false;
        state.set_phase(Phase::Idle);
        for waiter in std::mem::take(&mut state.current) {
            waiter.answer(Err(match error {
                MnemeError::RootUnavailable { name, reason } => {
                    MnemeError::RootUnavailable { name: name.clone(), reason: reason.clone() }
                }
                MnemeError::RootNoIndex { name, reason } => {
                    MnemeError::RootNoIndex { name: name.clone(), reason: reason.clone() }
                }
                other => MnemeError::Internal(other.to_string()),
            }));
        }
    }

    fn fail(&self, token: &CancellationToken, error: &MnemeError, retry_first: Duration) {
        let Some(mut state) = self.pass_state(token) else { return };
        for waiter in std::mem::take(&mut state.current) {
            waiter.answer(Err(MnemeError::Internal(format!("indexing failed: {error}"))));
        }
        state.owes_scan = false;
        state.suspects.clear();
        state.pass_error = Some(error.to_string());
        state.set_phase(Phase::Error);
        state.plan_retry(Instant::now(), retry_first);
    }
}

/// The thread of a root's job.
fn run(root: Arc<Root>) {
    let _guard = PanicGuard(&root);
    while let Some(start) = root.job.begin_pass(&root.cancel) {
        let token = start.token.clone();
        if let Err(e) = pass(&root, start) {
            tracing::warn!(root = %root.name(), "indexing failed: {e}");
            root.job.fail(&token, &e, root.ctx.timing.pass_retry);
        }
    }
}

/// A debug build unwinds a panic of the thread: leave the job ready for a new one.
struct PanicGuard<'a>(&'a Root);

impl Drop for PanicGuard<'_> {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            return;
        }
        let job = &self.0.job;
        let mut state = job.lock();
        state.running = false;
        state.background = false;
        state.owes_scan = false;
        state.answer_all(|| MnemeError::Internal("indexing stopped unexpectedly".into()));
        state.pass_error = Some("indexing stopped unexpectedly".into());
        state.set_phase(Phase::Error);
        job.idle.notify_all();
    }
}

fn pass(root: &Root, start: PassStart) -> Result<()> {
    let PassStart { token, scan: mut scanning, mut first } = start;
    let job = &root.job;
    let emb = &root.ctx.embed;
    let retry = root.ctx.timing.pass_retry;
    // Taken after the token exists: whoever takes the index away then cancels this pass. A local,
    // so the database is closed before the thread counts as idle.
    let index = match root.index() {
        Ok(index) => index,
        Err(e) => {
            job.not_ready(&token, &e);
            return Ok(());
        }
    };
    let mut took = Duration::ZERO;
    loop {
        if scanning {
            let started = Instant::now();
            // Every scan reads the filters again.
            let cfg = root.config();
            let mut report = |p| job.scan_progress(&token, p);
            let Some(done) = scan(&index, &cfg, &token, &mut report)? else { return Ok(()) };
            took = started.elapsed();
            job.scan_done(&token, &done);
        }
        if !emb.available() {
            job.finish(&token, scanning, retry);
            return Ok(());
        }
        first.extend(job.take_first(&token));
        let mut queue = job.queue(index.read(|db| db.docs_without_vectors())?, &first, scanning);
        let total = queue.len();
        if total > 0 {
            if let Some(mut state) = job.pass_state(&token) {
                state.set_progress(Phase::Embedding, 0, total);
            }
        }
        let (embedding, mut batches) = (Instant::now(), 0);
        loop {
            if token.is_cancelled() {
                return Ok(());
            }
            let Some((rel, hash)) = queue.front() else {
                job.commit_suspects(&token);
                job.finish(&token, scanning, retry);
                return Ok(());
            };
            // Fairness: at least one batch, and at least as long as the last scan took.
            if batches > 0
                && embedding.elapsed() >= took.min(MAX_RESCAN_WAIT)
                && job.take_requests(&token)
            {
                scanning = true;
                break;
            }
            let chunks = index.read(|db| db.chunks_without_vectors(rel, PASSAGE_BATCH))?;
            // Nothing left: the document went, or its vectors are there.
            let mut drop_front = chunks.is_empty();
            if !chunks.is_empty() {
                let texts: Vec<&str> = chunks.iter().map(|(_, text)| text.as_str()).collect();
                let failure = match emb.embed_passages(&texts, &token) {
                    Ok(Some(vectors)) if vectors.len() == chunks.len() => {
                        let items: Vec<(i64, String, Vec<f32>)> = chunks
                            .into_iter()
                            .zip(vectors)
                            .map(|((id, text), vector)| (id, text, vector))
                            .collect();
                        index.writer().write_chunk_vectors(&items)?;
                        job.commit_suspects(&token);
                        if index.read(|db| db.doc_has_vectors(rel))? {
                            job.doc_done(&token);
                            drop_front = true;
                        }
                        None
                    }
                    // No model, or cancelled (`finish` does nothing then).
                    Ok(None) => {
                        job.finish(&token, scanning, retry);
                        return Ok(());
                    }
                    Ok(Some(vectors)) => Some(format!(
                        "embedder returned {} vectors for {} chunks",
                        vectors.len(),
                        chunks.len()
                    )),
                    Err(MnemeError::Embed(reason)) => Some(reason),
                    Err(e) => Some(e.to_string()),
                };
                if let Some(reason) = failure {
                    job.doc_failed(&token, rel.clone(), hash.clone(), reason)?;
                    drop_front = true;
                }
                batches += 1;
            }
            if drop_front {
                queue.pop_front();
                if let Some(mut state) = job.pass_state(&token) {
                    state.set_progress(Phase::Embedding, total - queue.len(), total);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_waiter_clears_failures_and_the_last_snapshot() {
        let failure = || Failure { hash: "h".into(), reason: "bad".into() };
        let waiter = |id| Waiter {
            id,
            scanned: false,
            stats: ReconcileStats::default(),
            reply: crossbeam_channel::bounded(1).0,
        };
        let job = IndexJob::default();
        {
            let mut state = job.lock();
            state.set_progress(Phase::Done, 3, 3);
            state.failed.insert("a.md".into(), failure());
            state.next.push(waiter(1));
        }
        let start = job.begin_pass(&CancellationToken::new()).unwrap();
        assert!(start.scan);
        let snapshot = job.progress().unwrap();
        assert_eq!((snapshot.phase, snapshot.errors), (Phase::Scanning, 0));

        // The next one joins while a failure is on its way from `suspects` to `failed`.
        {
            let mut state = job.lock();
            state.suspects.push(("a.md".into(), failure()));
            state.next.push(waiter(2));
        }
        job.commit_suspects(&start.token);
        assert!(job.take_requests(&start.token));
        assert!(job.lock().failed.is_empty());
        assert_eq!(job.lock().current.len(), 2);
    }

    #[test]
    fn retry_delay_doubles_and_resets() {
        let (first, max) = (Duration::from_secs(30), Duration::from_secs(100));
        let mut state = JobState::default();
        let mut now = Instant::now();
        assert!(!state.retry_due(now, first, max), "nothing is planned");

        for seconds in [30, 60, 100, 100] {
            state.plan_retry(now, first);
            // Another pass with problems moves nothing.
            state.plan_retry(now + Duration::from_secs(1), first);
            now += Duration::from_secs(seconds);
            assert!(!state.retry_due(now - Duration::from_millis(1), first, max), "{seconds}");
            assert!(state.retry_due(now, first, max), "{seconds}");
            assert!(!state.retry_due(now, first, max), "once");
        }

        state.clear_retry();
        state.plan_retry(now, first);
        assert!(state.retry_due(now + first, first, max));
    }
}
