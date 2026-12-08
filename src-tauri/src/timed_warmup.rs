use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use chrono::{Datelike, Local, NaiveTime};
use serde::{Deserialize, Serialize};

use crate::api::usage::warmup_account_once;
use crate::auth::{get_account, get_config_dir};
use crate::types::WarmupSummary;

const CHECK_INTERVAL: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(45);
pub const FINISHED_EVENT: &str = "timed-warmup-finished";

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimedWarmupSettings {
    pub times: Vec<String>,
    pub account_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SettingsChange {
    AddTime { time: String },
    RemoveTime { time: String },
    SetAccount { account_id: String, enabled: bool },
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    settings: TimedWarmupSettings,
    last_fired: HashMap<String, String>,
}

impl State {
    fn claim(&mut self, day: &str, time: &str) -> Option<Vec<String>> {
        if self.settings.account_ids.is_empty()
            || !self.settings.times.iter().any(|scheduled| scheduled == time)
            || self.last_fired.get(time).is_some_and(|last| last == day)
        {
            return None;
        }
        self.last_fired.insert(time.to_owned(), day.to_owned());
        Some(self.settings.account_ids.clone())
    }

    fn apply(&mut self, change: SettingsChange) -> Result<()> {
        match change {
            SettingsChange::AddTime { time } => {
                self.settings.times.push(normalize_time(&time).context("Invalid scheduled time")?);
                self.settings.times.sort_unstable();
                self.settings.times.dedup();
            }
            SettingsChange::RemoveTime { time } => {
                self.settings.times.retain(|existing| existing != &time);
            }
            SettingsChange::SetAccount { account_id, enabled } => {
                self.settings.account_ids.retain(|id| id != &account_id);
                if enabled && !account_id.is_empty() {
                    self.settings.account_ids.push(account_id);
                }
            }
        }
        Ok(())
    }

    fn includes(&self, time: &str, account_id: &str) -> bool {
        self.settings.times.iter().any(|scheduled| scheduled == time)
            && self.settings.account_ids.iter().any(|id| id == account_id)
    }
}

fn normalize_time(time: &str) -> Option<String> {
    NaiveTime::parse_from_str(time, "%H:%M")
        .ok()
        .map(|time| time.format("%H:%M").to_string())
}

fn state_path() -> Result<PathBuf> {
    Ok(get_config_dir()?.join("timed-warmup.json"))
}

fn read_state(path: &Path) -> Result<Option<State>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(
            serde_json::from_slice(&bytes).context("Invalid timed warm-up settings")?,
        )),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err).context("Could not read timed warm-up settings"),
    }
}

fn write_state(path: &Path, state: &State) -> Result<()> {
    let temp = path.with_extension("tmp");
    fs::write(&temp, serde_json::to_vec_pretty(state)?)?;
    fs::rename(temp, path).context("Could not save timed warm-up settings")
}

fn with_state_lock<T>(edit: impl FnOnce(&Path) -> Result<T>) -> Result<T> {
    let path = state_path()?;
    fs::create_dir_all(path.parent().context("Missing settings directory")?)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path.with_extension("lock"))?;
    lock.lock().context("Could not lock timed warm-up settings")?;
    edit(&path)
}

pub fn initialize(
    mut previous: TimedWarmupSettings,
    last_fired: HashMap<String, String>,
) -> Result<TimedWarmupSettings> {
    with_state_lock(|path| {
        if let Some(state) = read_state(path)? {
            return Ok(state.settings);
        }
        previous.times = previous
            .times
            .iter()
            .filter_map(|time| normalize_time(time))
            .collect();
        previous.times.sort_unstable();
        previous.times.dedup();
        previous.account_ids.retain(|id| !id.is_empty());
        previous.account_ids.sort_unstable();
        previous.account_ids.dedup();
        let state = State {
            settings: previous,
            last_fired: last_fired.into_iter()
                .filter(|(time, _)| normalize_time(time).as_ref() == Some(time))
                .collect(),
        };
        write_state(path, &state)?;
        Ok(state.settings)
    })
}

