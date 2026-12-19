use std::cmp::Ordering;
use std::io::{Cursor, Read};
use std::path::Path;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use url::Url;
use zip::ZipArchive;

use crate::api::AppState;

pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const DEFAULT_REPO: &str = "LectWolf/MciiNodeHub";
const MAX_UPDATE_BYTES: usize = 160 * 1024 * 1024;
const REQUEST_TIMEOUT_SECS: u64 = 10;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadSource {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub domain: String,
    pub url: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub speed_limit_kbps: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMirrorProbe {
    pub id: String,
    pub name: String,
    pub domain: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub speed_limit_kbps: Option<u64>,
    pub first_byte_ms: Option<u64>,
    pub elapsed_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub notes: String,
    pub published_at: Option<String>,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: Option<u64>,
    pub sha256: Option<String>,
    pub html_url: String,
    pub source_used: String,
    #[serde(default)]
    pub distribution_mode: Option<String>,
    #[serde(default)]
    pub download_limit_kbps: Option<u64>,
    #[serde(default)]
    pub sources: Vec<UpdateDownloadSource>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebReleaseWindows {
    #[serde(default)]
    url: String,
    #[serde(default)]
    file_name: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    available: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebReleaseResponse {
    version: String,
    #[serde(default)]
    release_name: String,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    distribution_mode: String,
    #[serde(default)]
    download_limit_kbps: Option<u64>,
    #[serde(default)]
    file_name: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    sources: Vec<UpdateDownloadSource>,
    #[serde(default)]
    windows: Option<WebReleaseWindows>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub mirror: String,
    pub phase: &'static str,
    pub received: usize,
    pub total: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallResult {
    pub applied: bool,
    pub restarted: bool,
    pub staged_path: String,
    pub mirror: String,
}

#[derive(Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    digest: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

fn test_base_url() -> Option<String> {
    std::env::var("MCII_UPDATE_TEST_BASE_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| s.starts_with("http://127.0.0.1"))
}

pub fn normalize_repo(repo: Option<&str>) -> String {
    let raw = repo.unwrap_or(DEFAULT_REPO).trim();
    let mut parts = raw.split('/');
    let valid = matches!((parts.next(), parts.next(), parts.next()), (Some(o), Some(r), None)
        if !o.is_empty() && !r.is_empty()
        && o.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        && r.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')));
    if valid {
        raw.to_string()
    } else {
        DEFAULT_REPO.to_string()
    }
}

pub fn compare_semver(a: &str, b: &str) -> Ordering {
    let parse = |raw: &str| -> (u64, u64, u64, String) {
        let trimmed = raw.trim().trim_start_matches(['v', 'V']);
        let (core, pre) = match trimmed.split_once('-') {
            Some((c, p)) => (c, p.to_string()),
            None => (trimmed, String::new()),
        };
        let mut nums = core
            .split('.')
            .map(|seg| seg.parse::<u64>().unwrap_or(0));
        (
            nums.next().unwrap_or(0),
            nums.next().unwrap_or(0),
            nums.next().unwrap_or(0),
            pre,
        )
    };
    let (ma, mia, pa, prea) = parse(a);
    let (mb, mib, pb, preb) = parse(b);
    match (ma, mia, pa).cmp(&(mb, mib, pb)) {
        Ordering::Equal => match (prea.is_empty(), preb.is_empty()) {
            (true, false) => Ordering::Greater,
            (false, true) => Ordering::Less,
            _ => prea.cmp(&preb),
        },
        other => other,
    }
}

fn build_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    let cap = timeout_secs.min(REQUEST_TIMEOUT_SECS);
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(cap))
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent(format!("MciiNodeHub/{CURRENT_VERSION}"))
        .build()
        .map_err(|e| format!("无法初始化更新网络客户端: {e}"))
}

fn build_download_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .read_timeout(Duration::from_secs(20))
        .user_agent(format!("MciiNodeHub/{CURRENT_VERSION}"))
        .build()
        .map_err(|e| format!("无法初始化下载客户端: {e}"))
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn extract_sha256_from_text(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    for i in 0..bytes.len() {
        if i + 64 <= bytes.len() && bytes[i..i + 64].iter().all(|b| b.is_ascii_hexdigit()) {
            let before_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            let after_ok = i + 64 == bytes.len() || !bytes[i + 64].is_ascii_alphanumeric();
            if before_ok && after_ok {
                return std::str::from_utf8(&bytes[i..i + 64])
                    .ok()
                    .map(|s| s.to_ascii_lowercase());
            }
        }
    }
    None
}

fn clean_asset_sha256(digest: Option<&str>, body: &str) -> Option<String> {
    if let Some(raw) = digest {
        let stripped = raw.trim().strip_prefix("sha256:").unwrap_or(raw.trim());
        if stripped.len() == 64 && stripped.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some(stripped.to_ascii_lowercase());
        }
    }
    extract_sha256_from_text(body)
}

fn select_windows_asset<'a>(assets: &'a [GitHubAsset]) -> Option<&'a GitHubAsset> {
    let arch_tokens: &[&str] = match std::env::consts::ARCH {
        "aarch64" => &["arm64", "aarch64"],
        _ => &["x64", "amd64", "x86_64"],
    };
    let mut best: Option<(i32, &'a GitHubAsset)> = None;
    for asset in assets {
        let lower = asset.name.to_ascii_lowercase();
        if lower.ends_with(".sha256")
            || lower.ends_with(".sig")
            || lower.ends_with(".json")
            || lower.ends_with(".blockmap")
            || lower.ends_with(".yml")
        {
            continue;
        }
        let mut score = 0i32;
        if lower.ends_with(".exe") {
            score += 40;
        } else if lower.ends_with(".zip") {
            score += 30;
        } else if lower.ends_with(".msi") {
            score += 20;
        } else {
            continue;
        }
        if lower.contains("windows") || lower.contains("win") || lower.contains("x64") {
            score += 20;
        }
        if arch_tokens.iter().any(|t| lower.contains(t)) {
            score += 30;
        }
        if lower.contains("portable") || lower.contains("setup") {
            score += 5;
        }
        if best.is_none_or(|(best_score, _)| score > best_score) {
            best = Some((score, asset));
        }
    }
    best.map(|(_, a)| a)
}

fn release_endpoint(state: &AppState) -> Result<String, String> {
    if let Some(base) = test_base_url() {
        return Ok(format!("{base}/api/client/release"));
    }
    state
        .origin
        .join("/api/client/release")
        .map(|u| u.to_string())
        .map_err(|_| "服务端更新地址无效".to_string())
}

fn resolve_server_sources(web: &WebReleaseResponse) -> Vec<UpdateDownloadSource> {
    let mut out = Vec::new();
    for s in &web.sources {
        let trimmed = s.url.trim();
        if trimmed.is_empty() {
            continue;
        }
        let domain = if !s.domain.trim().is_empty() {
            s.domain.trim().to_string()
        } else {
            Url::parse(trimmed)
                .ok()
                .and_then(|u| u.host_str().map(ToString::to_string))
                .unwrap_or_default()
        };
        out.push(UpdateDownloadSource {
            id: s.id.clone(),
            name: s.name.clone(),
            domain,
            url: trimmed.to_string(),
            kind: s.kind.clone(),
            speed_limit_kbps: s.speed_limit_kbps,
        });
    }
    if out.is_empty() {
        if let Some(win) = &web.windows {
            if win.available && !win.url.trim().is_empty() {
                let domain = Url::parse(win.url.trim())
                    .ok()
                    .and_then(|u| u.host_str().map(ToString::to_string))
                    .unwrap_or_default();
                out.push(UpdateDownloadSource {
                    id: if web.distribution_mode == "cloudflare" {
                        "cloudflare".to_string()
                    } else {
                        "site".to_string()
                    },
                    name: if web.distribution_mode == "cloudflare" {
                        "Cloudflare CDN".to_string()
                    } else {
                        "本站服务端".to_string()
                    },
                    domain,
                    url: win.url.trim().to_string(),
                    kind: web.distribution_mode.clone(),
                    speed_limit_kbps: web.download_limit_kbps,
                });
            }
        }
    }
    out
}

async fn fetch_server_release(state: &AppState) -> Result<WebReleaseResponse, String> {
    let endpoint = release_endpoint(state)?;
    let client = build_client(REQUEST_TIMEOUT_SECS)?;
    let resp = client
        .get(&endpoint)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "获取服务端版本信息超时（10秒）".to_string()
            } else {
                format!("连接服务端获取版本失败: {e}")
            }
        })?;
    if !resp.status().is_success() {
        return Err(format!("服务端版本接口返回 HTTP {}", resp.status().as_u16()));
    }
    resp.json::<WebReleaseResponse>()
        .await
        .map_err(|e| format!("解析服务端版本信息失败: {e}"))
}

