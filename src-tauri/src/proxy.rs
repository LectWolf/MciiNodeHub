use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use serde_yaml::Value as YamlValue;
use tauri::{AppHandle, Emitter};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use zip::ZipArchive;

use crate::api::{save_settings, AppState};
use crate::engine::{kill_pid, random_hex, stop_child, ENGINE_NOT_INSTALLED};

const WINTUN_URL: &str = "https://www.wintun.net/builds/wintun-0.14.1.zip";
const DEFAULT_PROBE_URL: &str = "https://www.gstatic.com/generate_204";
const TELEMETRY_INTERVAL_SECS: u64 = 4 * 60 * 60;
const BYPASS_LIST: &str = "localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;172.28.*;172.29.*;172.30.*;172.31.*;192.168.*;<local>";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveProxyNode {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveProxySource {
    pub id: String,
    pub version: i64,
    #[serde(default, deserialize_with = "deserialize_opt_id")]
    pub provider_id: Option<i64>,
    pub nodes: Vec<ActiveProxyNode>,
}

fn deserialize_opt_id<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val: Option<Value> = Option::deserialize(deserializer)?;
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => Ok(n.as_i64()),
        Some(Value::String(s)) => Ok(s.trim().parse::<i64>().ok()),
        _ => Ok(None),
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartProxyInput {
    pub yaml: String,
    pub title: String,
    #[serde(default)]
    pub sources: Vec<ActiveProxySource>,
    pub mode: Option<String>,
    pub system_proxy: Option<bool>,
    pub tun: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStatus {
    pub running: bool,
    pub mode: String,
    pub system_proxy: bool,
    pub tun_enabled: bool,
    pub tun_elevated: bool,
    pub mixed_port: u16,
    pub active_title: Option<String>,
    pub active_node: Option<String>,
    pub up_rate: u64,
    pub down_rate: u64,
    pub up_total: u64,
    pub down_total: u64,
    pub connections: usize,
    pub paused: bool,
    pub uptime_seconds: u64,
    pub telemetry_last_sent: Option<String>,
    pub telemetry_sent_count: u64,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyGroupItem {
    pub name: String,
    pub kind: String,
    pub now: Option<String>,
    pub all: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxiesSnapshot {
    pub groups: Vec<ProxyGroupItem>,
    pub delays: HashMap<String, Option<u64>>,
    pub kinds: HashMap<String, String>,
}

#[cfg(windows)]
#[derive(Clone, Default)]
struct SysProxyBackup {
    had_enable: bool,
    enable: u32,
    server: Option<String>,
    override_list: Option<String>,
}

struct RuntimeSession {
    child: Child,
    pid: Option<u32>,
    work_dir: PathBuf,
    controller: String,
    secret: String,
    raw_yaml: String,
    title: String,
    sources: Vec<ActiveProxySource>,
    mode: String,
    system_proxy: bool,
    tun_enabled: bool,
    mixed_port: u16,
    active_node: Option<String>,
    up_rate: u64,
    down_rate: u64,
    up_total: u64,
    down_total: u64,
    connections: usize,
    last_sample_at: Instant,
    started_at: Instant,
    telemetry_last_sent: Option<String>,
    telemetry_sent_count: u64,
    last_error: Option<String>,
    poll_task: Option<JoinHandle<()>>,
}

#[derive(Debug, Clone)]
struct PendingTelemetrySample {
    source_id: String,
    version: i64,
    provider_id: Option<i64>,
    node_id: String,
    delay: Option<i64>,
}

#[derive(Default)]
struct TelemetryBuffer {
    pending: HashMap<(String, i64, String), PendingTelemetrySample>,
    dirty: bool,
    last_uploaded_at: Option<Instant>,
    last_sent_ts: Option<String>,
    sent_count: u64,
}

impl TelemetryBuffer {
    fn record(&mut self, sources: &[ActiveProxySource], measured: &HashMap<String, Option<i64>>) -> usize {
        let mut recorded = 0usize;
        for src in sources {
            for node in &src.nodes {
                if let Some(maybe_delay) = measured.get(&node.name) {
                    let key = (src.id.clone(), src.version, node.id.clone());
                    self.pending.insert(
                        key,
                        PendingTelemetrySample {
                            source_id: src.id.clone(),
                            version: src.version,
                            provider_id: src.provider_id,
                            node_id: node.id.clone(),
                            delay: *maybe_delay,
                        },
                    );
                    self.dirty = true;
                    recorded += 1;
                }
            }
        }
        recorded
    }

    fn is_due(&self, force: bool, now: Instant) -> bool {
        if !self.dirty || self.pending.is_empty() {
            return false;
        }
        if force {
            return true;
        }
        match self.last_uploaded_at {
            None => true,
            Some(prev) => now.saturating_duration_since(prev) >= Duration::from_secs(TELEMETRY_INTERVAL_SECS),
        }
    }
}

pub struct ProxyManager {
    operation: Mutex<()>,
    session: Mutex<Option<RuntimeSession>>,
    paused: Mutex<Option<StartProxyInput>>,
    telemetry: Mutex<TelemetryBuffer>,
    ctrl_client: reqwest::Client,
    test_url: String,
    #[cfg(windows)]
    sys_backup: Mutex<Option<SysProxyBackup>>,
}

fn reserve_local_port(preferred: u16) -> Result<TcpListener, String> {
    TcpListener::bind(("127.0.0.1", preferred))
        .or_else(|error| if preferred == 0 { Err(error) } else { TcpListener::bind(("127.0.0.1", 0)) })
        .map_err(|error| format!("无法分配本机代理端口: {error}"))
}

fn local_port(listener: &TcpListener) -> Result<u16, String> {
    listener.local_addr().map(|address| address.port())
        .map_err(|error| format!("无法读取本机代理端口: {error}"))
}

#[cfg(test)]
mod port_tests {
    use super::{local_port, reserve_local_port};

    #[test]
    fn occupied_preferred_port_gets_a_distinct_listener() {
        let occupied = reserve_local_port(0).unwrap();
        let preferred = local_port(&occupied).unwrap();
        let fallback = reserve_local_port(preferred).unwrap();
        assert_ne!(local_port(&fallback).unwrap(), preferred);
    }
}

impl ProxyManager {
    pub fn new(test_url: Option<String>) -> Self {
        let ctrl_client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(6))
            .build()
            .unwrap_or_default();
        Self {
            operation: Mutex::new(()),
            session: Mutex::new(None),
            paused: Mutex::new(None),
            telemetry: Mutex::new(TelemetryBuffer::default()),
            ctrl_client,
            test_url: test_url.unwrap_or_else(|| DEFAULT_PROBE_URL.to_string()),
            #[cfg(windows)]
            sys_backup: Mutex::new(None),
        }
    }

    pub async fn status(&self, state: &AppState) -> ProxyStatus {
        let settings = state.settings.lock().await.clone();
        let (tel_last, tel_count) = {
            let tel = self.telemetry.lock().await;
            (tel.last_sent_ts.clone(), tel.sent_count)
        };
        let guard = self.session.lock().await;
        match guard.as_ref() {
            Some(rt) => ProxyStatus {
                running: true,
                mode: rt.mode.clone(),
                system_proxy: rt.system_proxy,
                tun_enabled: rt.tun_enabled,
                tun_elevated: is_elevated(),
                mixed_port: rt.mixed_port,
                active_title: Some(rt.title.clone()),
                active_node: rt.active_node.clone(),
                up_rate: rt.up_rate,
                down_rate: rt.down_rate,
                up_total: rt.up_total,
                down_total: rt.down_total,
                connections: rt.connections,
                paused: false,
                uptime_seconds: rt.started_at.elapsed().as_secs(),
                telemetry_last_sent: rt.telemetry_last_sent.clone().or(tel_last),
                telemetry_sent_count: rt.telemetry_sent_count.max(tel_count),
                last_error: rt.last_error.clone(),
            },
            None => ProxyStatus {
                running: false,
                mode: settings.outbound_mode,
                system_proxy: false,
                tun_enabled: false,
                tun_elevated: is_elevated(),
                mixed_port: settings.mixed_port,
                active_title: None,
                active_node: None,
                up_rate: 0,
                down_rate: 0,
                up_total: 0,
                down_total: 0,
                connections: 0,
                paused: self.paused.lock().await.is_some(),
                uptime_seconds: 0,
                telemetry_last_sent: tel_last,
                telemetry_sent_count: tel_count,
                last_error: None,
            },
        }
    }

    pub async fn start(
        &self,
        app: &AppHandle,
        state: &AppState,
        input: StartProxyInput,
    ) -> Result<ProxyStatus, String> {
        let _operation = self.operation.lock().await;
        self.start_locked(app,state,input).await
    }

    async fn start_locked(&self, app: &AppHandle, state: &AppState, input: StartProxyInput) -> Result<ProxyStatus, String> {
        if !state.engine.info().await.installed {
            return Err(ENGINE_NOT_INSTALLED.to_string());
        }
        let settings = state.settings.lock().await.clone();
        let mode = input
            .mode
            .as_deref()
            .filter(|m| matches!(*m, "rule" | "global" | "direct"))
            .map(ToString::to_string)
            .unwrap_or_else(|| settings.outbound_mode.clone());
        let tun_enabled = input.tun.unwrap_or(false);
        let system_proxy = input.system_proxy.unwrap_or(true);

        if tun_enabled && !is_elevated() {
            return Err("TUN_REQUIRES_ADMIN".to_string());
        }

        // Stop any active proxy session before launching new one.
        self.stop_internal().await;

        let mixed_socket = reserve_local_port(settings.mixed_port)?;
        let mixed_port = local_port(&mixed_socket)?;
        let control_socket = reserve_local_port(0)?;
        let ctrl_port = local_port(&control_socket)?;
        let work_dir = make_runtime_dir()?;
        if tun_enabled {
            if let Err(err) = ensure_wintun(state.engine.directory(), &work_dir).await {
                let _ = tokio::fs::remove_dir_all(&work_dir).await;
                return Err(err);
            }
        }
        let has_geoip = copy_geoip_assets(state.engine.directory(), &work_dir).await;

        let controller = format!("127.0.0.1:{ctrl_port}");
        let secret = random_hex(24);
        let rendered = build_runtime_yaml(
            &input.yaml,
            mixed_port,
            &controller,
            &secret,
            &mode,
            tun_enabled,
            has_geoip,
            &state.origin,
        )?;

        let cfg_path = work_dir.join("config.yaml");
        if let Err(e) = tokio::fs::write(&cfg_path, rendered).await {
            let _ = tokio::fs::remove_dir_all(&work_dir).await;
            return Err(format!("写入代理配置失败: {e}"));
        }

        let log_path = work_dir.join("mihomo.log");
        let stdout_cfg = std::fs::File::create(&log_path)
            .map(Stdio::from)
            .unwrap_or_else(|_| Stdio::null());
        let stderr_cfg = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map(Stdio::from)
            .unwrap_or_else(|_| Stdio::null());

        let mut cmd = Command::new(state.engine.binary_path());
        cmd.arg("-d")
            .arg(&work_dir)
            .arg("-f")
            .arg(&cfg_path)
            .stdin(Stdio::null())
            .stdout(stdout_cfg)
            .stderr(stderr_cfg);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        drop((mixed_socket, control_socket));
        let mut child = match cmd.kill_on_drop(true).spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = tokio::fs::remove_dir_all(&work_dir).await;
                return Err(format!("启动 Mihomo 代理进程失败: {e}"));
            }
        };
        let pid = child.id();

        let base = format!("http://{controller}");
        let auth = format!("Bearer {secret}");
        let mut ready = false;
        for _ in 0..35 {
            if let Ok(Some(_)) = child.try_wait() {
                break;
            }
            let check = self
                .ctrl_client
                .get(format!("{base}/version"))
                .header("Authorization", &auth)
                .timeout(Duration::from_millis(500))
                .send()
                .await;
            if matches!(check, Ok(r) if r.status().is_success())
                && tokio::net::TcpStream::connect(("127.0.0.1", mixed_port)).await.is_ok() {
                ready = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(120)).await;
        }

        let mixed_bind_failed = tokio::fs::read_to_string(&log_path).await
            .unwrap_or_default().lines().any(|line| line.contains("Mixed") && line.contains("bind"));
        if mixed_bind_failed {
            ready = false;
        }
        if !ready {
            stop_child(&mut child).await;
            if let Some(p) = pid {
                kill_pid(p);
            }
            let detail = tokio::fs::read_to_string(&log_path)
                .await
                .unwrap_or_default()
                .lines()
                .rev()
                .take(4)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join(" | ");
            let _ = tokio::fs::remove_dir_all(&work_dir).await;
            if mixed_bind_failed {
                return Err(format!("端口 {mixed_port} 在 Mihomo 启动时被占用，请重试"));
            }
            return Err(if tun_enabled {
                format!(
                    "TUN 模式启动失败，请确认具备管理员权限且 Wintun 驱动可用{}",
                    if detail.is_empty() {
                        String::new()
                    } else {
                        format!(" ({detail})")
                    }
                )
            } else {
                format!(
                    "Mihomo 代理内核未能就绪，请检查节点配置{}",
                    if detail.is_empty() {
                        String::new()
                    } else {
                        format!(" ({detail})")
                    }
                )
            });
        }

        if system_proxy {
            if let Err(err) = self.apply_system_proxy(true, mixed_port).await {
                stop_child(&mut child).await;
                if let Some(p) = pid {
                    kill_pid(p);
                }
                let _ = tokio::fs::remove_dir_all(&work_dir).await;
                return Err(err);
            }
        }

        let active_node = fetch_active_node(&self.ctrl_client, &base, &secret, &mode).await;
        let rt = RuntimeSession {
            child,
            pid,
            work_dir,
            controller,
            secret,
            raw_yaml: input.yaml,
            title: input.title,
            sources: input.sources,
            mode,
            system_proxy,
            tun_enabled,
            mixed_port,
            active_node,
            up_rate: 0,
            down_rate: 0,
            up_total: 0,
            down_total: 0,
            connections: 0,
            last_sample_at: Instant::now(),
            started_at: Instant::now(),
            telemetry_last_sent: None,
            telemetry_sent_count: 0,
            last_error: None,
            poll_task: None,
        };

        {
            let mut guard = self.session.lock().await;
            *guard = Some(rt);
        }
        self.paused.lock().await.take();

        self.spawn_background_loops(app.clone(), state.clone())
            .await;
        Ok(self.status(state).await)
    }

    async fn spawn_background_loops(&self, app: AppHandle, state: AppState) {
        let app_poll = app;
        let state_poll = state;
        let poll_task = tokio::spawn(async move {
            let mut tick: u64 = 0;
            loop {
                tokio::time::sleep(Duration::from_millis(1500)).await;
                tick += 1;
                let keep = state_poll.proxy.poll_once(&state_poll, tick % 6 == 0).await;
                if !keep {
                    crate::tray::publish_status(&app_poll, state_poll.proxy.status(&state_poll).await);
                    break;
                }
                let st = state_poll.proxy.status(&state_poll).await;
                let _ = app_poll.emit("mcii:proxy-stats", st);
            }
        });

        let mut guard = self.session.lock().await;
        if let Some(rt) = guard.as_mut() {
            rt.poll_task = Some(poll_task);
        } else {
            poll_task.abort();
        }
    }

    #[allow(dead_code)]
    async fn is_running(&self) -> bool {
        self.session.lock().await.is_some()
    }

    async fn poll_once(&self, _state: &AppState, refresh_node: bool) -> bool {
        let (controller, secret, mode) = {
            let mut guard = self.session.lock().await;
            let Some(rt) = guard.as_mut() else {
                return false;
            };
            if let Ok(Some(_)) = rt.child.try_wait() {
                rt.last_error = Some("代理核心进程已意外退出".to_string());
                return false;
            }
            (rt.controller.clone(), rt.secret.clone(), rt.mode.clone())
        };

        let base = format!("http://{controller}");
        let auth = format!("Bearer {secret}");
        let conn_res = self
            .ctrl_client
            .get(format!("{base}/connections"))
            .header("Authorization", &auth)
            .timeout(Duration::from_secs(2))
            .send()
            .await;

        let active_node = if refresh_node {
            fetch_active_node(&self.ctrl_client, &base, &secret, &mode).await
        } else {
            None
        };

        let mut guard = self.session.lock().await;
        let Some(rt) = guard.as_mut() else {
            return false;
        };
        if let Ok(resp) = conn_res {
            if let Ok(json) = resp.json::<Value>().await {
                let up_total = json
                    .get("uploadTotal")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(rt.up_total);
                let down_total = json
                    .get("downloadTotal")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(rt.down_total);
                let connections = json
                    .get("connections")
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0);
                let elapsed = rt.last_sample_at.elapsed().as_secs_f64().max(0.25);
                rt.up_rate = ((up_total.saturating_sub(rt.up_total)) as f64 / elapsed) as u64;
                rt.down_rate = ((down_total.saturating_sub(rt.down_total)) as f64 / elapsed) as u64;
                rt.up_total = up_total;
                rt.down_total = down_total;
                rt.connections = connections;
                rt.last_sample_at = Instant::now();
            }
        }
        if refresh_node && rt.mode == mode {
            rt.active_node = active_node;
        }
        true
    }

    pub async fn stop(&self, state: &AppState) -> ProxyStatus {
        let _operation = self.operation.lock().await;
        self.paused.lock().await.take();
        self.stop_internal().await;
        self.status(state).await
    }

    pub async fn toggle_pause(&self, app: &AppHandle, state: &AppState) -> Result<ProxyStatus, String> {
        let _operation = self.operation.lock().await;
        let input = self.session.lock().await.as_ref().map(Self::restart_input);
        if let Some(input) = input {
            self.stop_internal().await;
            *self.paused.lock().await=Some(input);
            return Ok(self.status(state).await);
        }
        let input = self.paused.lock().await.clone().ok_or_else(|| "请先启动代理".to_string())?;
        self.start_locked(app,state,input).await
    }

    fn restart_input(rt: &RuntimeSession) -> StartProxyInput {
        StartProxyInput {
            yaml: rt.raw_yaml.clone(), title: rt.title.clone(), sources: rt.sources.clone(),
            mode: Some(rt.mode.clone()), system_proxy: Some(rt.system_proxy), tun: Some(rt.tun_enabled),
        }
    }

    async fn stop_internal(&self) {
        let taken = {
            let mut guard = self.session.lock().await;
            guard.take()
        };
        let _ = self.apply_system_proxy(false, 0).await;
        if let Some(mut rt) = taken {
            if let Some(t) = rt.poll_task.take() {
                t.abort();
            }
            stop_child(&mut rt.child).await;
            if let Some(pid) = rt.pid {
                kill_pid(pid);
            }
            let _ = tokio::fs::remove_dir_all(&rt.work_dir).await;
        }
    }

    pub async fn set_mode(&self, state: &AppState, mode: String) -> Result<ProxyStatus, String> {
        let _operation = self.operation.lock().await;
        if !matches!(mode.as_str(), "rule" | "global" | "direct") {
            return Err("不支持的出站模式".to_string());
        }
        let mut settings = state.settings.lock().await.clone();
        settings.outbound_mode = mode.clone();
        save_settings(state, settings).await?;
        if let Some(input) = self.paused.lock().await.as_mut() { input.mode=Some(mode.clone()); }

        let target = {
            let guard = self.session.lock().await;
            guard
                .as_ref()
                .map(|rt| (rt.controller.clone(), rt.secret.clone()))
        };
        let Some((controller, secret)) = target else {
            return Ok(self.status(state).await);
        };

        let resp = self
            .ctrl_client
            .patch(format!("http://{controller}/configs"))
            .header("Authorization", format!("Bearer {secret}"))
            .json(&json!({ "mode": mode }))
            .send()
            .await
            .map_err(|e| format!("切换出站模式失败: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "切换出站模式失败 (HTTP {})",
                resp.status().as_u16()
            ));
        }

        if let Some(rt) = self.session.lock().await.as_mut() {
            rt.mode = mode;
        }
        Ok(self.status(state).await)
    }

    pub async fn set_system_proxy(
        &self,
        state: &AppState,
        enabled: bool,
    ) -> Result<ProxyStatus, String> {
        let _operation = self.operation.lock().await;
        let port = {
            let guard = self.session.lock().await;
            let Some(rt) = guard.as_ref() else {
                return Err("请先启动代理服务".to_string());
            };
            rt.mixed_port
        };
        self.apply_system_proxy(enabled, port).await?;
        if let Some(rt) = self.session.lock().await.as_mut() {
            rt.system_proxy = enabled;
        }
        Ok(self.status(state).await)
    }

    pub async fn set_tun(
        &self,
        app: &AppHandle,
        state: &AppState,
        enabled: bool,
    ) -> Result<ProxyStatus, String> {
        let _operation=self.operation.lock().await;
        if enabled && !is_elevated() {
            return Err("TUN_REQUIRES_ADMIN".to_string());
        }
        let snapshot = {
            let guard = self.session.lock().await;
            let Some(rt) = guard.as_ref() else {
                return Err("请先启动代理服务".to_string());
            };
            let mut input=Self::restart_input(rt);
            input.tun=Some(enabled);
            input
        };
        self.start_locked(app, state, snapshot).await
    }

    pub async fn proxies(&self) -> Result<ProxiesSnapshot, String> {
        let (controller, secret) = {
            let guard = self.session.lock().await;
            let Some(rt) = guard.as_ref() else {
                return Err("代理未运行".to_string());
            };
            (rt.controller.clone(), rt.secret.clone())
        };
        let resp = self
            .ctrl_client
            .get(format!("http://{controller}/proxies"))
            .header("Authorization", format!("Bearer {secret}"))
            .send()
            .await
            .map_err(|e| format!("读取代理组失败: {e}"))?;
        let data = resp
            .json::<Value>()
            .await
            .map_err(|e| format!("解析代理组失败: {e}"))?;
        let map = data
            .get("proxies")
            .and_then(|v| v.as_object())
            .ok_or_else(|| "代理组数据格式无效".to_string())?;

        let mut groups = Vec::new();
        let mut delays = HashMap::new();
        let mut kinds = HashMap::new();
        for (name, item) in map {
            let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
            kinds.insert(name.clone(),kind.to_string());
            let delay = item.get("history").and_then(|v| v.as_array()).and_then(|h| h.last())
                .and_then(|entry| entry.get("delay")).and_then(|d| d.as_u64());
            if let Some(delay) = delay { delays.insert(name.clone(),Some(delay)); }
            if matches!(kind, "Selector" | "URLTest" | "Fallback" | "LoadBalance") {
                let all = item
                    .get("all")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(ToString::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                let now = item
                    .get("now")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string);
                groups.push(ProxyGroupItem {
                    name: name.clone(),
                    kind: kind.to_string(),
                    now,
                    all,
                });
            }
        }
        groups.sort_by(|a, b| {
            let score = |n: &str| match n {
                "MCII节点共享" => 0,
                "GLOBAL" => 2,
                _ => 1,
            };
            score(&a.name)
                .cmp(&score(&b.name))
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(ProxiesSnapshot { groups, delays, kinds })
    }

    pub async fn select_proxy(
        &self,
        state: &AppState,
        group: String,
        name: String,
    ) -> Result<ProxyStatus, String> {
        let (controller, secret) = {
            let guard = self.session.lock().await;
            let Some(rt) = guard.as_ref() else {
                return Err("代理未运行".to_string());
            };
            (rt.controller.clone(), rt.secret.clone())
        };
        let encoded = utf8_percent_encode(&group, NON_ALPHANUMERIC).to_string();
        let resp = self
            .ctrl_client
            .put(format!("http://{controller}/proxies/{encoded}"))
            .header("Authorization", format!("Bearer {secret}"))
            .json(&json!({ "name": name }))
            .send()
            .await
            .map_err(|e| format!("切换节点失败: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("切换节点失败 (HTTP {})", resp.status().as_u16()));
        }
        if matches!(group.as_str(), "MCII节点共享" | "GLOBAL") {
            if let Some(rt) = self.session.lock().await.as_mut() {
                rt.active_node = Some(name);
            }
        }
        Ok(self.status(state).await)
    }

    pub async fn test_group_delay(
        &self,
        app: &AppHandle,
        state: &AppState,
        group: String,
    ) -> Result<Value, String> {
        let (controller, secret, sources) = {
            let guard = self.session.lock().await;
            let Some(rt) = guard.as_ref() else {
                return Err("代理未运行".to_string());
            };
            (rt.controller.clone(), rt.secret.clone(), rt.sources.clone())
        };
        let encoded_url = utf8_percent_encode(&self.test_url, NON_ALPHANUMERIC).to_string();
        let all_resp = self
            .ctrl_client
            .get(format!("http://{controller}/proxies"))
            .header("Authorization", format!("Bearer {secret}"))
            .timeout(Duration::from_secs(4))
            .send()
            .await
            .map_err(|e| format!("读取策略组失败: {e}"))?;
        let all_json = all_resp
            .error_for_status()
            .map_err(|e| format!("读取策略组失败: {e}"))?
            .json::<Value>()
            .await
            .map_err(|e| format!("解析策略组信息失败: {e}"))?;

        let Some(proxies_obj) = all_json.get("proxies").and_then(Value::as_object) else {
            return Ok(json!({ "delays": {}, "queued": 0 }));
        };

        // Walk the group hierarchy recursively (matching FlClash's full group traversal)
        // so both leaf proxies and nested URLTest/Fallback child groups get tested & switched.
        let mut leaf_names = Vec::new();
        let mut auto_groups = Vec::new();
        let mut seen_leaves = HashSet::new();
        let mut seen_groups = HashSet::new();
        let mut stack = vec![group.clone()];
        while let Some(curr) = stack.pop() {
            if matches!(curr.as_str(), "DIRECT" | "REJECT" | "REJECT-DROP" | "PASS" | "COMPATIBLE") {
                continue;
            }
            let Some(entry) = proxies_obj.get(&curr) else {
                continue;
            };
            if let Some(members) = entry.get("all").and_then(Value::as_array) {
                if !seen_groups.insert(curr.clone()) {
                    continue;
                }
                if matches!(entry.get("type").and_then(Value::as_str), Some("URLTest" | "Fallback")) {
                    auto_groups.push(curr.clone());
                }
                for m in members.iter().rev() {
                    if let Some(mname) = m.as_str() {
                        stack.push(mname.to_string());
                    }
                }
            } else if seen_leaves.insert(curr.clone()) {
                leaf_names.push(curr);
            }
        }

        if leaf_names.is_empty() && auto_groups.is_empty() {
            return Ok(json!({ "delays": {}, "queued": 0 }));
        }

        let concurrency = state.settings.lock().await.test_concurrency.clamp(4, 64);
        let sem = Arc::new(tokio::sync::Semaphore::new(concurrency));
        let mut set = tokio::task::JoinSet::new();
        for name in leaf_names {
            let sem = Arc::clone(&sem);
            let client = self.ctrl_client.clone();
            let controller = controller.clone();
            let secret = secret.clone();
            let encoded_url = encoded_url.clone();
            let app_emit = app.clone();
            let group_name = group.clone();
            set.spawn(async move {
                let _permit = sem.acquire_owned().await.ok();
                let enc = utf8_percent_encode(&name, NON_ALPHANUMERIC).to_string();
                let resp = client
                    .get(format!(
                        "http://{controller}/proxies/{enc}/delay?timeout=5000&url={encoded_url}"
                    ))
                    .header("Authorization", format!("Bearer {secret}"))
                    .timeout(Duration::from_secs(6))
                    .send()
                    .await;
                let delay = match resp {
                    Ok(r) if r.status().is_success() => r
                        .json::<Value>()
                        .await
                        .ok()
                        .and_then(|v| v.get("delay").and_then(|d| d.as_i64()))
                        .filter(|d| *d > 0)
                        .unwrap_or(0),
                    _ => 0,
                };
                let _ = app_emit.emit(
                    "mcii:proxy-node-delay",
                    json!({ "group": group_name, "name": name, "delay": delay }),
                );
                (name, delay)
            });
        }

        let mut delays_obj = serde_json::Map::new();
        let mut measured: HashMap<String, Option<i64>> = HashMap::new();
        while let Some(joined) = set.join_next().await {
            if let Ok((name, delay)) = joined {
                delays_obj.insert(name.clone(), json!(delay));
                measured.insert(name, (delay > 0).then_some(delay));
            }
        }

        if !auto_groups.is_empty() {
            let mut grp_set = tokio::task::JoinSet::new();
            for gname in auto_groups {
                let client = self.ctrl_client.clone();
                let controller = controller.clone();
                let secret = secret.clone();
                let encoded_url = encoded_url.clone();
                grp_set.spawn(async move {
                    let encoded_g = utf8_percent_encode(&gname, NON_ALPHANUMERIC).to_string();
                    let _ = client
                        .get(format!(
                            "http://{controller}/group/{encoded_g}/delay?timeout=5000&url={encoded_url}"
                        ))
                        .header("Authorization", format!("Bearer {secret}"))
                        .timeout(Duration::from_secs(7))
                        .send()
                        .await;
                });
            }
            while grp_set.join_next().await.is_some() {}
        }

        let queued = self.record_measured_results(&sources, &measured).await;
        Ok(json!({ "delays": Value::Object(delays_obj), "queued": queued }))
    }

    pub async fn record_measured_results(
        &self,
        sources: &[ActiveProxySource],
        measured: &HashMap<String, Option<i64>>,
    ) -> usize {
        if sources.is_empty() || measured.is_empty() {
            return 0;
        }
        let mut tel = self.telemetry.lock().await;
        tel.record(sources, measured)
    }

    pub async fn flush_telemetry_if_due(&self, state: &AppState, force: bool) -> Result<usize, String> {
        if state.session.lock().await.is_none() {
            return Ok(0);
        }
        let snapshot: Vec<PendingTelemetrySample> = {
            let tel = self.telemetry.lock().await;
            if !tel.is_due(force, Instant::now()) {
                return Ok(0);
            }
            tel.pending.values().cloned().collect()
        };
        if snapshot.is_empty() {
            return Ok(0);
        }

        let me = crate::api::api_json(state, reqwest::Method::GET, "/api/me", None).await?;
        let my_id = me
            .get("id")
            .and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()));

        let mut by_source: HashMap<(String, i64), Vec<PendingTelemetrySample>> = HashMap::new();
        for sample in snapshot {
            if my_id.map(|id| Some(id) == sample.provider_id).unwrap_or(false) {
                continue;
            }
            by_source
                .entry((sample.source_id.clone(), sample.version))
                .or_default()
                .push(sample);
        }

        if by_source.is_empty() {
            let mut tel = self.telemetry.lock().await;
            tel.pending.clear();
            tel.dirty = false;
            return Ok(0);
        }

        let ticket_sources: Vec<Value> = by_source
            .keys()
            .map(|(id, version)| json!({ "id": id, "version": version }))
            .collect();
        let ticket_res = crate::api::api_json(
            state,
            reqwest::Method::POST,
            "/api/test-ticket",
            Some(&json!({ "type": "usage", "sources": ticket_sources })),
        )
        .await?;
        let Some(ticket) = ticket_res
            .get("ticket")
            .and_then(|v| v.as_str())
            .map(ToString::to_string)
        else {
            return Ok(0);
        };

        let mut sent_sources = 0usize;
        let mut flushed_keys = Vec::new();
        for ((src_id, version), samples) in by_source {
            let results: Vec<Value> = samples
                .iter()
                .map(|s| match s.delay {
                    Some(delay) if delay > 0 => json!({ "id": s.node_id, "outcome": "pass", "delay": delay }),
                    _ => json!({ "id": s.node_id, "outcome": "timeout" }),
                })
                .collect();
            if results.is_empty() {
                continue;
            }
            if crate::api::api_json(
                state,
                reqwest::Method::POST,
                &format!("/api/sources/{src_id}/reports"),
                Some(&json!({ "ticket": ticket, "results": results })),
            )
            .await
            .is_ok()
            {
                sent_sources += 1;
                for s in samples {
                    flushed_keys.push((src_id.clone(), version, s.node_id));
                }
            }
        }

        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let ts = format!("{secs}");
        {
            let mut tel = self.telemetry.lock().await;
            for k in flushed_keys {
                tel.pending.remove(&k);
            }
            tel.dirty = !tel.pending.is_empty();
            if sent_sources > 0 {
                tel.last_uploaded_at = Some(Instant::now());
                tel.last_sent_ts = Some(ts.clone());
                tel.sent_count += sent_sources as u64;
            }
        }
        if sent_sources > 0 {
            if let Some(rt) = self.session.lock().await.as_mut() {
                rt.telemetry_last_sent = Some(ts);
                rt.telemetry_sent_count += sent_sources as u64;
                rt.last_error = None;
            }
        }
        Ok(sent_sources)
    }

    pub async fn flush_telemetry_now(&self, state: &AppState) -> Result<usize, String> {
        let flushed = self.flush_telemetry_if_due(state, true).await?;
        if flushed > 0 {
            return Ok(flushed);
        }
        self.report_telemetry_once(state).await
    }

    pub async fn test_offline_group(
        &self,
        app: &AppHandle,
        state: &AppState,
        yaml: String,
        group: String,
        sources: Vec<ActiveProxySource>,
    ) -> Result<Value, String> {
        if !state.engine.info().await.installed {
            return Err(ENGINE_NOT_INSTALLED.to_string());
        }
        let doc: YamlValue =
            serde_yaml::from_str(&yaml).map_err(|e| format!("解析订阅 YAML 失败: {e}"))?;
        let map = doc
            .as_mapping()
            .ok_or_else(|| "配置格式无效".to_string())?;
        let proxies_seq = map
            .get(YamlValue::String("proxies".into()))
            .and_then(|v| v.as_sequence())
            .ok_or_else(|| "当前订阅没有可用节点".to_string())?;

        let mut proxy_by_name: HashMap<String, Value> = HashMap::new();
        for item in proxies_seq {
            if let Ok(val) = serde_json::to_value(item) {
                if let Some(name) = val.get("name").and_then(|n| n.as_str()) {
                    proxy_by_name.insert(name.to_string(), val);
                }
            }
        }

        let groups_seq = map
            .get(YamlValue::String("proxy-groups".into()))
            .and_then(|v| v.as_sequence())
            .cloned()
            .unwrap_or_default();
        let mut group_members: HashMap<String, Vec<String>> = HashMap::new();
        for grp in &groups_seq {
            let Some(gname) = grp.get("name").and_then(|v| v.as_str()) else {
                continue;
            };
            let members = grp
                .get("proxies")
                .and_then(|v| v.as_sequence())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(ToString::to_string))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            group_members.insert(gname.to_string(), members);
        }

        let mut leaf_names = Vec::new();
        let mut seen_nodes = HashSet::new();
        let mut seen_groups = HashSet::new();
        let mut stack = vec![group.clone()];
        while let Some(curr) = stack.pop() {
            if matches!(curr.as_str(), "DIRECT" | "REJECT" | "PASS" | "COMPATIBLE") {
                continue;
            }
            if let Some(members) = group_members.get(&curr) {
                if !seen_groups.insert(curr) {
                    continue;
                }
                for m in members.iter().rev() {
                    stack.push(m.clone());
                }
            } else if proxy_by_name.contains_key(&curr) && seen_nodes.insert(curr.clone()) {
                leaf_names.push(curr);
            }
        }

        if leaf_names.is_empty() {
            return Err("该策略组下没有可测速的节点".to_string());
        }

        let raw_configs: Vec<Value> = leaf_names
            .iter()
            .filter_map(|n| proxy_by_name.get(n).cloned())
            .collect();
        let normalized = crate::nodes::normalize_nodes(
            &serde_json::to_string(&raw_configs).map_err(|_| "节点序列化失败".to_string())?,
        )?;
        if normalized.nodes.is_empty() {
            return Err("该策略组下没有可测速的有效节点".to_string());
        }

        let mut id_to_name: HashMap<String, String> = HashMap::new();
        for node in &normalized.nodes {
            if let Some(name) = node.config.get("name").and_then(|v| v.as_str()) {
                id_to_name.insert(node.id.clone(), name.to_string());
            }
        }
        let id_to_name_shared = Arc::new(id_to_name);

        let concurrency = state.settings.lock().await.test_concurrency;
        let app_clone = app.clone();
        let app_stream = app.clone();
        let id_to_name_stream = Arc::clone(&id_to_name_shared);
        let group_stream = group.clone();
        let results = state
            .engine
            .test_with_callbacks(
                &normalized.nodes,
                false,
                concurrency,
                false,
                move |completed, total| {
                    let _ = app_clone.emit(
                        "mcii:progress",
                        serde_json::json!({
                            "mode": "group",
                            "completed": completed,
                            "total": total,
                        }),
                    );
                },
                move |res| {
                    if let Some(name) = id_to_name_stream.get(&res.id) {
                        let delay = if res.outcome == "pass" {
                            res.delay.unwrap_or(1)
                        } else {
                            0
                        };
                        let _ = app_stream.emit(
                            "mcii:proxy-node-delay",
                            json!({ "group": group_stream, "name": name, "delay": delay }),
                        );
                    }
                },
            )
            .await?;

        let mut delays_map = serde_json::Map::new();
        let mut measured: HashMap<String, Option<i64>> = HashMap::new();
        let mut passed = 0usize;
        for r in &results {
            if let Some(name) = id_to_name_shared.get(&r.id) {
                if r.outcome == "pass" {
                    let delay = r.delay.unwrap_or(1);
                    passed += 1;
                    delays_map.insert(name.clone(), json!(delay));
                    measured.insert(name.clone(), Some(delay));
                } else {
                    delays_map.insert(name.clone(), json!(0));
                    measured.insert(name.clone(), None);
                }
            }
        }
        let queued = self.record_measured_results(&sources, &measured).await;
        Ok(json!({
            "delays": Value::Object(delays_map),
            "tested": results.len(),
            "passed": passed,
            "queued": queued
        }))
    }

    pub async fn test_single_node(
        &self,
        app: &AppHandle,
        state: &AppState,
        name: String,
        yaml: Option<String>,
        sources: Vec<ActiveProxySource>,
    ) -> Result<Value, String> {
        let running = {
            let guard = self.session.lock().await;
            guard
                .as_ref()
                .map(|rt| (rt.controller.clone(), rt.secret.clone(), rt.sources.clone()))
        };
        if let Some((controller, secret, rt_sources)) = running {
            let enc = utf8_percent_encode(&name, NON_ALPHANUMERIC).to_string();
            let encoded_url = utf8_percent_encode(&self.test_url, NON_ALPHANUMERIC).to_string();
            let resp = self
                .ctrl_client
                .get(format!(
                    "http://{controller}/proxies/{enc}/delay?timeout=5000&url={encoded_url}"
                ))
                .header("Authorization", format!("Bearer {secret}"))
                .timeout(Duration::from_secs(7))
                .send()
                .await;
            let delay = match resp {
                Ok(r) if r.status().is_success() => r
                    .json::<Value>()
                    .await
                    .ok()
                    .and_then(|v| v.get("delay").and_then(|d| d.as_i64()))
                    .filter(|d| *d > 0)
                    .unwrap_or(0),
                _ => 0,
            };
            let _ = app.emit(
                "mcii:proxy-node-delay",
                json!({ "group": "", "name": name, "delay": delay }),
            );
            let mut measured = HashMap::new();
            measured.insert(name.clone(), if delay > 0 { Some(delay) } else { None });
            let active_sources = if rt_sources.is_empty() { &sources } else { &rt_sources };
            let _ = self.record_measured_results(active_sources, &measured).await;
            return Ok(json!({ "name": name, "delay": delay }));
        }

        if !state.engine.info().await.installed {
            return Err(ENGINE_NOT_INSTALLED.to_string());
        }
        let raw_yaml = yaml.ok_or_else(|| "当前没有可测速的配置".to_string())?;
        let doc: YamlValue =
            serde_yaml::from_str(&raw_yaml).map_err(|e| format!("解析订阅 YAML 失败: {e}"))?;
        let map = doc
            .as_mapping()
            .ok_or_else(|| "配置格式无效".to_string())?;
        let proxies_seq = map
            .get(YamlValue::String("proxies".into()))
            .and_then(|v| v.as_sequence())
            .ok_or_else(|| "当前订阅没有可用节点".to_string())?;

        let mut proxy_by_name: HashMap<String, Value> = HashMap::new();
        for item in proxies_seq {
            if let Ok(val) = serde_json::to_value(item) {
                if let Some(pname) = val.get("name").and_then(|n| n.as_str()) {
                    proxy_by_name.insert(pname.to_string(), val);
                }
            }
        }

        let mut raw_configs = Vec::new();
        if let Some(single) = proxy_by_name.get(&name) {
            raw_configs.push(single.clone());
        } else {
            let groups_seq = map
                .get(YamlValue::String("proxy-groups".into()))
                .and_then(|v| v.as_sequence())
                .cloned()
                .unwrap_or_default();
            let mut group_members: HashMap<String, Vec<String>> = HashMap::new();
            for grp in &groups_seq {
                let Some(gname) = grp.get("name").and_then(|v| v.as_str()) else {
                    continue;
                };
                let members = grp
                    .get("proxies")
                    .and_then(|v| v.as_sequence())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(ToString::to_string))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                group_members.insert(gname.to_string(), members);
            }
            let mut seen_nodes = HashSet::new();
            let mut seen_groups = HashSet::new();
            let mut stack = vec![name.clone()];
            while let Some(curr) = stack.pop() {
                if matches!(curr.as_str(), "DIRECT" | "REJECT" | "PASS" | "COMPATIBLE") {
                    continue;
                }
                if let Some(members) = group_members.get(&curr) {
                    if !seen_groups.insert(curr) {
                        continue;
                    }
                    for m in members.iter().rev() {
                        stack.push(m.clone());
                    }
                } else if let Some(cfg) = proxy_by_name.get(&curr) {
                    if seen_nodes.insert(curr) {
                        raw_configs.push(cfg.clone());
                    }
                }
            }
        }

        if raw_configs.is_empty() {
            return Ok(json!({ "name": name, "delay": 0 }));
        }

        let normalized = crate::nodes::normalize_nodes(
            &serde_json::to_string(&raw_configs).map_err(|_| "节点序列化失败".to_string())?,
        )?;
        if normalized.nodes.is_empty() {
            return Ok(json!({ "name": name, "delay": 0 }));
        }
        let mut id_to_name = HashMap::new();
        for node in &normalized.nodes {
            if let Some(pname) = node.config.get("name").and_then(|v| v.as_str()) {
                id_to_name.insert(node.id.clone(), pname.to_string());
            }
        }

        let concurrency = state.settings.lock().await.test_concurrency;
        let results = state
            .engine
            .test_with_callbacks(&normalized.nodes, false, concurrency, false, |_, _| {}, |_| {})
            .await?;

        let mut measured: HashMap<String, Option<i64>> = HashMap::new();
        let mut best_delay: Option<i64> = None;
        for r in &results {
            if let Some(pname) = id_to_name.get(&r.id) {
                if r.outcome == "pass" {
                    let d = r.delay.unwrap_or(1);
                    measured.insert(pname.clone(), Some(d));
                    best_delay = Some(best_delay.map_or(d, |cur| cur.min(d)));
                } else {
                    measured.insert(pname.clone(), None);
                }
            }
        }
        let final_delay = best_delay.unwrap_or(0);
        let _ = app.emit(
            "mcii:proxy-node-delay",
            json!({ "group": "", "name": name, "delay": final_delay }),
        );
        let _ = self.record_measured_results(&sources, &measured).await;
        Ok(json!({ "name": name, "delay": final_delay }))
    }

    pub async fn report_telemetry_once(&self, state: &AppState) -> Result<usize, String> {
        if state.session.lock().await.is_none() {
            return Ok(0);
        }
        let me = crate::api::api_json(state, reqwest::Method::GET, "/api/me", None).await?;
        let my_id = me
            .get("id")
            .and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()));

        let (controller, secret, sources) = {
            let guard = self.session.lock().await;
            let Some(rt) = guard.as_ref() else {
                return Ok(0);
            };
            (rt.controller.clone(), rt.secret.clone(), rt.sources.clone())
        };

        let eligible: Vec<ActiveProxySource> = sources
            .into_iter()
            .filter(|s| {
                my_id.map(|id| Some(id) != s.provider_id).unwrap_or(true) && !s.nodes.is_empty()
            })
            .collect();
        if eligible.is_empty() {
            return Ok(0);
        }

        let base = format!("http://{controller}");
        let auth = format!("Bearer {secret}");
        let encoded_url = utf8_percent_encode(&self.test_url, NON_ALPHANUMERIC).to_string();

        // Probe up to 16 unique proxy names across eligible sources
        let mut seen_names = HashSet::new();
        let mut probed: HashMap<String, Option<i64>> = HashMap::new();
        for src in &eligible {
            for node in &src.nodes {
                if seen_names.len() >= 16 {
                    break;
                }
                if !seen_names.insert(node.name.clone()) {
                    continue;
                }
                let enc = utf8_percent_encode(&node.name, NON_ALPHANUMERIC).to_string();
                let res = self
                    .ctrl_client
                    .get(format!(
                        "{base}/proxies/{enc}/delay?timeout=3500&url={encoded_url}"
                    ))
                    .header("Authorization", &auth)
                    .timeout(Duration::from_secs(5))
                    .send()
                    .await;
                let delay = match res {
                    Ok(r) if r.status().is_success() => r
                        .json::<Value>()
                        .await
                        .ok()
                        .and_then(|v| v.get("delay").and_then(|d| d.as_i64()))
                        .filter(|d| *d >= 0),
                    _ => None,
                };
                probed.insert(node.name.clone(), delay);
            }
        }
        self.post_feedback(state, &eligible, &probed).await
    }

    async fn post_feedback(
        &self,
        state: &AppState,
        sources: &[ActiveProxySource],
        probed: &HashMap<String, Option<i64>>,
    ) -> Result<usize, String> {
        if probed.is_empty() {
            return Ok(0);
        }
        let eligible: Vec<_> = sources
            .iter()
            .filter(|src| src.nodes.iter().any(|node| probed.contains_key(&node.name)))
            .collect();
        if eligible.is_empty() {
            return Ok(0);
        }
        let ticket_sources: Vec<Value> = eligible
            .iter()
            .map(|s| json!({ "id": s.id, "version": s.version }))
            .collect();
        let ticket_res = crate::api::api_json(
            state,
            reqwest::Method::POST,
            "/api/test-ticket",
            Some(&json!({ "type": "usage", "sources": ticket_sources })),
        )
        .await?;
        let Some(ticket) = ticket_res
            .get("ticket")
            .and_then(|v| v.as_str())
            .map(ToString::to_string)
        else {
            return Ok(0);
        };

        let mut sent_sources = 0usize;
        for src in eligible {
            let mut results = Vec::new();
            let mut used_ids = HashSet::new();
            for node in &src.nodes {
                if !used_ids.insert(node.id.clone()) {
                    continue;
                }
                if let Some(maybe_delay) = probed.get(&node.name) {
                    if let Some(delay) = maybe_delay {
                        results.push(json!({ "id": node.id, "outcome": "pass", "delay": delay }));
                    } else {
                        results.push(json!({ "id": node.id, "outcome": "timeout" }));
                    }
                }
            }
            if results.is_empty() {
                continue;
            }
            if crate::api::api_json(
                state,
                reqwest::Method::POST,
                &format!("/api/sources/{}/reports", src.id),
                Some(&json!({ "ticket": ticket, "results": results })),
            )
            .await
            .is_ok()
            {
                sent_sources += 1;
            }
        }

        if sent_sources > 0 {
            let secs = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            if let Some(rt) = self.session.lock().await.as_mut() {
                rt.telemetry_last_sent = Some(format!("{secs}"));
                rt.telemetry_sent_count += sent_sources as u64;
                rt.last_error = None;
            }
        }
        Ok(sent_sources)
    }

    #[cfg(windows)]
    async fn apply_system_proxy(&self, enable: bool, port: u16) -> Result<(), String> {
        if std::env::var("MCII_DESKTOP_TEST_MOCK_SYSPROXY").as_deref() == Ok("1") {
            return Ok(());
        }
        let mut backup_guard = self.sys_backup.lock().await;
        if enable {
            let existing = read_sys_proxy_backup();
            if backup_guard.is_none() {
                *backup_guard = Some(existing);
            }
            write_sys_proxy(1, Some(&format!("127.0.0.1:{port}")), Some(BYPASS_LIST))?;
        } else if let Some(prev) = backup_guard.take() {
            let _ = write_sys_proxy(
                if prev.had_enable { prev.enable } else { 0 },
                prev.server.as_deref(),
                prev.override_list.as_deref(),
            );
        } else {
            let _ = write_sys_proxy(0, None, None);
        }
        Ok(())
    }

    #[cfg(not(windows))]
    async fn apply_system_proxy(&self, _enable: bool, _port: u16) -> Result<(), String> {
        Ok(())
    }
}