pub fn change(change: SettingsChange) -> Result<TimedWarmupSettings> {
    with_state_lock(|path| {
        let mut state = read_state(path)?.unwrap_or_default();
        state.apply(change)?;
        write_state(path, &state)?;
        Ok(state.settings)
    })
}

fn claim_due(day: &str, time: &str) -> Result<Option<Vec<String>>> {
    with_state_lock(|path| {
        let Some(mut state) = read_state(path)? else {
            return Ok(None);
        };
        let Some(selected) = state.claim(day, time) else {
            return Ok(None);
        };
        write_state(path, &state)?;
        Ok(Some(selected))
    })
}

async fn warm_selected(time: &str, selected: Vec<String>) -> Result<WarmupSummary> {
    let mut summary = WarmupSummary {
        total_accounts: 0,
        warmed_accounts: 0,
        failed_account_ids: Vec::new(),
    };
    for account_id in selected {
        let Some(account) = get_account(&account_id)? else {
            continue;
        };
        // Honor accounts disabled or times removed while an earlier request was running.
        if !with_state_lock(|path| {
            Ok(read_state(path)?.is_some_and(|state| state.includes(time, &account_id)))
        })? {
            continue;
        }
        summary.total_accounts += 1;
        match tokio::time::timeout(REQUEST_TIMEOUT, warmup_account_once(&account)).await {
            Ok(Ok(())) => summary.warmed_accounts += 1,
            _ => summary.failed_account_ids.push(account_id),
        }
    }
    Ok(summary)
}

pub fn spawn_scheduler(report: impl Fn(WarmupSummary) + Send + Sync + 'static) {
    let report = Arc::new(report);
    std::thread::spawn(move || loop {
        let now = Local::now();
        // Dates from earlier builds used a zero-based month.
        let day = format!("{}-{}-{}", now.year(), now.month0(), now.day());
        let time = now.format("%H:%M").to_string();
        match claim_due(&day, &time) {
            Ok(Some(selected)) => {
                let report = Arc::clone(&report);
                tauri::async_runtime::spawn(async move {
                    match warm_selected(&time, selected).await {
                        Ok(summary) if summary.total_accounts > 0 => report(summary),
                        Ok(_) => {}
                        Err(err) => eprintln!("[TimedWarmup] {err:#}"),
                    }
                });
            }
            Ok(None) => {}
            Err(err) => eprintln!("[TimedWarmup] {err:#}"),
        }
        std::thread::sleep(CHECK_INTERVAL);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_slot_is_claimed_once_per_day_and_only_for_selected_accounts() {
        let mut state = State::default();
        state.apply(SettingsChange::AddTime { time: "7:01".to_owned() }).unwrap();
        assert_eq!(state.claim("2026-11-8", "07:01"), None);
        state.apply(SettingsChange::SetAccount { account_id: "selected".to_owned(), enabled: true }).unwrap();
        assert_eq!(state.claim("2026-11-8", "07:00"), None);
        assert_eq!(state.claim("2026-11-8", "07:01"), Some(vec!["selected".to_owned()]));
        assert_eq!(state.claim("2026-11-8", "07:01"), None);
        assert_eq!(state.claim("2026-11-9", "07:02"), None);
        assert_eq!(state.claim("2026-11-9", "07:01"), Some(vec!["selected".to_owned()]));
    }

    #[test]
    fn disabling_an_account_excludes_it_from_pending_and_future_slots() {
        let mut state = State::default();
        state.apply(SettingsChange::AddTime { time: "22:01".to_owned() }).unwrap();
        state.apply(SettingsChange::SetAccount { account_id: "private".to_owned(), enabled: true }).unwrap();
        assert!(state.includes("22:01", "private"));
        state.apply(SettingsChange::SetAccount { account_id: "private".to_owned(), enabled: false }).unwrap();
        assert!(!state.includes("22:01", "private"));
        assert_eq!(state.claim("2026-11-8", "22:01"), None);
    }
}