async fn probe_one_source(
    client: reqwest::Client,
    src: UpdateDownloadSource,
) -> UpdateMirrorProbe {
    let started = Instant::now();
    let head_ok = async {
        let resp = client.head(&src.url).send().await.ok()?;
        let status = resp.status();
        if status.is_success() || status.as_u16() == 405 || status.is_redirection() {
            let ms = started.elapsed().as_millis() as u64;
            return Some((ms, ms));
        }
        None
    }
    .await;

    let timing = if head_ok.is_none() {
        let started_get = Instant::now();
        async {
            let resp = client
                .get(&src.url)
                .header("Range", "bytes=0-1023")
                .send()
                .await
                .ok()?;
            if resp.status().is_success() || resp.status().as_u16() == 206 {
                let fb = started_get.elapsed().as_millis() as u64;
                return Some((fb, started_get.elapsed().as_millis() as u64));
            }
            None
        }
        .await
    } else {
        head_ok
    };

    UpdateMirrorProbe {
        id: src.id,
        name: src.name,
        domain: src.domain,
        url: src.url,
        kind: src.kind,
        speed_limit_kbps: src.speed_limit_kbps,
        first_byte_ms: timing.map(|v| v.0),
        elapsed_ms: timing.map(|v| v.1),
    }
}

fn source_priority(kind: &str, id: &str) -> u8 {
    match kind {
        "cdn" => 0,
        "server" => 1,
        "direct" => 2,
        "mirror" => 3,
        _ => match id {
            "cloudflare" => 0,
            "site" => 1,
            _ => 3,
        },
    }
}