async fn fetch_active_node(
    client: &reqwest::Client,
    base: &str,
    secret: &str,
    mode: &str,
) -> Option<String> {
    if mode == "direct" {
        return None;
    }
    let resp = client
        .get(format!("{base}/proxies"))
        .header("Authorization", format!("Bearer {secret}"))
        .timeout(Duration::from_secs(2))
        .send()
        .await
        .ok()?;
    let data = resp.json::<Value>().await.ok()?;
    let proxies = data.get("proxies")?.as_object()?;
    let mut current = if mode == "global" {
        "GLOBAL"
    } else if proxies.contains_key("MCII节点共享") {
        "MCII节点共享"
    } else {
        "NodePool"
    };
    let mut seen = HashSet::new();
    while seen.insert(current) && seen.len() <= 64 {
        if matches!(current, "DIRECT" | "REJECT" | "REJECT-DROP" | "PASS") {
            return None;
        }
        let proxy = proxies.get(current)?;
        if let Some(next) = proxy
            .get("now")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty())
        {
            current = next;
        } else {
            return proxy.get("all").is_none().then(|| current.to_owned());
        }
    }
    None
}

async fn copy_geoip_assets(engine_dir: &Path, work_dir: &Path) -> bool {
    let mut found = false;
    for filename in ["Country.mmdb", "geoip.metadb", "geoip.dat"] {
        let src = engine_dir.join(filename);
        if src.exists() {
            let dst = work_dir.join(filename);
            if tokio::fs::copy(&src, &dst).await.is_ok() {
                found = true;
            }
        }
    }
    found
}

