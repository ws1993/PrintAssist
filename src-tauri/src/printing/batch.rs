//! Batch print scheduler.
//!
//! The old path ran every item inside one blocking call, so a single stuck
//! Office COM `PrintOut` froze the whole queue with no progress and no way out.
//! This module separates *scheduling* from *executing one item*:
//!
//! - one item at a time, each on its own thread, collected with a timeout;
//! - a stuck item is reported and the batch pauses instead of hanging;
//! - the caller can pause, resume and cancel between items.
//!
//! A blocked COM call cannot be killed, so a timed-out worker thread is left to
//! finish on its own. The UI is the part that must stay responsive.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::contracts::{PrintBatchResult, PrintBatchResultItem, PrintQueueItemPayload};

/// How long one item may run before it counts as unresponsive.
pub const DEFAULT_ITEM_TIMEOUT: Duration = Duration::from_secs(180);

/// How often a waiting scheduler re-checks the pause/cancel flags.
const POLL_INTERVAL: Duration = Duration::from_millis(100);

/// Shared pause/cancel state for the batch currently running.
#[derive(Debug, Default)]
pub struct BatchControl {
    cancelled: AtomicBool,
    paused: AtomicBool,
}

impl BatchControl {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn pause(&self) {
        self.paused.store(true, Ordering::SeqCst);
    }

    pub fn resume(&self) {
        self.paused.store(false, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }
}

/// Progress notifications. The command layer forwards them to the UI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BatchEvent {
    Started {
        queue_item_id: String,
        completed: usize,
        total: usize,
    },
    Finished {
        queue_item_id: String,
        status: String,
        message: Option<String>,
        completed: usize,
        total: usize,
    },
    TimedOut {
        queue_item_id: String,
        timeout_secs: u64,
    },
    Paused,
    Resumed,
    Cancelled,
}

enum ItemOutcome {
    Done(Result<(), String>),
    TimedOut,
    Cancelled,
}

/// Run every item in order with a per-item timeout, pausing the batch when one
/// item stops responding.
///
/// `execute` is injected so tests can drive the scheduler without a printer.
pub fn drive_batch<F>(
    items: Vec<PrintQueueItemPayload>,
    control: Arc<BatchControl>,
    timeout: Duration,
    execute: F,
    mut on_event: impl FnMut(BatchEvent),
) -> PrintBatchResult
where
    F: Fn(PrintQueueItemPayload) -> Result<(), String> + Send + Sync + 'static,
{
    let total = items.len();
    let execute = Arc::new(execute);
    let mut results: Vec<PrintBatchResultItem> = Vec::with_capacity(total);
    let mut succeeded = 0_u32;
    let mut failed = 0_u32;
    let mut skipped = 0_u32;

    for item in items {
        if !wait_until_runnable(&control, &mut on_event) {
            // Cancelled while waiting.
            skipped += 1;
            results.push(batch_result_item(
                &item,
                "skipped",
                Some("已取消".to_string()),
            ));
            continue;
        }

        let completed_before = results.len();
        on_event(BatchEvent::Started {
            queue_item_id: item.queue_item_id.clone(),
            completed: completed_before,
            total,
        });

        let outcome = run_one(&item, &control, timeout, &execute);
        let (status, message) = match outcome {
            ItemOutcome::Done(Ok(())) => ("succeeded", None),
            ItemOutcome::Done(Err(error)) => ("failed", Some(error)),
            ItemOutcome::TimedOut => {
                control.pause();
                on_event(BatchEvent::Paused);
                on_event(BatchEvent::TimedOut {
                    queue_item_id: item.queue_item_id.clone(),
                    timeout_secs: timeout.as_secs(),
                });
                (
                    "failed",
                    Some(format!(
                        "单份打印超时（{} 秒无响应），已暂停整批；该文件可能仍在后台打印，重试前请先确认结果，避免重复打印",
                        timeout.as_secs()
                    )),
                )
            }
            // 进行中的那份无法中断，只能不再等它；它可能仍然打完。
            ItemOutcome::Cancelled => (
                "skipped",
                Some("已取消（该份可能仍会打印完成）".to_string()),
            ),
        };

        match status {
            "succeeded" => succeeded += 1,
            "skipped" => skipped += 1,
            _ => failed += 1,
        }

        results.push(batch_result_item(&item, status, message.clone()));
        on_event(BatchEvent::Finished {
            queue_item_id: item.queue_item_id.clone(),
            status: status.to_string(),
            message,
            completed: results.len(),
            total,
        });
    }

    if control.is_cancelled() {
        on_event(BatchEvent::Cancelled);
    }

    PrintBatchResult {
        succeeded,
        failed,
        skipped,
        results,
    }
}