pub async fn probe_mirrors(state: &AppState) -> Result<Vec<UpdateMirrorProbe>, String> {
    let web = fetch_server_release(state).await?;
    let sources = resolve_server_sources(&web);
    if sources.is_empty() {
        return Ok(Vec::new());
    }
    let client = build_client(REQUEST_TIMEOUT_SECS)?;
    let mut set = tokio::task::JoinSet::new();
    for src in sources {
        let c = client.clone();
        set.spawn(async move { probe_one_source(c, src).await });
    }
    let mut out = Vec::new();
    while let Some(res) = set.join_next().await {
        out.push(res.map_err(|e| format!("更新源测速中断: {e}"))?);
    }
    out.sort_by_key(|p| {
        (
            p.first_byte_ms.is_none(),
            source_priority(&p.kind, &p.id),
            p.elapsed_ms.unwrap_or(u64::MAX),
        )
    });
    Ok(out)
}

pub async fn check_update(state: &AppState) -> Result<UpdateCheckResult, String> {
    let web = fetch_server_release(state).await?;
    let sources = resolve_server_sources(&web);
    let latest = web.version.trim().trim_start_matches(['v', 'V']).to_string();
    let has_update = compare_semver(&latest, CURRENT_VERSION) == Ordering::Greater;
    let first_source = sources.first();
    let file_name = if !web.file_name.trim().is_empty() {
        web.file_name.trim().to_string()
    } else if let Some(win) = &web.windows {
        if !win.file_name.trim().is_empty() {
            win.file_name.trim().to_string()
        } else {
            "MCII-Desktop-Windows-x64.exe".to_string()
        }
    } else {
        "MCII-Desktop-Windows-x64.exe".to_string()
    };
    let sha256 = if web.sha256.len() == 64 {
        Some(web.sha256.to_ascii_lowercase())
    } else {
        web.windows
            .as_ref()
            .filter(|w| w.sha256.len() == 64)
            .map(|w| w.sha256.to_ascii_lowercase())
    };
    let asset_size = if web.size > 0 {
        Some(web.size)
    } else {
        web.windows.as_ref().filter(|w| w.size > 0).map(|w| w.size)
    };
    let asset_url = first_source
        .map(|s| s.url.clone())
        .or_else(|| web.windows.as_ref().map(|w| w.url.clone()).filter(|u| !u.is_empty()));
    let source_used = first_source
        .map(|s| s.id.clone())
        .unwrap_or_else(|| web.distribution_mode.clone());

    Ok(UpdateCheckResult {
        current_version: CURRENT_VERSION.to_string(),
        latest_version: latest.clone(),
        has_update,
        release_name: if web.release_name.trim().is_empty() {
            format!("MCII 桌面端 v{latest}")
        } else {
            web.release_name
        },
        notes: web.notes,
        published_at: web.published_at,
        asset_name: Some(file_name),
        asset_url,
        asset_size,
        sha256,
        html_url: state.origin.as_str().to_string(),
        source_used,
        distribution_mode: if web.distribution_mode.is_empty() {
            None
        } else {
            Some(web.distribution_mode)
        },
        download_limit_kbps: web.download_limit_kbps,
        sources,
    })
}