fn build_runtime_yaml(
    raw_yaml: &str,
    mixed_port: u16,
    controller: &str,
    secret: &str,
    mode: &str,
    tun: bool,
    has_geoip: bool,
    origin: &url::Url,
) -> Result<String, String> {
    let mut doc: YamlValue =
        serde_yaml::from_str(raw_yaml).map_err(|e| format!("解析代理 YAML 失败: {e}"))?;
    let map = doc
        .as_mapping_mut()
        .ok_or_else(|| "代理配置顶层必须是映射对象".to_string())?;
    let has_proxies = map
        .get(YamlValue::String("proxies".into()))
        .and_then(|v| v.as_sequence())
        .is_some_and(|s| !s.is_empty());
    if !has_proxies {
        return Err("没有可用于代理的节点，请先在组合中保留可用节点".to_string());
    }

    map.insert(
        YamlValue::String("mixed-port".into()),
        YamlValue::from(mixed_port),
    );
    map.insert(
        YamlValue::String("unified-delay".into()),
        YamlValue::Bool(true),
    );
    map.insert(
        YamlValue::String("allow-lan".into()),
        YamlValue::from(false),
    );
    map.insert(YamlValue::String("mode".into()), YamlValue::from(mode));
    map.insert(
        YamlValue::String("external-controller".into()),
        YamlValue::from(controller),
    );
    map.insert(YamlValue::String("secret".into()), YamlValue::from(secret));
    map.insert(
        YamlValue::String("log-level".into()),
        YamlValue::from("warning"),
    );
    map.insert(YamlValue::String("ipv6".into()), YamlValue::from(false));
    map.insert(
        YamlValue::String("geo-auto-update".into()),
        YamlValue::from(false),
    );
    map.insert(
        YamlValue::String("find-process-mode".into()),
        YamlValue::from("strict"),
    );

    let mut tun_map = serde_yaml::Mapping::new();
    tun_map.insert(YamlValue::String("enable".into()), YamlValue::from(tun));
    tun_map.insert(YamlValue::String("stack".into()), YamlValue::from("system"));
    tun_map.insert(
        YamlValue::String("auto-route".into()),
        YamlValue::from(true),
    );
    tun_map.insert(
        YamlValue::String("auto-detect-interface".into()),
        YamlValue::from(true),
    );
    tun_map.insert(
        YamlValue::String("dns-hijack".into()),
        YamlValue::Sequence(vec![YamlValue::from("any:53")]),
    );
    map.insert(YamlValue::String("tun".into()), YamlValue::Mapping(tun_map));

    let dns_key = YamlValue::String("dns".into());
    let mut dns_map = map
        .get(&dns_key)
        .and_then(|v| v.as_mapping())
        .cloned()
        .unwrap_or_default();
    dns_map.insert(YamlValue::String("enable".into()), YamlValue::from(true));
    dns_map.insert(
        YamlValue::String("enhanced-mode".into()),
        YamlValue::from("fake-ip"),
    );
    dns_map.insert(
        YamlValue::String("fake-ip-range".into()),
        YamlValue::from("198.18.0.1/16"),
    );
    dns_map
        .entry(YamlValue::String("default-nameserver".into()))
        .or_insert_with(|| {
            YamlValue::Sequence(vec![
                YamlValue::from("223.5.5.5"),
                YamlValue::from("119.29.29.29"),
            ])
        });
    dns_map
        .entry(YamlValue::String("nameserver".into()))
        .or_insert_with(|| {
            YamlValue::Sequence(vec![
                YamlValue::from("223.5.5.5"),
                YamlValue::from("119.29.29.29"),
            ])
        });
    map.insert(dns_key, YamlValue::Mapping(dns_map));

    // Prepend anti-loop DIRECT rules for loopback, private LAN, and the MCII API origin.
    let mut bypass = vec![
        YamlValue::from("IP-CIDR,127.0.0.0/8,DIRECT,no-resolve"),
        YamlValue::from("IP-CIDR,10.0.0.0/8,DIRECT,no-resolve"),
        YamlValue::from("IP-CIDR,172.16.0.0/12,DIRECT,no-resolve"),
        YamlValue::from("IP-CIDR,192.168.0.0/16,DIRECT,no-resolve"),
    ];
    if let Some(host) = origin.host_str() {
        let clean = host.trim_start_matches('[').trim_end_matches(']');
        if clean.parse::<std::net::Ipv4Addr>().is_ok() {
            bypass.push(YamlValue::from(format!(
                "IP-CIDR,{clean}/32,DIRECT,no-resolve"
            )));
        } else if clean.parse::<std::net::Ipv6Addr>().is_ok() {
            bypass.push(YamlValue::from(format!(
                "IP-CIDR6,{clean}/128,DIRECT,no-resolve"
            )));
        } else {
            bypass.push(YamlValue::from(format!("DOMAIN,{clean},DIRECT")));
        }
    }
    let rules_key = YamlValue::String("rules".into());
    if let Some(existing) = map.get(&rules_key).and_then(|v| v.as_sequence()) {
        for item in existing {
            if !has_geoip {
                if let Some(rule_str) = item.as_str() {
                    let upper = rule_str.trim().to_ascii_uppercase();
                    if upper.starts_with("GEOIP,") || upper.starts_with("GEOSITE,") {
                        continue;
                    }
                }
            }
            bypass.push(item.clone());
        }
    } else {
        bypass.push(YamlValue::from("MATCH,DIRECT"));
    }
    map.insert(rules_key, YamlValue::Sequence(bypass));

    serde_yaml::to_string(&doc).map_err(|e| format!("序列化代理配置失败: {e}"))
}