/// Block while the batch is paused. Returns `false` when cancelled.
fn wait_until_runnable(control: &Arc<BatchControl>, on_event: &mut impl FnMut(BatchEvent)) -> bool {
    if control.is_cancelled() {
        return false;
    }
    if !control.is_paused() {
        return true;
    }

    on_event(BatchEvent::Paused);
    while control.is_paused() {
        if control.is_cancelled() {
            return false;
        }
        std::thread::sleep(POLL_INTERVAL);
    }
    on_event(BatchEvent::Resumed);
    !control.is_cancelled()
}

/// Execute one item on its own thread so the scheduler can stop waiting.
fn run_one<F>(
    item: &PrintQueueItemPayload,
    control: &Arc<BatchControl>,
    timeout: Duration,
    execute: &Arc<F>,
) -> ItemOutcome
where
    F: Fn(PrintQueueItemPayload) -> Result<(), String> + Send + Sync + 'static,
{
    let (sender, receiver) = mpsc::channel();
    let item_for_thread = item.clone();
    let execute_for_thread = Arc::clone(execute);
    // A stuck call cannot be interrupted; the thread finishes on its own and
    // its result is dropped because the receiver is gone.
    std::thread::spawn(move || {
        let _ = sender.send(execute_for_thread(item_for_thread));
    });

    let deadline = Instant::now() + timeout;
    loop {
        if control.is_cancelled() {
            return ItemOutcome::Cancelled;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return ItemOutcome::TimedOut;
        }
        match receiver.recv_timeout(remaining.min(POLL_INTERVAL)) {
            Ok(result) => return ItemOutcome::Done(result),
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => {
                return ItemOutcome::Done(Err("打印线程异常终止".to_string()))
            }
        }
    }
}