fn order_download_candidates(
    mut candidates: Vec<UpdateDownloadSource>,
    preferred: Option<&str>,
    probed: &[UpdateMirrorProbe],
) -> Vec<UpdateDownloadSource> {
    if !probed.is_empty() {
        let rank: std::collections::HashMap<&str, (bool, u8, u64)> = probed
            .iter()
            .map(|p| {
                (
                    p.id.as_str(),
                    (
                        p.first_byte_ms.is_none(),
                        source_priority(&p.kind, &p.id),
                        p.elapsed_ms.unwrap_or(u64::MAX),
                    ),
                )
            })
            .collect();
        candidates.sort_by_key(|c| {
            rank.get(c.id.as_str())
                .copied()
                .unwrap_or((true, source_priority(&c.kind, &c.id), u64::MAX))
        });
    } else {
        candidates.sort_by_key(|c| source_priority(&c.kind, &c.id));
    }
    if let Some(pref) = preferred.filter(|p| !p.is_empty() && *p != "auto") {
        if let Some(idx) = candidates.iter().position(|c| c.id == pref) {
            let chosen = candidates.remove(idx);
            candidates.insert(0, chosen);
        }
    }
    candidates
}

fn is_allowed_download_url(raw: &str, state: &AppState) -> bool {
    let Ok(parsed) = Url::parse(raw.trim()) else {
        return false;
    };
    let same_origin_local = parsed.host_str() == state.origin.host_str()
        && parsed.port_or_known_default() == state.origin.port_or_known_default()
        && parsed.scheme() == "http"
        && parsed.host_str() == Some("127.0.0.1");
    let allow_http_test = (test_base_url().is_some() || same_origin_local)
        && parsed.scheme() == "http"
        && parsed.host_str() == Some("127.0.0.1");
    parsed.scheme() == "https" || allow_http_test
}

fn extract_exe_from_zip(archive_bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut archive =
        ZipArchive::new(Cursor::new(archive_bytes)).map_err(|_| "更新压缩包格式无效".to_string())?;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|_| "读取更新包内容失败".to_string())?;
        if entry.name().to_ascii_lowercase().ends_with(".exe") && entry.size() <= MAX_UPDATE_BYTES as u64 {
            let mut out = Vec::with_capacity(entry.size() as usize);
            entry
                .read_to_end(&mut out)
                .map_err(|_| "解压更新可执行文件失败".to_string())?;
            return Ok(out);
        }
    }
    Err("更新压缩包内未找到可执行文件".into())
}