async fn ensure_wintun(engine_dir: &Path, work_dir: &Path) -> Result<(), String> {
    let cached = engine_dir.join("wintun.dll");
    let target = work_dir.join("wintun.dll");
    if cached.exists() {
        tokio::fs::copy(&cached, &target)
            .await
            .map_err(|e| format!("复制 Wintun 驱动失败: {e}"))?;
        return Ok(());
    }
    tokio::fs::create_dir_all(engine_dir)
        .await
        .map_err(|e| format!("创建内核目录失败: {e}"))?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|_| "下载 Wintun 驱动失败".to_string())?;
    let resp = client
        .get(WINTUN_URL)
        .send()
        .await
        .map_err(|_| "下载 Wintun 驱动失败，请检查网络连接".to_string())?;
    if !resp.status().is_success() {
        return Err(format!(
            "下载 Wintun 驱动失败 (HTTP {})",
            resp.status().as_u16()
        ));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|_| "读取 Wintun 安装包失败".to_string())?;
    let dll = tokio::task::spawn_blocking(move || extract_wintun_dll(&bytes))
        .await
        .map_err(|_| "解压 Wintun 驱动失败".to_string())??;
    tokio::fs::write(&cached, &dll)
        .await
        .map_err(|e| format!("缓存 Wintun 驱动失败: {e}"))?;
    tokio::fs::write(&target, &dll)
        .await
        .map_err(|e| format!("写入 Wintun 驱动失败: {e}"))?;
    Ok(())
}

