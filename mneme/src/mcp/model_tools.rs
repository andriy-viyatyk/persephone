//! `model_update` and `status.model`: the one background download and what is told about it.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::error::{MnemeError, Result};
use crate::model::{self, ModelStatus};

use super::{blocking, ServerState};

#[derive(Default)]
pub(super) struct ModelJob(Mutex<JobState>);

#[derive(Default)]
struct JobState {
    running: bool,
    /// Why the last download failed.
    error: Option<String>,
}

impl ModelJob {
    fn lock(&self) -> MutexGuard<'_, JobState> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl ServerState {
    /// Download and verify the configured embedding model in the background and answer with the
    /// status of that moment.
    ///
    /// If `requested_model` is Some but differs from the configured name, returns an error:
    /// using another model takes a config change and a restart.
    pub async fn model_update(
        self: &Arc<Self>,
        force: bool,
        requested_model: Option<String>,
    ) -> Result<ModelStatus> {
        if let Some(ref requested) = requested_model {
            let configured = self.model.name.as_deref().unwrap_or(model::DEFAULT_MODEL_NAME);
            if requested != configured {
                return Err(MnemeError::Config(
                    "only the configured model is accepted; to use another, set [model] in mneme.toml and restart Mneme"
                        .to_string(),
                ));
            }
        }
        let Some(store) = self.store_of_model.clone() else {
            return Err(model::target_entry(&self.model).err().unwrap_or_else(|| {
                MnemeError::Internal("model status unavailable".to_string())
            }));
        };

        // A fresh model is ~340 MB, far more than a request may take.
        let start = {
            let mut job = self.model_job.lock();
            let start = !job.running;
            if start {
                job.running = true;
                job.error = None;
            }
            start
        };
        if start {
            let st = Arc::clone(self);
            std::thread::spawn(move || {
                // A release build aborts on a panic; dev and test builds leave the job free.
                let result = catch_unwind(AssertUnwindSafe(|| store.provision(force)));
                let error = match result {
                    Ok(Ok(_)) => None,
                    Ok(Err(e)) => Some(e.to_string()),
                    Err(_) => Some("the download stopped unexpectedly".to_string()),
                };
                match &error {
                    None => {
                        st.embed.lazy().retry();
                        st.roots.request_pass_all();
                    }
                    Some(e) => tracing::warn!("model provision failed: {e}"),
                }
                let mut job = st.model_job.lock();
                job.error = error;
                job.running = false;
            });
        }

        let st = Arc::clone(self);
        blocking(move || {
            st.model_status()
                .ok_or_else(|| MnemeError::Internal("model status unavailable".to_string()))
        })
        .await
    }

    /// `None` when the manifest has no entry for the configured model.
    pub(super) fn model_status(&self) -> Option<ModelStatus> {
        let store = self.store_of_model.as_ref()?;
        let (in_flight, error) = {
            let job = self.model_job.lock();
            (job.running, job.error.clone())
        };
        let mut status = store.status();
        status.download = Some(store.download_status(in_flight, error));
        let (engine, engine_error) = self.embed.lazy().state(store.stamps().as_deref());
        status.engine = Some(engine);
        status.engine_error = engine_error;
        Some(status)
    }
}