fn validate_windows_payload(bytes: &[u8], lower_name: &str) -> Result<(), String> {
    if lower_name.ends_with(".msi") {
        if bytes.len() < 8 || &bytes[0..8] != b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1" {
            return Err("下载的 MSI 安装包文件头校验失败".into());
        }
        return Ok(());
    }
    if bytes.len() < 2 || &bytes[0..2] != b"MZ" {
        return Err("下载的更新文件不是有效的 Windows 可执行程序".into());
    }
    Ok(())
}

pub async fn install_update(
    app: &AppHandle,
    state: &AppState,
    asset_url: String,
    asset_name: String,
    mirror: Option<String>,
    expected_sha256: Option<String>,
    speed_limit_kbps: Option<u64>,
) -> Result<UpdateInstallResult, String> {
    // 优先使用服务端下发的全部下载源并行测速择优，自动回退
    let mut candidates = fetch_server_release(state)
        .await
        .map(|w| resolve_server_sources(&w))
        .unwrap_or_default();
    if candidates.is_empty() && !asset_url.trim().is_empty() {
        candidates.push(UpdateDownloadSource {
            id: mirror.clone().unwrap_or_else(|| "site".to_string()),
            name: "默认通道".to_string(),
            domain: String::new(),
            url: asset_url.trim().to_string(),
            kind: "direct".to_string(),
            speed_limit_kbps,
        });
    }
    candidates.retain(|c| is_allowed_download_url(&c.url, state));
    if candidates.is_empty() {
        return Err("服务端未返回有效的 HTTPS 下载通道".into());
    }

    let probed = if matches!(mirror.as_deref(), None | Some("auto")) && candidates.len() > 1 {
        let client = build_client(REQUEST_TIMEOUT_SECS)?;
        let mut set = tokio::task::JoinSet::new();
        for src in candidates.clone() {
            let c = client.clone();
            set.spawn(async move { probe_one_source(c, src).await });
        }
        let mut list = Vec::new();
        while let Some(Ok(item)) = set.join_next().await {
            list.push(item);
        }
        list
    } else {
        Vec::new()
    };
    let ordered = order_download_candidates(candidates, mirror.as_deref(), &probed);

    let client = build_download_client()?;
    let mut last_err = String::new();
    let mut downloaded: Option<(String, Vec<u8>, Option<u64>)> = None;

    for src in ordered {
        let mid = src.id;
        let label = if src.name.trim().is_empty() {
            mid.clone()
        } else {
            src.name.trim().to_string()
        };
        let target_url = src.url;
        let limit_bps = speed_limit_kbps.or(src.speed_limit_kbps).unwrap_or(0) * 1024;
        let emit_progress = |phase: &'static str, received: usize, total: Option<u64>| {
            let _ = app.emit(
                "mcii:update-progress",
                UpdateProgress {
                    mirror: mid.clone(),
                    phase,
                    received,
                    total,
                },
            );
        };
        emit_progress("connecting", 0, None);
        let mut buf: Vec<u8> = Vec::new();
        let mut expected_total: Option<u64> = None;
        let mut resume_attempts: u8 = 0;
        let mut restarted_from_200 = false;
        let mut dl_started = Instant::now();
        let mut dl_base_len: usize = 0;
        let mut last_tick = Instant::now();
        let mut downloaded_ok = false;

        loop {
            let is_resume = !buf.is_empty();
            let mut req = client.get(&target_url);
            if is_resume {
                req = req.header(reqwest::header::RANGE, format!("bytes={}-", buf.len()));
            }
            let mut resp = match req.send().await {
                Ok(r) if is_resume && r.status() == reqwest::StatusCode::PARTIAL_CONTENT => r,
                Ok(r) if is_resume && r.status() == reqwest::StatusCode::OK && !restarted_from_200 => {
                    restarted_from_200 = true;
                    buf.clear();
                    expected_total = r.content_length();
                    dl_started = Instant::now();
                    dl_base_len = 0;
                    r
                }
                Ok(r) if !is_resume && r.status().is_success() => {
                    expected_total = r.content_length();
                    dl_started = Instant::now();
                    dl_base_len = 0;
                    r
                }
                Ok(r) => {
                    last_err = format!("{label} 返回 HTTP {}", r.status().as_u16());
                    break;
                }
                Err(e) => {
                    last_err = format!("连接 {label} 失败: {e}");
                    break;
                }
            };
            if expected_total.is_some_and(|n| n > MAX_UPDATE_BYTES as u64) {
                last_err = "更新包体积超出限制".into();
                break;
            }
            let mut failed_stream = false;
            emit_progress("downloading", buf.len(), expected_total);
            while let Some(chunk) = match resp.chunk().await {
                Ok(c) => c,
                Err(e) => {
                    last_err = format!("{label} 下载中断: {e}");
                    failed_stream = true;
                    None
                }
            } {
                if buf.len() + chunk.len() > MAX_UPDATE_BYTES {
                    last_err = "更新包体积超出限制".into();
                    failed_stream = true;
                    resume_attempts = 2;
                    break;
                }
                buf.extend_from_slice(&chunk);
                if limit_bps > 0 {
                    let gained = buf.len().saturating_sub(dl_base_len);
                    let expected_ms = (gained as u128 * 1000) / limit_bps as u128;
                    let elapsed_ms = dl_started.elapsed().as_millis();
                    if expected_ms > elapsed_ms + 10 {
                        let wait = (expected_ms - elapsed_ms).min(1500) as u64;
                        tokio::time::sleep(Duration::from_millis(wait)).await;
                    }
                }
                if last_tick.elapsed() >= Duration::from_millis(120) {
                    emit_progress("downloading", buf.len(), expected_total);
                    last_tick = Instant::now();
                }
            }
            if !failed_stream {
                downloaded_ok = true;
                break;
            }
            if !buf.is_empty() && resume_attempts < 2 {
                resume_attempts += 1;
                dl_started = Instant::now();
                dl_base_len = buf.len();
                tokio::time::sleep(Duration::from_millis(350)).await;
                continue;
            }
            break;
        }
        if !downloaded_ok {
            continue;
        }
        let total = expected_total;
        emit_progress("verifying", buf.len(), total);
        if let Some(expected) = expected_sha256
            .as_deref()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| s.len() == 64)
        {
            let actual = sha256_hex(&buf);
            if actual != expected {
                last_err = format!("{label} 更新包 SHA-256 校验失败");
                continue;
            }
        }
        downloaded = Some((mid, buf, total));
        break;
    }

    let Some((used_mirror, raw_bytes, total_size)) = downloaded else {
        return Err(if last_err.is_empty() {
            "所有更新源均不可用，请切换镜像源后重试".into()
        } else {
            last_err
        });
    };

    let lower_name = asset_name.trim().to_ascii_lowercase();
    let (final_bytes, staged_filename) = if lower_name.ends_with(".zip") {
        let exe_bytes = extract_exe_from_zip(&raw_bytes)?;
        validate_windows_payload(&exe_bytes, "mcii-desktop.exe")?;
        (exe_bytes, "mcii-desktop-update.exe".to_string())
    } else if lower_name.ends_with(".msi") {
        validate_windows_payload(&raw_bytes, ".msi")?;
        (raw_bytes, "mcii-desktop-update.msi".to_string())
    } else {
        validate_windows_payload(&raw_bytes, ".exe")?;
        (raw_bytes, "mcii-desktop-update.exe".to_string())
    };

    let updates_dir = state.data_dir.join("updates");
    tokio::fs::create_dir_all(&updates_dir)
        .await
        .map_err(|e| format!("创建更新目录失败: {e}"))?;
    let staged_path = updates_dir.join(&staged_filename);
    tokio::fs::write(&staged_path, &final_bytes)
        .await
        .map_err(|e| format!("写入更新包失败: {e}"))?;

    let _ = app.emit(
        "mcii:update-progress",
        UpdateProgress {
            mirror: used_mirror.clone(),
            phase: "installing",
            received: final_bytes.len(),
            total: total_size,
        },
    );

    if std::env::var("MCII_DESKTOP_TEST_PROFILE").is_ok() {
        let _ = app.emit(
            "mcii:update-progress",
            UpdateProgress {
                mirror: used_mirror.clone(),
                phase: "complete",
                received: final_bytes.len(),
                total: total_size,
            },
        );
        return Ok(UpdateInstallResult {
            applied: true,
            restarted: false,
            staged_path: staged_path.display().to_string(),
            mirror: used_mirror,
        });
    }

    state.proxy.stop(state).await;
    state.engine.stop_all().await;

    apply_and_restart_windows(&updates_dir, &staged_path, staged_filename.ends_with(".msi"))?;
    let _ = app.emit(
        "mcii:update-progress",
        UpdateProgress {
            mirror: used_mirror.clone(),
            phase: "restarting",
            received: final_bytes.len(),
            total: total_size,
        },
    );
    app.exit(0);

    Ok(UpdateInstallResult {
        applied: true,
        restarted: true,
        staged_path: staged_path.display().to_string(),
        mirror: used_mirror,
    })
}