fn extract_wintun_dll(archive: &[u8]) -> Result<Vec<u8>, String> {
    let mut zip =
        ZipArchive::new(Cursor::new(archive)).map_err(|_| "Wintun 压缩包损坏".to_string())?;
    for i in 0..zip.len() {
        let mut entry = zip
            .by_index(i)
            .map_err(|_| "读取 Wintun 压缩包失败".to_string())?;
        let name = entry.name().to_ascii_lowercase();
        if name.ends_with("bin/amd64/wintun.dll") && entry.size() <= 4 * 1024 * 1024 {
            let mut buf = Vec::with_capacity(entry.size() as usize);
            entry
                .read_to_end(&mut buf)
                .map_err(|_| "解压 Wintun 失败".to_string())?;
            if buf.starts_with(b"MZ") {
                return Ok(buf);
            }
        }
    }
    Err("未在压缩包中找到 amd64/wintun.dll".to_string())
}

fn make_runtime_dir() -> Result<PathBuf, String> {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("mcii-proxy-{ts}-{}", random_hex(5)));
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建代理运行目录失败: {e}"))?;
    Ok(dir)
}

#[cfg(windows)]
pub fn is_elevated() -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
        let mut size = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            &mut elevation as *mut _ as *mut _,
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut size,
        );
        CloseHandle(token);
        ok != 0 && elevation.TokenIsElevated != 0
    }
}