fn batch_result_item(
    item: &PrintQueueItemPayload,
    status: &str,
    message: Option<String>,
) -> PrintBatchResultItem {
    PrintBatchResultItem {
        queue_item_id: item.queue_item_id.clone(),
        path: item.path.clone(),
        file_name: item.file_name.clone(),
        status: status.to_string(),
        message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::ResolvedPrintSettingsPayload;

    fn payload(id: &str) -> PrintQueueItemPayload {
        PrintQueueItemPayload {
            queue_item_id: id.to_string(),
            path: format!("C:\\temp\\{id}.pdf"),
            file_name: format!("{id}.pdf"),
            settings: ResolvedPrintSettingsPayload {
                printer_name: "Test Printer".to_string(),
                color_mode: "mono".to_string(),
                sides_mode: "simplex".to_string(),
                flip_mode: "longEdge".to_string(),
                copies: 1,
                page_range_mode: "all".to_string(),
                page_range_expression: String::new(),
                paper_source: None,
                page_scale_mode: "fit".to_string(),
                excel_scale_mode: "original".to_string(),
                excel_orientation: "original".to_string(),
                ppt_layout: "slides".to_string(),
            },
            allow_association_fallback: true,
            password: None,
        }
    }

    fn statuses(result: &PrintBatchResult) -> Vec<String> {
        result
            .results
            .iter()
            .map(|item| item.status.clone())
            .collect()
    }

    #[test]
    fn dispatches_items_sequentially_and_aggregates() {
        let items = vec![payload("a"), payload("b"), payload("c")];
        let control = Arc::new(BatchControl::new());
        let result = drive_batch(
            items,
            control,
            Duration::from_secs(5),
            |_item| Ok(()),
            |_event| {},
        );

        assert_eq!(result.succeeded, 3);
        assert_eq!(result.failed, 0);
        assert_eq!(
            statuses(&result),
            vec!["succeeded", "succeeded", "succeeded"]
        );
    }

    #[test]
    fn records_item_failure_without_stopping_the_batch() {
        let items = vec![payload("a"), payload("b"), payload("c")];
        let control = Arc::new(BatchControl::new());
        let result = drive_batch(
            items,
            control,
            Duration::from_secs(5),
            |item| {
                if item.queue_item_id == "b" {
                    Err("驱动拒绝".to_string())
                } else {
                    Ok(())
                }
            },
            |_event| {},
        );

        assert_eq!(result.succeeded, 2);
        assert_eq!(result.failed, 1);
        assert_eq!(result.results[1].message.as_deref(), Some("驱动拒绝"));
    }

    #[test]
    fn times_out_single_item_and_pauses_batch() {
        let items = vec![payload("slow"), payload("next")];
        let control = Arc::new(BatchControl::new());
        let control_for_helper = Arc::clone(&control);
        let mut events = Vec::new();

        // The stuck item never returns; the helper resumes and cancels so the
        // paused batch can finish, mirroring a user pressing "停止打印".
        let helper = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(400));
            assert!(
                control_for_helper.is_paused(),
                "timeout must pause the batch"
            );
            control_for_helper.cancel();
        });

        let result = drive_batch(
            items,
            Arc::clone(&control),
            Duration::from_millis(150),
            |item| {
                if item.queue_item_id == "slow" {
                    std::thread::sleep(Duration::from_secs(3));
                }
                Ok(())
            },
            |event| events.push(event),
        );
        helper.join().expect("helper thread");

        assert_eq!(result.results[0].status, "failed");
        let timeout_message = result.results[0].message.as_deref().unwrap_or_default();
        assert!(timeout_message.contains("超时"));
        // 超时项仍记为 failed，会被「仅重试失败项」选中；文案必须提醒重复打印风险。
        assert!(timeout_message.contains("重复打印"));
        assert_eq!(result.results[1].status, "skipped");
        assert!(events
            .iter()
            .any(|event| matches!(event, BatchEvent::TimedOut { .. })));
    }

    #[test]
    fn cancel_marks_remaining_items_skipped() {
        let items = vec![payload("a"), payload("b"), payload("c")];
        let control = Arc::new(BatchControl::new());
        let control_for_exec = Arc::clone(&control);

        let result = drive_batch(
            items,
            control,
            Duration::from_secs(5),
            move |item| {
                // 第一份打完就取消，模拟用户在批次中途按「停止打印」。
                if item.queue_item_id == "a" {
                    control_for_exec.cancel();
                }
                Ok(())
            },
            |_event| {},
        );

        assert_eq!(result.results[0].status, "succeeded");
        assert_eq!(result.results[1].status, "skipped");
        assert_eq!(result.results[2].status, "skipped");
        assert_eq!(result.skipped, 2);
    }

    #[test]
    fn pause_blocks_next_item_until_resume() {
        let items = vec![payload("a"), payload("b")];
        let control = Arc::new(BatchControl::new());
        control.pause();
        let control_for_helper = Arc::clone(&control);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            control_for_helper.resume();
        });

        let started = std::time::Instant::now();
        let result = drive_batch(
            items,
            control,
            Duration::from_secs(5),
            |_item| Ok(()),
            |_event| {},
        );

        assert!(started.elapsed() >= Duration::from_millis(200));
        assert_eq!(result.succeeded, 2);
    }
}