#[cfg(windows)]
fn apply_and_restart_windows(
    updates_dir: &Path,
    staged_path: &Path,
    is_msi: bool,
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let pid = std::process::id();
    let current_exe = std::env::current_exe().map_err(|e| format!("获取当前程序路径失败: {e}"))?;
    let script_path = updates_dir.join("apply-update.ps1");
    let escape_ps = |p: &Path| p.display().to_string().replace('\'', "''");
    let script = if is_msi {
        format!(
            "$ErrorActionPreference='SilentlyContinue'\n\
             for($i=0;$i -lt 60;$i++){{ if(-not (Get-Process -Id {pid})){{ break }}; Start-Sleep -Milliseconds 300 }}\n\
             Start-Process msiexec.exe -ArgumentList '/i','\"{}\"' -Wait\n\
             Start-Process '{}'\n",
            escape_ps(staged_path),
            escape_ps(&current_exe)
        )
    } else {
        format!(
            "$ErrorActionPreference='Stop'\n\
             $pidToWait={pid}\n\
             for($i=0;$i -lt 60;$i++){{ if(-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)){{ break }}; Start-Sleep -Milliseconds 300 }}\n\
             $src='{}'\n\
             $dst='{}'\n\
             $bak=\"$dst.bak\"\n\
             if(Test-Path $bak){{ Remove-Item $bak -Force -ErrorAction SilentlyContinue }}\n\
             if(Test-Path $dst){{ Move-Item $dst $bak -Force }}\n\
             try {{\n\
               Move-Item $src $dst -Force\n\
               Remove-Item $bak -Force -ErrorAction SilentlyContinue\n\
             }} catch {{\n\
               if(Test-Path $bak){{ Move-Item $bak $dst -Force }}\n\
               throw\n\
             }}\n\
             Start-Process $dst\n",
            escape_ps(staged_path),
            escape_ps(&current_exe)
        )
    };
    std::fs::write(&script_path, script.as_bytes()).map_err(|e| format!("生成更新脚本失败: {e}"))?;
    std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
            &script_path.display().to_string(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("启动更新重启进程失败: {e}"))?;
    Ok(())
}