#[cfg(not(windows))]
pub fn is_elevated() -> bool {
    false
}

#[cfg(windows)]
pub fn relaunch_elevated() -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let exe = std::env::current_exe().map_err(|e| format!("无法获取客户端路径: {e}"))?;
    let dir = exe.parent().map(Path::to_path_buf).unwrap_or_default();
    let verb = to_wide("runas");
    let file = to_wide(&exe.to_string_lossy());
    let work = to_wide(&dir.to_string_lossy());

    let res = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            work.as_ptr(),
            SW_SHOWNORMAL,
        )
    };
    if (res as isize) <= 32 {
        return Err("已取消管理员权限授权".to_string());
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn relaunch_elevated() -> Result<(), String> {
    Err("仅支持 Windows 管理员提权".to_string())
}

#[cfg(windows)]
fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn read_sys_proxy_backup() -> SysProxyBackup {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE,
        REG_DWORD, REG_SZ,
    };
    let subkey = to_wide("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings");
    let mut hkey: HKEY = std::ptr::null_mut();
    unsafe {
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            KEY_QUERY_VALUE,
            &mut hkey,
        ) != 0
        {
            return SysProxyBackup::default();
        }
        let mut backup = SysProxyBackup::default();
        let mut val_type = 0u32;
        let mut dword_val = 0u32;
        let mut len = std::mem::size_of::<u32>() as u32;
        if RegQueryValueExW(
            hkey,
            to_wide("ProxyEnable").as_ptr(),
            std::ptr::null_mut(),
            &mut val_type,
            &mut dword_val as *mut _ as *mut u8,
            &mut len,
        ) == 0
            && val_type == REG_DWORD
        {
            backup.had_enable = true;
            backup.enable = dword_val;
        }
        backup.server = read_reg_sz(hkey, "ProxyServer", REG_SZ);
        backup.override_list = read_reg_sz(hkey, "ProxyOverride", REG_SZ);
        RegCloseKey(hkey);
        backup
    }
}

