// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Pull-to-refresh wake: one `wake_up` per car at most every [`WAKE_MIN_GAP`], however many
//! screens pull at once. A pull while a wake is running waits for that wake's answer; a pull
//! within the gap after it started gets the same answer without calling Tesla again.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::watch;
use tokio::time::Instant;
use utoipa::ToSchema;

/// No second `wake_up` for the same car sooner than this after the previous one started.
pub(crate) const WAKE_MIN_GAP: Duration = Duration::from_secs(30);

/// How a wake ended.
#[derive(Serialize, ToSchema, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum WakeStatus {
    /// The car answers.
    Online,
    /// The car did not come online within the wait.
    AsleepTimeout,
    /// The wake could not be sent or Tesla refused it.
    Error,
}

impl WakeStatus {
    /// The wire word, also the audit outcome.
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Online => "online",
            Self::AsleepTimeout => "asleep_timeout",
            Self::Error => "error",
        }
    }
}

enum Slot {
    Running(watch::Receiver<Option<WakeStatus>>),
    Done {
        started: Instant,
        status: WakeStatus,
    },
}

/// Wakes in flight and the last answer, per vehicle id.
#[derive(Clone, Default)]
pub(crate) struct WakeBoard {
    slots: Arc<Mutex<HashMap<i64, Slot>>>,
}

impl WakeBoard {
    fn book(&self) -> MutexGuard<'_, HashMap<i64, Slot>> {
        self.slots.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Runs `wake` unless one is running (then waits for it) or one started less than
    /// [`WAKE_MIN_GAP`] ago (then answers with its result). The wake runs in its own task, so a
    /// caller that goes away does not cancel it for the others.
    pub(crate) async fn run<F>(&self, vehicle: i64, wake: F) -> WakeStatus
    where
        F: Future<Output = WakeStatus> + Send + 'static,
    {
        let mut result = {
            let mut book = self.book();
            match book.get(&vehicle) {
                Some(Slot::Running(rx)) => rx.clone(),
                Some(Slot::Done { started, status }) if started.elapsed() < WAKE_MIN_GAP => {
                    return *status;
                }
                _ => {
                    let (tx, rx) = watch::channel(None);
                    book.insert(vehicle, Slot::Running(rx.clone()));
                    let board = self.clone();
                    let started = Instant::now();
                    tokio::spawn(async move {
                        let status = tokio::spawn(wake).await.unwrap_or(WakeStatus::Error);
                        board.book().insert(vehicle, Slot::Done { started, status });
                        let _ = tx.send(Some(status));
                    });
                    rx
                }
            }
        };
        match result.wait_for(Option::is_some).await {
            Ok(status) => (*status).unwrap_or(WakeStatus::Error),
            Err(_) => WakeStatus::Error,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use super::{WAKE_MIN_GAP, WakeBoard, WakeStatus};

    #[test]
    fn the_status_words_are_the_wire_words() {
        for status in [
            WakeStatus::Online,
            WakeStatus::AsleepTimeout,
            WakeStatus::Error,
        ] {
            assert_eq!(serde_json::to_value(status).unwrap(), status.code());
        }
    }

    /// A wake that takes `secs`, counts itself and answers `status`.
    fn wake(
        calls: &Arc<AtomicUsize>,
        secs: u64,
        status: WakeStatus,
    ) -> impl Future<Output = WakeStatus> + Send + 'static + use<> {
        let calls = Arc::clone(calls);
        async move {
            calls.fetch_add(1, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_secs(secs)).await;
            status
        }
    }

    #[tokio::test(start_paused = true)]
    async fn pulls_at_the_same_time_share_one_wake() {
        let board = WakeBoard::default();
        let calls = Arc::new(AtomicUsize::new(0));
        let (a, b, c) = tokio::join!(
            board.run(1, wake(&calls, 8, WakeStatus::Online)),
            board.run(1, wake(&calls, 8, WakeStatus::Error)),
            board.run(1, wake(&calls, 8, WakeStatus::Error)),
        );
        assert_eq!([a, b, c], [WakeStatus::Online; 3]);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_pull_inside_the_gap_gets_the_last_answer_and_a_later_one_wakes_again() {
        let board = WakeBoard::default();
        let calls = Arc::new(AtomicUsize::new(0));
        assert_eq!(
            board.run(1, wake(&calls, 5, WakeStatus::Online)).await,
            WakeStatus::Online
        );
        tokio::time::sleep(Duration::from_secs(10)).await;
        assert_eq!(
            board.run(1, wake(&calls, 5, WakeStatus::Error)).await,
            WakeStatus::Online,
            "15 s after the start: no new wake_up"
        );
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        tokio::time::sleep(WAKE_MIN_GAP).await;
        assert_eq!(
            board
                .run(1, wake(&calls, 5, WakeStatus::AsleepTimeout))
                .await,
            WakeStatus::AsleepTimeout
        );
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_failure_is_not_retried_inside_the_gap() {
        let board = WakeBoard::default();
        let calls = Arc::new(AtomicUsize::new(0));
        assert_eq!(
            board.run(1, wake(&calls, 0, WakeStatus::Error)).await,
            WakeStatus::Error
        );
        assert_eq!(
            board.run(1, wake(&calls, 0, WakeStatus::Online)).await,
            WakeStatus::Error
        );
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn cars_do_not_share_a_gap() {
        let board = WakeBoard::default();
        let calls = Arc::new(AtomicUsize::new(0));
        let (a, b) = tokio::join!(
            board.run(1, wake(&calls, 1, WakeStatus::Online)),
            board.run(2, wake(&calls, 1, WakeStatus::AsleepTimeout)),
        );
        assert_eq!((a, b), (WakeStatus::Online, WakeStatus::AsleepTimeout));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_wake_that_panics_ends_as_an_error_and_does_not_block_the_car() {
        let board = WakeBoard::default();
        let boom = async { panic!("wake failed") };
        assert_eq!(board.run(1, boom).await, WakeStatus::Error);
        tokio::time::sleep(WAKE_MIN_GAP).await;
        let calls = Arc::new(AtomicUsize::new(0));
        assert_eq!(
            board.run(1, wake(&calls, 1, WakeStatus::Online)).await,
            WakeStatus::Online
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_caller_that_leaves_does_not_cancel_the_wake_for_the_others() {
        let board = WakeBoard::default();
        let calls = Arc::new(AtomicUsize::new(0));
        let first = tokio::spawn({
            let board = board.clone();
            let task = wake(&calls, 8, WakeStatus::Online);
            async move { board.run(1, task).await }
        });
        tokio::time::sleep(Duration::from_secs(1)).await;
        first.abort();
        assert_eq!(
            board.run(1, wake(&calls, 8, WakeStatus::Error)).await,
            WakeStatus::Online
        );
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }
}