#[cfg(not(windows))]
fn apply_and_restart_windows(
    _updates_dir: &Path,
    _staged_path: &Path,
    _is_msi: bool,
) -> Result<(), String> {
    Err("自动替换更新仅支持 Windows 客户端".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compare_semver_orders_versions_correctly() {
        assert_eq!(compare_semver("1.0.0", "0.1.0"), Ordering::Greater);
        assert_eq!(compare_semver("v0.2.10", "v0.2.9"), Ordering::Greater);
        assert_eq!(compare_semver("v0.1.0", "0.1.0"), Ordering::Equal);
        assert_eq!(compare_semver("0.1.0-beta.1", "0.1.0"), Ordering::Less);
    }

    #[test]
    fn extracts_sha256_and_selects_windows_asset() {
        let hash = "a".repeat(64);
        let assets = vec![
            GitHubAsset {
                name: "MciiNodeHub-linux-amd64.tar.gz".into(),
                browser_download_url: "https://github.com/a/b/releases/download/v1.0.0/linux.tar.gz".into(),
                size: 100,
                digest: None,
            },
            GitHubAsset {
                name: "MciiNodeHub-windows-x64.exe".into(),
                browser_download_url: "https://github.com/a/b/releases/download/v1.0.0/win-x64.exe".into(),
                size: 2048,
                digest: Some(format!("sha256:{hash}")),
            },
        ];
        let picked = select_windows_asset(&assets).unwrap();
        assert_eq!(picked.name, "MciiNodeHub-windows-x64.exe");
        assert_eq!(
            clean_asset_sha256(picked.digest.as_deref(), ""),
            Some(hash)
        );
    }

    #[test]
    fn orders_download_sources_by_latency_and_preference() {
        let sources = vec![
            UpdateDownloadSource {
                id: "site".into(),
                name: "本站".into(),
                domain: "sub.mcii.cc".into(),
                url: "https://sub.mcii.cc/api/client/download/windows?direct=1".into(),
                kind: "server".into(),
                speed_limit_kbps: Some(1024),
            },
            UpdateDownloadSource {
                id: "cloudflare".into(),
                name: "Cloudflare".into(),
                domain: "dl.mcii.cc".into(),
                url: "https://dl.mcii.cc/releases/app.exe".into(),
                kind: "cdn".into(),
                speed_limit_kbps: None,
            },
        ];
        let probed = vec![
            UpdateMirrorProbe {
                id: "cloudflare".into(),
                name: "Cloudflare".into(),
                domain: "dl.mcii.cc".into(),
                url: "https://dl.mcii.cc/releases/app.exe".into(),
                kind: "cdn".into(),
                speed_limit_kbps: None,
                first_byte_ms: Some(18),
                elapsed_ms: Some(18),
            },
            UpdateMirrorProbe {
                id: "site".into(),
                name: "本站".into(),
                domain: "sub.mcii.cc".into(),
                url: "https://sub.mcii.cc/api/client/download/windows?direct=1".into(),
                kind: "server".into(),
                speed_limit_kbps: Some(1024),
                first_byte_ms: Some(120),
                elapsed_ms: Some(120),
            },
        ];
        let auto_order = order_download_candidates(sources.clone(), Some("auto"), &probed);
        assert_eq!(auto_order[0].id, "cloudflare");
        let manual_order = order_download_candidates(sources, Some("site"), &probed);
        assert_eq!(manual_order[0].id, "site");

        // Server/CDN always outranks GitHub mirror even if mirror responds slightly faster
        let mixed = vec![
            UpdateDownloadSource {
                id: "github".into(),
                name: "GitHub".into(),
                domain: "github.com".into(),
                url: "https://github.com/example/app.exe".into(),
                kind: "mirror".into(),
                speed_limit_kbps: None,
            },
            UpdateDownloadSource {
                id: "site".into(),
                name: "本站".into(),
                domain: "proxy.mcii.cc".into(),
                url: "https://proxy.mcii.cc/api/client/download/windows?direct=1".into(),
                kind: "server".into(),
                speed_limit_kbps: Some(1024),
            },
        ];
        let mixed_probed = vec![
            UpdateMirrorProbe {
                id: "github".into(),
                name: "GitHub".into(),
                domain: "github.com".into(),
                url: "https://github.com/example/app.exe".into(),
                kind: "mirror".into(),
                speed_limit_kbps: None,
                first_byte_ms: Some(15),
                elapsed_ms: Some(15),
            },
            UpdateMirrorProbe {
                id: "site".into(),
                name: "本站".into(),
                domain: "proxy.mcii.cc".into(),
                url: "https://proxy.mcii.cc/api/client/download/windows?direct=1".into(),
                kind: "server".into(),
                speed_limit_kbps: Some(1024),
                first_byte_ms: Some(90),
                elapsed_ms: Some(90),
            },
        ];
        assert_eq!(
            order_download_candidates(mixed, Some("auto"), &mixed_probed)[0].id,
            "site"
        );
    }
}