#[cfg(windows)]
unsafe fn read_reg_sz(
    hkey: windows_sys::Win32::System::Registry::HKEY,
    name: &str,
    expected_type: u32,
) -> Option<String> {
    use windows_sys::Win32::System::Registry::RegQueryValueExW;
    let wname = to_wide(name);
    let mut val_type = 0u32;
    let mut len = 0u32;
    if RegQueryValueExW(
        hkey,
        wname.as_ptr(),
        std::ptr::null_mut(),
        &mut val_type,
        std::ptr::null_mut(),
        &mut len,
    ) != 0
        || val_type != expected_type
        || len < 2
    {
        return None;
    }
    let mut buf = vec![0u16; (len as usize) / 2 + 1];
    let mut actual = len;
    if RegQueryValueExW(
        hkey,
        wname.as_ptr(),
        std::ptr::null_mut(),
        &mut val_type,
        buf.as_mut_ptr() as *mut u8,
        &mut actual,
    ) != 0
    {
        return None;
    }
    let end = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
    Some(String::from_utf16_lossy(&buf[..end]))
}

#[cfg(windows)]
fn write_sys_proxy(
    enable: u32,
    server: Option<&str>,
    override_list: Option<&str>,
) -> Result<(), String> {
    use windows_sys::Win32::Networking::WinInet::{
        InternetSetOptionW, INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED,
    };
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE,
        REG_DWORD, REG_SZ,
    };

    let subkey = to_wide("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings");
    let mut hkey: HKEY = std::ptr::null_mut();
    unsafe {
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        ) != 0
        {
            return Err("无法修改 Windows 系统代理设置".to_string());
        }
        let r1 = RegSetValueExW(
            hkey,
            to_wide("ProxyEnable").as_ptr(),
            0,
            REG_DWORD,
            &enable as *const u32 as *const u8,
            std::mem::size_of::<u32>() as u32,
        );
        if r1 != 0 {
            RegCloseKey(hkey);
            return Err("写入系统代理开关失败".to_string());
        }
        if let Some(srv) = server {
            let wsrv = to_wide(srv);
            let _ = RegSetValueExW(
                hkey,
                to_wide("ProxyServer").as_ptr(),
                0,
                REG_SZ,
                wsrv.as_ptr() as *const u8,
                (wsrv.len() * 2) as u32,
            );
        }
        if let Some(ov) = override_list {
            let wov = to_wide(ov);
            let _ = RegSetValueExW(
                hkey,
                to_wide("ProxyOverride").as_ptr(),
                0,
                REG_SZ,
                wov.as_ptr() as *const u8,
                (wov.len() * 2) as u32,
            );
        }
        RegCloseKey(hkey);
        let _ = InternetSetOptionW(
            std::ptr::null_mut(),
            INTERNET_OPTION_SETTINGS_CHANGED,
            std::ptr::null_mut(),
            0,
        );
        let _ = InternetSetOptionW(
            std::ptr::null_mut(),
            INTERNET_OPTION_REFRESH,
            std::ptr::null_mut(),
            0,
        );
    }
    Ok(())
}

