//! Values that are read from disk, with one time limit for all of them: a read that does not end
//! in time (a dead share) leaves the last known value.

use std::collections::{HashMap, HashSet};
use std::hash::Hash;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

pub(super) type Read<V> = Box<dyn FnOnce() -> V + Send>;

pub(super) struct LastKnown<K, V> {
    slots: Mutex<HashMap<K, Slot<V>>>,
    finished: Condvar,
}

/// A read is under way while `started > done`, so there is at most one per key.
struct Slot<V> {
    started: u64,
    done: u64,
    value: Option<V>,
}

impl<V> Slot<V> {
    fn idle(&self) -> bool {
        self.started == self.done
    }
}

impl<K, V> Default for LastKnown<K, V> {
    fn default() -> Self {
        Self { slots: Mutex::new(HashMap::new()), finished: Condvar::new() }
    }
}

impl<K, V> LastKnown<K, V>
where
    K: Hash + Eq + Clone + Send + 'static,
    V: Clone + Send + 'static,
{
    fn lock(&self) -> MutexGuard<'_, HashMap<K, Slot<V>>> {
        self.slots.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// One value per ask, in order: from a read that started after this call, else (when it is not
    /// done after `limit`) the last one known. Slots of keys that are not asked are dropped.
    pub(super) fn refresh(
        self: &Arc<Self>,
        asks: Vec<(K, Read<V>)>,
        limit: Duration,
    ) -> Vec<Option<V>> {
        let deadline = Instant::now() + limit;
        let mut slots = self.lock();
        let asked: HashSet<&K> = asks.iter().map(|(key, _)| key).collect();
        slots.retain(|key, slot| !slot.idle() || asked.contains(key));
        // The number of the read that each key waits for: the next one to start.
        let mut waiting: Vec<(K, u64, Option<Read<V>>)> = asks
            .into_iter()
            .map(|(key, read)| {
                let slot =
                    slots.entry(key.clone()).or_insert(Slot { started: 0, done: 0, value: None });
                let want = slot.started + 1;
                (key, want, Some(read))
            })
            .collect();
        loop {
            let mut open = false;
            for (key, want, read) in &mut waiting {
                let Some(slot) = slots.get_mut(key) else { continue };
                // Another call may have started that read already.
                if slot.idle() && slot.started < *want {
                    if let Some(read) = read.take() {
                        slot.started += 1;
                        self.start(key.clone(), read, slot);
                    }
                }
                open |= slot.done < *want;
            }
            let now = Instant::now();
            if !open || now >= deadline {
                break;
            }
            slots = self
                .finished
                .wait_timeout(slots, deadline - now)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        waiting.iter().map(|(key, ..)| slots.get(key).and_then(|s| s.value.clone())).collect()
    }

    fn start(self: &Arc<Self>, key: K, read: Read<V>, slot: &mut Slot<V>) {
        let this = Arc::clone(self);
        let spawned = std::thread::Builder::new().name("mneme-status".into()).spawn(move || {
            // A panic of a debug build must not leave the key busy for ever.
            let value = std::panic::catch_unwind(std::panic::AssertUnwindSafe(read)).ok();
            if let Some(slot) = this.lock().get_mut(&key) {
                slot.done = slot.started;
                if value.is_some() {
                    slot.value = value;
                }
            }
            this.finished.notify_all();
        });
        if let Err(e) = spawned {
            tracing::warn!("cannot start a status read: {e}");
            slot.done = slot.started;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;

    const LIMIT: Duration = Duration::from_millis(100);
    const LONG: Duration = Duration::from_secs(10);

    fn value(v: u32) -> Read<u32> {
        Box::new(move || v)
    }

    /// A read that ends when the sender is used or dropped.
    fn blocked(v: u32, runs: &Arc<AtomicUsize>) -> (mpsc::Sender<()>, Read<u32>) {
        let (go, wait) = mpsc::channel::<()>();
        let runs = Arc::clone(runs);
        let read = Box::new(move || {
            runs.fetch_add(1, Ordering::SeqCst);
            let _ = wait.recv_timeout(LONG);
            v
        });
        (go, read)
    }

    #[test]
    fn slow_read_returns_last_value_within_limit() {
        let known = Arc::new(LastKnown::default());
        assert_eq!(known.refresh(vec![(1, value(5))], LONG), [Some(5)]);
        let (_go, read) = blocked(6, &Arc::default());
        let started = Instant::now();
        assert_eq!(known.refresh(vec![(1, read), (2, value(7))], LIMIT), [Some(5), Some(7)]);
        assert!(started.elapsed() < LONG / 2);
    }

    #[test]
    fn one_read_per_key_under_way() {
        let known = Arc::new(LastKnown::default());
        let runs = Arc::default();
        let (go, first) = blocked(1, &runs);
        let (_go, second) = blocked(2, &runs);
        assert_eq!(known.refresh(vec![(1, first)], LIMIT), [None]);
        assert_eq!(known.refresh(vec![(1, second)], LIMIT), [None]);
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        drop(go);
    }

    #[test]
    fn value_is_from_a_read_after_the_call() {
        let known = Arc::new(LastKnown::default());
        let (go, first) = blocked(1, &Arc::default());
        assert_eq!(known.refresh(vec![(1, first)], LIMIT), [None]);
        let release = std::thread::spawn(move || {
            std::thread::sleep(LIMIT);
            drop(go);
        });
        assert_eq!(known.refresh(vec![(1, value(2))], LONG), [Some(2)]);
        release.join().unwrap();
    }
}