pub fn preview_groups_from_yaml(raw_yaml: &str) -> Result<ProxiesSnapshot, String> {
    let doc: YamlValue =
        serde_yaml::from_str(raw_yaml).map_err(|e| format!("解析策略组配置失败: {e}"))?;
    let map = doc
        .as_mapping()
        .ok_or_else(|| "配置格式无效".to_string())?;

    let mut kinds = HashMap::new();
    kinds.insert("DIRECT".to_string(), "Direct".to_string());
    kinds.insert("REJECT".to_string(), "Reject".to_string());
    kinds.insert("PASS".to_string(), "Pass".to_string());
    kinds.insert("COMPATIBLE".to_string(), "Compatible".to_string());

    if let Some(proxies_seq) = map
        .get(YamlValue::String("proxies".into()))
        .and_then(|v| v.as_sequence())
    {
        for p in proxies_seq {
            if let Some(name) = p.get("name").and_then(|v| v.as_str()) {
                let ptype = p
                    .get("type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("node")
                    .to_string();
                kinds.insert(name.to_string(), ptype);
            }
        }
    }

    let mut groups = Vec::new();
    if let Some(groups_seq) = map
        .get(YamlValue::String("proxy-groups".into()))
        .and_then(|v| v.as_sequence())
    {
        for g in groups_seq {
            let Some(name) = g.get("name").and_then(|v| v.as_str()) else {
                continue;
            };
            let raw_type = g.get("type").and_then(|v| v.as_str()).unwrap_or("select");
            let kind = match raw_type {
                "url-test" => "URLTest",
                "fallback" => "Fallback",
                "load-balance" => "LoadBalance",
                _ => "Selector",
            }
            .to_string();
            kinds.insert(name.to_string(), kind.clone());
            let all: Vec<String> = g
                .get("proxies")
                .and_then(|v| v.as_sequence())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(ToString::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let now = all.first().cloned();
            groups.push(ProxyGroupItem {
                name: name.to_string(),
                kind,
                now,
                all,
            });
        }
    }

    groups.sort_by(|a, b| {
        let score = |n: &str| match n {
            "MCII节点共享" | "NodePool" => 0,
            "GLOBAL" => 2,
            _ => 1,
        };
        score(&a.name)
            .cmp(&score(&b.name))
            .then_with(|| a.name.cmp(&b.name))
    });

    Ok(ProxiesSnapshot {
        groups,
        delays: HashMap::new(),
        kinds,
    })
}

#[cfg(test)]
mod preview_and_telemetry_tests {
    use super::*;

    #[test]
    fn preview_groups_parses_yaml_with_chinese_and_flag_groups() {
        let yaml = r#"
proxies:
  - name: Tokyo-01
    type: vless
    server: 1.2.3.4
    port: 443
    uuid: 11111111-1111-1111-1111-111111111111
proxy-groups:
  - name: "🇯🇵 日本组"
    type: url-test
    proxies: [Tokyo-01]
  - name: "MCII节点共享"
    type: select
    proxies: ["🇯🇵 日本组", Tokyo-01, DIRECT]
"#;
        let snap = preview_groups_from_yaml(yaml).unwrap();
        assert_eq!(snap.groups.len(), 2);
        assert_eq!(snap.groups[0].name, "MCII节点共享");
        assert_eq!(snap.groups[0].kind, "Selector");
        assert_eq!(snap.groups[0].now.as_deref(), Some("🇯🇵 日本组"));
        assert_eq!(snap.groups[1].name, "🇯🇵 日本组");
        assert_eq!(snap.groups[1].kind, "URLTest");
        assert_eq!(snap.kinds.get("Tokyo-01").map(String::as_str), Some("vless"));
    }

    #[test]
    fn telemetry_buffer_respects_four_hour_gating_and_dirty_flag() {
        let mut buf = TelemetryBuffer::default();
        let now = Instant::now();
        assert!(!buf.is_due(false, now));
        assert!(!buf.is_due(true, now));

        let sources = vec![ActiveProxySource {
            id: "src-1".to_string(),
            version: 1,
            provider_id: Some(2),
            nodes: vec![ActiveProxyNode {
                id: "node-1".to_string(),
                name: "Tokyo-01".to_string(),
            }],
        }];
        let mut measured = HashMap::new();
        measured.insert("Tokyo-01".to_string(), Some(48));
        assert_eq!(buf.record(&sources, &measured), 1);
        assert!(buf.is_due(false, now));

        // Simulate a recent upload 1 hour ago; still dirty from a later test -> skipped unless >= 4h or forced
        buf.last_uploaded_at = Some(now - Duration::from_secs(3600));
        assert!(!buf.is_due(false, now));
        assert!(buf.is_due(true, now));
        assert!(buf.is_due(false, now + Duration::from_secs(3 * 3600 + 1)));
    }
}
