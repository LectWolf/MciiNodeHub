use std::collections::{BTreeMap, HashSet};
use std::net::{IpAddr, Ipv4Addr};
use std::time::Duration;

use base64::engine::general_purpose::{STANDARD, URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine;
use percent_encoding::percent_decode_str;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};
use sha2::{Digest, Sha256};
use tokio::net::lookup_host;
use url::Url;

pub const MAX_BODY: usize = 32 * 1024 * 1024;
const MAX_NODES: usize = 100_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NormalizedNode {
    pub id: String,
    pub config: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NormalizedResult {
    pub nodes: Vec<NormalizedNode>,
    pub skipped: usize,
    pub filtered: usize,
    pub duplicates: usize,
}

fn is_supported_protocol(proto: &str) -> bool {
    matches!(
        proto,
        "ss" | "ssr"
            | "vmess"
            | "vless"
            | "trojan"
            | "hysteria"
            | "hysteria2"
            | "tuic"
            | "wireguard"
            | "socks5"
            | "http"
            | "snell"
            | "ssh"
            | "mieru"
            | "anytls"
            | "masque"
            | "openvpn"
    )
}

fn is_prohibited_key(key: &str, depth: usize) -> bool {
    let lower = key.to_ascii_lowercase();
    if matches!(
        key,
        "__proto__" | "constructor" | "prototype" | "interface-name" | "routing-mark"
    ) {
        return true;
    }
    let words = ["path", "file", "script", "provider", "providers", "command"];
    let matched = lower
        .split(['-', '_'])
        .any(|segment| words.contains(&segment));
    matched && !(key == "path" && depth <= 2)
}

fn inspect_value(value: &Value, depth: usize) -> Result<(), String> {
    if depth > 12 {
        return Err("节点配置嵌套过深".to_string());
    }
    match value {
        Value::Array(items) => {
            for item in items {
                inspect_value(item, depth + 1)?;
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                if is_prohibited_key(k, depth) {
                    return Err("节点包含本地文件引用或系统配置".to_string());
                }
                inspect_value(v, depth + 1)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn stable_value(value: &Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(stable_value).collect()),
        Value::Object(map) => {
            let mut sorted: BTreeMap<String, Value> = BTreeMap::new();
            for (k, v) in map {
                sorted.insert(k.clone(), stable_value(v));
            }
            let mut out = Map::new();
            for (k, v) in sorted {
                out.insert(k, v);
            }
            Value::Object(out)
        }
        _ => value.clone(),
    }
}

pub fn fingerprint(config: &Map<String, Value>) -> Result<String, String> {
    let mut parameters = Map::new();
    for (k, v) in config {
        if k != "name" {
            parameters.insert(k.clone(), v.clone());
        }
    }
    let canonical = serde_json::to_string(&stable_value(&Value::Object(parameters)))
        .map_err(|e| format!("序列化节点参数失败: {e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(canonical.as_bytes());
    Ok(hex::encode(hasher.finalize()))
}

fn decode_b64_flexible(raw: &str) -> Result<Vec<u8>, String> {
    let cleaned: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    if let Ok(bytes) = STANDARD.decode(&cleaned) {
        return Ok(bytes);
    }
    if let Ok(bytes) = URL_SAFE.decode(&cleaned) {
        return Ok(bytes);
    }
    if let Ok(bytes) = URL_SAFE_NO_PAD.decode(&cleaned) {
        return Ok(bytes);
    }
    let mut padded = cleaned.replace('-', "+").replace('_', "/");
    while padded.len() % 4 != 0 {
        padded.push('=');
    }
    STANDARD
        .decode(&padded)
        .map_err(|_| "Base64 解码失败".to_string())
}

fn decode_percent(raw: &str) -> String {
    percent_decode_str(raw).decode_utf8_lossy().into_owned()
}

fn parse_port_val(v: Option<&Value>) -> Option<i64> {
    match v? {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        Value::String(s) => s.trim().parse::<i64>().ok(),
        _ => None,
    }
}

fn yaml_to_json(val: serde_yaml::Value) -> Result<Value, String> {
    match val {
        serde_yaml::Value::Null => Ok(Value::Null),
        serde_yaml::Value::Bool(b) => Ok(Value::Bool(b)),
        serde_yaml::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Ok(Value::Number(Number::from(i)))
            } else if let Some(u) = n.as_u64() {
                Ok(Value::Number(Number::from(u)))
            } else if let Some(f) = n.as_f64() {
                Number::from_f64(f)
                    .map(Value::Number)
                    .ok_or_else(|| "无效浮点数".to_string())
            } else {
                Err("无效数值".to_string())
            }
        }
        serde_yaml::Value::String(s) => Ok(Value::String(s)),
        serde_yaml::Value::Sequence(seq) => {
            let mut arr = Vec::with_capacity(seq.len());
            for item in seq {
                arr.push(yaml_to_json(item)?);
            }
            Ok(Value::Array(arr))
        }
        serde_yaml::Value::Mapping(mapping) => {
            let mut map = Map::new();
            for (k, v) in mapping {
                let key = match k {
                    serde_yaml::Value::String(s) => s,
                    serde_yaml::Value::Number(n) => n.to_string(),
                    serde_yaml::Value::Bool(b) => b.to_string(),
                    _ => return Err("YAML 键必须为标量".to_string()),
                };
                map.insert(key, yaml_to_json(v)?);
            }
            Ok(Value::Object(map))
        }
        serde_yaml::Value::Tagged(tagged) => yaml_to_json(tagged.value),
    }
}

fn decode_b64_text(raw: &str) -> Result<String, String> {
    decode_b64_flexible(raw).map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

fn extract_clash_proxies_yaml(text: &str) -> Option<String> {
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.iter().position(|line| {
        let trimmed = line.trim_end();
        trimmed.starts_with("proxies:") || trimmed.starts_with("Proxy:")
    })?;
    let mut block = vec!["proxies:".to_string()];
    for line in &lines[start + 1..] {
        let bytes = line.as_bytes();
        let starts_top_key = bytes
            .first()
            .is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
            && line.contains(':');
        if starts_top_key {
            break;
        }
        block.push((*line).to_string());
    }
    Some(block.join("\n"))
}

fn parse_share_link(line: &str) -> Result<Map<String, Value>, String> {
    if let Some(rest) = line.strip_prefix("ssr://") {
        let decoded = decode_b64_text(rest)?;
        let (main, query_str) = match decoded.split_once("/?") {
            Some((m, q)) => (m, q),
            None => (decoded.as_str(), ""),
        };
        let parts: Vec<&str> = main.split(':').collect();
        if parts.len() < 6 {
            return Err("无效 SSR 链接".to_string());
        }
        let n = parts.len();
        let password = decode_b64_text(parts[n - 1]).unwrap_or_default();
        let obfs = parts[n - 2];
        let cipher = parts[n - 3];
        let protocol = parts[n - 4];
        let port = parts[n - 5].parse::<i64>().map_err(|_| "无效 SSR 端口")?;
        let server = parts[..n - 5]
            .join(":")
            .trim_start_matches('[')
            .trim_end_matches(']')
            .to_string();

        let qmap: BTreeMap<String, String> = url::form_urlencoded::parse(query_str.as_bytes())
            .into_owned()
            .collect();
        let remarks = qmap
            .get("remarks")
            .and_then(|v| decode_b64_text(v).ok())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| server.clone());

        let mut config = Map::new();
        config.insert("name".into(), Value::String(remarks));
        config.insert("type".into(), Value::String("ssr".into()));
        config.insert("server".into(), Value::String(server));
        config.insert("port".into(), Value::Number(Number::from(port)));
        config.insert("cipher".into(), Value::String(cipher.to_string()));
        config.insert("password".into(), Value::String(password));
        config.insert("protocol".into(), Value::String(protocol.to_string()));
        config.insert("obfs".into(), Value::String(obfs.to_string()));
        if let Some(op) = qmap
            .get("obfsparam")
            .and_then(|v| decode_b64_text(v).ok())
            .filter(|s| !s.is_empty())
        {
            config.insert("obfs-param".into(), Value::String(op));
        }
        if let Some(pp) = qmap
            .get("protoparam")
            .and_then(|v| decode_b64_text(v).ok())
            .filter(|s| !s.is_empty())
        {
            config.insert("protocol-param".into(), Value::String(pp));
        }
        return Ok(config);
    }

    if let Some(rest) = line.strip_prefix("vmess://") {
        let decoded = decode_b64_flexible(rest)?;
        let data: Value = serde_json::from_slice(&decoded).map_err(|_| "无效 vmess 链接")?;
        let obj = data.as_object().ok_or("无效 vmess 对象")?;
        let mut config = Map::new();
        config.insert("name".into(), obj.get("ps").cloned().unwrap_or(Value::Null));
        config.insert("type".into(), Value::String("vmess".into()));
        config.insert(
            "server".into(),
            obj.get("add").cloned().unwrap_or(Value::Null),
        );
        let port = parse_port_val(obj.get("port")).ok_or("无效 vmess 端口")?;
        config.insert("port".into(), Value::Number(Number::from(port)));
        config.insert("uuid".into(), obj.get("id").cloned().unwrap_or(Value::Null));
        let aid = parse_port_val(obj.get("aid")).unwrap_or(0);
        config.insert("alterId".into(), Value::Number(Number::from(aid)));
        config.insert("cipher".into(), Value::String("auto".into()));
        let net = obj.get("net").and_then(|v| v.as_str()).unwrap_or("tcp");
        config.insert("network".into(), Value::String(net.to_string()));
        let tls = obj.get("tls").and_then(|v| v.as_str()) == Some("tls");
        config.insert("tls".into(), Value::Bool(tls));
        if let Some(sni) = obj
            .get("sni")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            config.insert("servername".into(), Value::String(sni.to_string()));
        }
        if net == "ws" {
            let mut ws = Map::new();
            let path = obj
                .get("path")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("/");
            ws.insert("path".into(), Value::String(path.to_string()));
            let mut headers = Map::new();
            if let Some(host) = obj
                .get("host")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                headers.insert("Host".into(), Value::String(host.to_string()));
            }
            ws.insert("headers".into(), Value::Object(headers));
            config.insert("ws-opts".into(), Value::Object(ws));
        }
        if net == "grpc" {
            let mut grpc = Map::new();
            let sname = obj.get("path").and_then(|v| v.as_str()).unwrap_or("");
            grpc.insert("grpc-service-name".into(), Value::String(sname.to_string()));
            config.insert("grpc-opts".into(), Value::Object(grpc));
        }
        return Ok(config);
    }

    let url = Url::parse(line).map_err(|_| "无效分享链接")?;
    let mut kind = url.scheme().to_ascii_lowercase();
    if kind == "hy2" {
        kind = "hysteria2".into();
    } else if kind == "socks" {
        kind = "socks5".into();
    } else if kind == "https" {
        kind = "http".into();
    }

    let auth = decode_percent(url.username());
    let password = decode_percent(url.password().unwrap_or(""));
    let name = decode_percent(url.fragment().unwrap_or(""));
    let host = url
        .host_str()
        .unwrap_or("")
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    let default_port = if url.scheme() == "http" { 80 } else { 443 };
    let port = url.port().unwrap_or(default_port) as i64;

    let mut config = Map::new();
    config.insert("name".into(), Value::String(name));
    config.insert("type".into(), Value::String(kind.clone()));
    config.insert("server".into(), Value::String(host));
    config.insert("port".into(), Value::Number(Number::from(port)));

    let query: BTreeMap<String, String> = url.query_pairs().into_owned().collect();

    if kind == "ss" {
        if query.contains_key("plugin") {
            return Err("带插件的 SS 请使用 Clash YAML".to_string());
        }
        if config
            .get("server")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .is_empty()
            || (url.port().is_none() && url.username().is_empty())
        {
            let body = line
                .strip_prefix("ss://")
                .unwrap_or("")
                .split(['?', '#'])
                .next()
                .unwrap_or("");
            let decoded =
                String::from_utf8(decode_b64_flexible(body)?).map_err(|_| "无效 SS 链接")?;
            let at = decoded.rfind('@').ok_or("无效 SS 链接")?;
            if at < 1 {
                return Err("无效 SS 链接".to_string());
            }
            let encoded_auth = URL_SAFE_NO_PAD.encode(decoded[..at].as_bytes());
            let frag = url.fragment().map(|f| format!("#{f}")).unwrap_or_default();
            return parse_share_link(&format!("ss://{encoded_auth}@{}{frag}", &decoded[at + 1..]));
        }
        let key = if !password.is_empty() {
            format!("{auth}:{password}")
        } else {
            String::from_utf8(decode_b64_flexible(&auth)?).map_err(|_| "无效 SS 密钥")?
        };
        let colon = key.find(':').ok_or("无效 SS 密钥")?;
        if colon < 1 {
            return Err("无效 SS 密钥".to_string());
        }
        config.insert("cipher".into(), Value::String(key[..colon].to_string()));
        config.insert(
            "password".into(),
            Value::String(key[colon + 1..].to_string()),
        );
    } else if kind == "vless" {
        config.insert("uuid".into(), Value::String(auth));
        if let Some(flow) = query.get("flow").filter(|s| !s.is_empty()) {
            config.insert("flow".into(), Value::String(flow.clone()));
        }
        let sec = query.get("security").map(String::as_str).unwrap_or("");
        config.insert("tls".into(), Value::Bool(matches!(sec, "tls" | "reality")));
        if sec == "reality" {
            let mut reality = Map::new();
            reality.insert(
                "public-key".into(),
                query
                    .get("pbk")
                    .cloned()
                    .map(Value::String)
                    .unwrap_or(Value::Null),
            );
            reality.insert(
                "short-id".into(),
                Value::String(query.get("sid").cloned().unwrap_or_default()),
            );
            config.insert("reality-opts".into(), Value::Object(reality));
        }
    } else if kind == "tuic" {
        config.insert("uuid".into(), Value::String(auth));
        if !password.is_empty() {
            config.insert("password".into(), Value::String(password));
        }
        if let Some(cc) = query.get("congestion_control").filter(|s| !s.is_empty()) {
            config.insert("congestion-controller".into(), Value::String(cc.clone()));
        }
        if let Some(udp) = query.get("udp_relay_mode").filter(|s| !s.is_empty()) {
            config.insert("udp-relay-mode".into(), Value::String(udp.clone()));
        }
        if let Some(alpn) = query.get("alpn").filter(|s| !s.is_empty()) {
            let arr: Vec<Value> = alpn
                .split(',')
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .map(|s| Value::String(s.to_string()))
                .collect();
            if !arr.is_empty() {
                config.insert("alpn".into(), Value::Array(arr));
            }
        }
        if query.get("disable_sni").map(String::as_str) == Some("1") {
            config.insert("disable-sni".into(), Value::Bool(true));
        }
    } else if matches!(kind.as_str(), "trojan" | "hysteria2" | "anytls") {
        let pw = if !password.is_empty() {
            format!("{auth}:{password}")
        } else {
            auth
        };
        config.insert("password".into(), Value::String(pw));
        if let Some(obfs) = query.get("obfs").filter(|s| !s.is_empty()) {
            config.insert("obfs".into(), Value::String(obfs.clone()));
        }
        if let Some(obfs_pw) = query.get("obfs-password").filter(|s| !s.is_empty()) {
            config.insert("obfs-password".into(), Value::String(obfs_pw.clone()));
        }
        if kind == "trojan" {
            config.insert("tls".into(), Value::Bool(true));
        }
    } else if matches!(kind.as_str(), "http" | "socks5" | "ssh") {
        if !auth.is_empty() {
            config.insert("username".into(), Value::String(auth));
        }
        if !password.is_empty() {
            config.insert("password".into(), Value::String(password));
        }
        if url.scheme() == "https" {
            config.insert("tls".into(), Value::Bool(true));
        }
    } else {
        return Err("此分享链接请转换为 Clash YAML".to_string());
    }

    if let Some(sni) = query.get("sni").filter(|s| !s.is_empty()) {
        let key = if kind == "vless" { "servername" } else { "sni" };
        config.insert(key.into(), Value::String(sni.clone()));
    }
    if let Some(fp) = query.get("fp").filter(|s| !s.is_empty()) {
        config.insert("client-fingerprint".into(), Value::String(fp.clone()));
    }
    if matches!(
        query.get("allowInsecure").map(String::as_str),
        Some("1" | "true")
    ) || matches!(
        query.get("allow_insecure").map(String::as_str),
        Some("1" | "true")
    ) || query.get("insecure").map(String::as_str) == Some("1")
    {
        config.insert("skip-cert-verify".into(), Value::Bool(true));
    }
    if let Some(net) = query.get("type").filter(|s| !s.is_empty()) {
        config.insert("network".into(), Value::String(net.clone()));
        if net == "ws" {
            let mut ws = Map::new();
            let path = query
                .get("path")
                .filter(|s| !s.is_empty())
                .map(String::as_str)
                .unwrap_or("/");
            ws.insert("path".into(), Value::String(path.to_string()));
            let mut headers = Map::new();
            if let Some(host) = query.get("host").filter(|s| !s.is_empty()) {
                headers.insert("Host".into(), Value::String(host.clone()));
            }
            ws.insert("headers".into(), Value::Object(headers));
            config.insert("ws-opts".into(), Value::Object(ws));
        }
        if net == "grpc" {
            let mut grpc = Map::new();
            grpc.insert(
                "grpc-service-name".into(),
                Value::String(query.get("serviceName").cloned().unwrap_or_default()),
            );
            config.insert("grpc-opts".into(), Value::Object(grpc));
        }
    }

    Ok(config)
}

fn starts_with_scheme(text: &str) -> bool {
    let Some(idx) = text.find("://") else {
        return false;
    };
    idx > 0 && text[..idx].bytes().all(|b| b.is_ascii_alphanumeric())
}

fn looks_like_yaml_or_json(text: &str) -> bool {
    text.starts_with("proxies:")
        || text.starts_with("Proxy:")
        || text.starts_with("port:")
        || text.starts_with("mixed-port:")
        || text.starts_with("socks-port:")
        || text.starts_with("allow-lan:")
        || text.starts_with('[')
        || text.starts_with('{')
        || text.starts_with('-')
}

pub const DEFAULT_FILTER_KEYWORDS: &[&str] = &[
    "剩余流量",
    "剩余套餐",
    "流量剩余",
    "套餐到期",
    "到期时间",
    "到期日期",
    "过期时间",
    "距离下次重置",
    "下次重置",
    "机场官网",
    "续费提醒",
    "traffic left",
    "remaining traffic",
    "expire date",
    "subscription expires",
];

pub fn normalize_nodes(input: &str) -> Result<NormalizedResult, String> {
    normalize_with_keywords(input, &[])
}

pub fn normalize_with_keywords(
    input: &str,
    keywords: &[String],
) -> Result<NormalizedResult, String> {
    if input.trim().is_empty() {
        return Err("上游订阅返回内容为空".to_string());
    }
    if input.len() > MAX_BODY {
        return Err("上游订阅超过 32 MiB".to_string());
    }
    let text = input.trim_start_matches('\u{FEFF}').trim();

    let mut raw: Option<Vec<Value>> = None;
    if !starts_with_scheme(text) {
        let parsed = serde_yaml::from_str::<serde_yaml::Value>(text)
            .map_err(|_| "订阅 YAML 或 JSON 格式有误".to_string())
            .and_then(yaml_to_json);
        match parsed {
            Ok(Value::Array(items)) => raw = Some(items),
            Ok(Value::Object(map)) => {
                if let Some(Value::Array(items)) = map.get("proxies").or_else(|| map.get("Proxy")) {
                    raw = Some(items.clone());
                }
            }
            Ok(_) => {}
            Err(err) => {
                if let Some(fallback) = extract_clash_proxies_yaml(text) {
                    if let Some(Value::Object(map)) = serde_yaml::from_str::<serde_yaml::Value>(&fallback)
                        .ok()
                        .and_then(|v| yaml_to_json(v).ok())
                    {
                        if let Some(Value::Array(items)) = map.get("proxies") {
                            raw = Some(items.clone());
                        }
                    }
                }
                if raw.is_none() && looks_like_yaml_or_json(text) {
                    return Err(err);
                }
            }
        }
    }

    let entries: Vec<Value> = match raw {
        Some(items) => items,
        None => {
            let links = if text.contains("://") {
                text.to_string()
            } else {
                let bytes = decode_b64_flexible(text)
                    .map_err(|_| "没有可识别的节点。请提供 Clash YAML、JSON 或受支持的分享链接")?;
                String::from_utf8_lossy(&bytes).into_owned()
            };
            links
                .lines()
                .map(|line| line.trim())
                .filter(|line| !line.is_empty() && !line.starts_with('#'))
                .map(|line| Value::String(line.to_string()))
                .collect()
        }
    };

    if entries.len() > MAX_NODES {
        return Err("单份来源最多支持 50000 个条目".to_string());
    }

    let mut seen: HashSet<String> = HashSet::new();
    let mut nodes: Vec<NormalizedNode> = Vec::new();
    let mut skipped = 0usize;
    let mut filtered = 0usize;
    let total_entries = entries.len();

    for entry in entries {
        let parsed_obj: Result<Map<String, Value>, ()> = (|| {
            let mut map = match entry {
                Value::String(s) => parse_share_link(&s).map_err(|_| ())?,
                Value::Object(obj) => obj,
                _ => return Err(()),
            };
            let proto = map.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let server = map
                .get("server")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let has_dialer = map
                .get("dialer-proxy")
                .map(|v| match v {
                    Value::Null => false,
                    Value::Bool(b) => *b,
                    Value::String(s) => !s.is_empty(),
                    _ => true,
                })
                .unwrap_or(false);
            if !is_supported_protocol(proto) || server.is_empty() || has_dialer {
                return Err(());
            }
            inspect_value(&Value::Object(map.clone()), 0).map_err(|_| ())?;

            let server_clean = server
                .strip_prefix('[')
                .and_then(|s| s.strip_suffix(']'))
                .unwrap_or(&server)
                .to_string();
            let port = parse_port_val(map.get("port")).ok_or(())?;
            if !(1..=65535).contains(&port) {
                return Err(());
            }
            let raw_name = match map.get("name") {
                Some(Value::String(s)) => s.trim().to_string(),
                Some(Value::Number(n)) => n.to_string(),
                Some(Value::Bool(b)) => b.to_string(),
                _ => String::new(),
            };
            let mut clean_name: String = if raw_name.is_empty() {
                server_clean.clone()
            } else {
                raw_name.chars().take(200).collect()
            };
            if clean_name.is_empty() {
                clean_name = server_clean.clone();
            }

            map.insert("server".into(), Value::String(server_clean));
            map.insert("port".into(), Value::Number(Number::from(port)));
            map.insert("name".into(), Value::String(clean_name));
            Ok(map)
        })();

        match parsed_obj {
            Ok(config_map) => {
                let name = config_map
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_lowercase();
                if keywords.iter().any(|word| name.contains(word)) {
                    filtered += 1;
                    continue;
                }
                if let Ok(id) = fingerprint(&config_map) {
                    if seen.insert(id.clone()) {
                        nodes.push(NormalizedNode {
                            id,
                            config: Value::Object(config_map),
                        });
                    }
                } else {
                    skipped += 1;
                }
            }
            Err(()) => skipped += 1,
        }
    }

    if nodes.is_empty() {
        return Err("没有可识别的节点。请提供 Clash YAML、JSON 或受支持的分享链接".to_string());
    }

    let duplicates = total_entries - skipped - filtered - nodes.len();
    Ok(NormalizedResult {
        nodes,
        skipped,
        filtered,
        duplicates,
    })
}

pub fn signature_of(nodes: &[NormalizedNode]) -> Result<String, String> {
    let serialized =
        serde_json::to_string(nodes).map_err(|e| format!("序列化节点摘要失败: {e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(serialized.as_bytes());
    Ok(hex::encode(hasher.finalize()))
}

pub fn export_yaml(configs: &[Value]) -> Result<String, String> {
    let mut names: HashSet<String> = ["MCII 订阅", "DIRECT", "REJECT", "PASS", "COMPATIBLE"]
        .into_iter()
        .map(ToString::to_string)
        .collect();
    let mut proxies: Vec<Value> = Vec::with_capacity(configs.len());
    let mut group_names: Vec<Value> = Vec::with_capacity(configs.len());

    for config in configs {
        let mut obj = config.as_object().cloned().ok_or("节点格式有误")?;
        let base = obj
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("节点")
            .to_string();
        let mut name = base.clone();
        let mut counter = 2usize;
        while names.contains(&name) {
            name = format!("{base} ({counter})");
            counter += 1;
        }
        names.insert(name.clone());
        obj.insert("name".into(), Value::String(name.clone()));
        proxies.push(Value::Object(obj));
        group_names.push(Value::String(name));
    }

    let mut group = Map::new();
    group.insert("name".into(), Value::String("MCII 订阅".into()));
    group.insert("type".into(), Value::String("select".into()));
    group.insert("proxies".into(), Value::Array(group_names));

    let mut doc = Map::new();
    doc.insert("proxies".into(), Value::Array(proxies));
    doc.insert(
        "proxy-groups".into(),
        Value::Array(vec![Value::Object(group)]),
    );
    doc.insert(
        "rules".into(),
        Value::Array(vec![Value::String("MATCH,MCII 订阅".into())]),
    );

    serde_yaml::to_string(&Value::Object(doc)).map_err(|e| format!("生成 YAML 失败: {e}"))
}

pub fn validated_upstream(raw: &str) -> Result<Url, String> {
    if raw.len() > 8000 {
        return Err("订阅地址无效".to_string());
    }
    let mut url = Url::parse(raw).map_err(|_| "订阅地址无效".to_string())?;
    let scheme_ok = matches!(url.scheme(), "https" | "http");
    let port_ok = match url.port() {
        None | Some(80) | Some(443) => true,
        Some(p) => p >= 1024,
    };
    if !scheme_ok || !url.username().is_empty() || url.password().is_some() || !port_ok {
        return Err("请使用公网 HTTP/HTTPS 订阅地址".to_string());
    }
    url.set_fragment(None);
    Ok(url)
}

fn is_public_unicast_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_multicast()
        || ip.is_unspecified()
        || (o[0] == 100 && (o[1] & 0b1100_0000) == 64) // CGNAT 100.64.0.0/10
        || (o[0] == 192 && o[1] == 0 && o[2] == 0)
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
        || o[0] >= 240)
}

fn is_public_unicast_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_unicast_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_public_unicast_v4(mapped);
            }
            let seg = v6.segments();
            let unique_local = (seg[0] & 0xfe00) == 0xfc00;
            let link_local = (seg[0] & 0xffc0) == 0xfe80;
            let doc = seg[0] == 0x2001 && seg[1] == 0x0db8;
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || unique_local
                || link_local
                || doc)
        }
    }
}

pub async fn fetch_upstream(raw: &str) -> Result<(String, Option<Value>), String> {
    let mut current = validated_upstream(raw)?;

    for _hop in 0..4 {
        let host = current
            .host_str()
            .ok_or("订阅地址无效")?
            .trim_start_matches('[')
            .trim_end_matches(']')
            .to_string();
        let port = current.port_or_known_default().unwrap_or(443);

        let ips: Vec<IpAddr> = if let Ok(ip) = host.parse::<IpAddr>() {
            vec![ip]
        } else {
            let addrs =
                tokio::time::timeout(Duration::from_secs(4), lookup_host((host.as_str(), port)))
                    .await
                    .map_err(|_| "上游订阅拉取失败或超时".to_string())?
                    .map_err(|_| "上游订阅拉取失败或超时".to_string())?;
            addrs.map(|a| a.ip()).collect()
        };

        if ips.is_empty() || ips.iter().any(|ip| !is_public_unicast_ip(*ip)) {
            return Err("来源必须使用公网地址".to_string());
        }
        let chosen = ips
            .iter()
            .copied()
            .find(|ip| ip.is_ipv4())
            .unwrap_or(ips[0]);

        let client = reqwest::Client::builder()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(20))
            .resolve(&host, std::net::SocketAddr::new(chosen, port))
            .build()
            .map_err(|_| "上游订阅拉取失败或超时".to_string())?;

        let mut resp = client
            .get(current.clone())
            .header("User-Agent", "clash.meta")
            .header("Accept", "text/plain, application/yaml, application/json")
            .send()
            .await
            .map_err(|_| "上游订阅拉取失败或超时".to_string())?;

        let code = resp.status().as_u16();
        if matches!(code, 301 | 302 | 303 | 307 | 308) {
            let location = resp
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| format!("上游返回 HTTP {code}"))?;
            let next_url = current
                .join(location)
                .map_err(|_| "订阅地址无效".to_string())?;
            current = validated_upstream(next_url.as_str())?;
            continue;
        }
        if code != 200 {
            return Err(format!("上游返回 HTTP {code}"));
        }

        let quota = resp
            .headers()
            .get("subscription-userinfo")
            .and_then(|header| header.to_str().ok())
            .and_then(parse_quota);
        let mut buf = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|_| "上游订阅拉取失败或超时".to_string())?
        {
            if buf.len() + chunk.len() > MAX_BODY {
                return Err("上游订阅超过 32 MiB".to_string());
            }
            buf.extend_from_slice(&chunk);
        }
        return Ok((String::from_utf8_lossy(&buf).into_owned(), quota));
    }
    Err("上游跳转次数过多".to_string())
}

fn parse_quota(header: &str) -> Option<Value> {
    if header.len() > 512 {
        return None;
    }
    let fields: BTreeMap<_, _> = header
        .split(';')
        .filter_map(|pair| {
            let (key, value) = pair.trim().split_once('=')?;
            let number = value.parse::<u64>().ok()?;
            (number <= 9_007_199_254_740_991).then_some((key.to_ascii_lowercase(), number))
        })
        .collect();
    let mut result = Map::new();
    if let Some(&total) = fields.get("total") {
        if total > 0 {
            let up = fields.get("upload").copied().unwrap_or(0);
            let down = fields.get("download").copied().unwrap_or(0);
            result.insert("totalBytes".into(), Value::from(total));
            result.insert(
                "remainingBytes".into(),
                Value::from(total.saturating_sub(up).saturating_sub(down)),
            );
        }
    }
    if let Some(&expires) = fields
        .get("expire")
        .filter(|value| (1..=253402300799).contains(*value))
    {
        result.insert("expiresAt".into(), Value::from(expires));
    }
    (!result.is_empty()).then_some(Value::Object(result))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_dedups_and_exports() {
        let input = r#"[
          {"name":"Local sample","type":"ss","server":"sample.example","port":443,"cipher":"aes-128-gcm","password":"fixture"},
          {"name":"Renamed","type":"ss","server":"sample.example","port":443,"cipher":"aes-128-gcm","password":"fixture"},
          {"name":"Local sample","type":"ss","server":"sample.example","port":444,"cipher":"aes-128-gcm","password":"fixture"},
          {"name":"Bad","type":"ss","server":"sample.example","port":445,"certificate-path":"private.pem"}
        ]"#;
        let parsed = normalize_nodes(input).unwrap();
        assert_eq!(parsed.nodes.len(), 2);
        assert_eq!(parsed.duplicates, 1);
        assert_eq!(parsed.skipped, 1);
        let yaml = export_yaml(
            &parsed
                .nodes
                .iter()
                .map(|n| n.config.clone())
                .collect::<Vec<_>>(),
        )
        .unwrap();
        assert!(yaml.contains("Local sample (2)"));
    }

    #[test]
    fn parses_ssr_tuic_and_full_clash_config() {
        let ssr_inner = format!(
            "ssr.example:8443:auth_aes128_md5:aes-128-cfb:tls1.2_ticket_auth:{}?obfsparam={}&remarks={}",
            URL_SAFE_NO_PAD.encode(b"pass123"),
            URL_SAFE_NO_PAD.encode(b"cf.example"),
            URL_SAFE_NO_PAD.encode("香港 SSR".as_bytes())
        );
        // ssr format uses /?
        let ssr_inner = ssr_inner.replace('?', "/?");
        let ssr_link = format!("ssr://{}", URL_SAFE_NO_PAD.encode(ssr_inner.as_bytes()));
        let parsed_links = normalize_nodes(&format!(
            "{ssr_link}\ntuic://5fac9665-9db4-46dd-953a-d72fb7bedf6c:tuicpw@tuic.example:443?sni=tuic.example&congestion_control=bbr#TUIC节点"
        ))
        .unwrap();
        assert_eq!(parsed_links.nodes.len(), 2);
        assert_eq!(parsed_links.nodes[0].config["type"], "ssr");
        assert_eq!(parsed_links.nodes[0].config["name"], "香港 SSR");
        assert_eq!(parsed_links.nodes[1].config["type"], "tuic");

        let clash_yaml = "port: 7890\nsocks-port: 7891\nallow-lan: false\nmode: Rule\nlog-level: info\nexternal-controller: 127.0.0.1:9090\nproxies:\n  - { name: ClashNode, type: trojan, server: c.example, port: 443, password: abc }\nproxy-groups:\n  - { name: PROXY, type: select, proxies: [ClashNode] }\nrules:\n  - MATCH,PROXY\n";
        let parsed_clash = normalize_nodes(clash_yaml).unwrap();
        assert_eq!(parsed_clash.nodes.len(), 1);
        assert_eq!(parsed_clash.nodes[0].config["name"], "ClashNode");
    }

    #[test]
    fn parses_vless_share_link_and_rejects_local_ips() {
        let parsed = normalize_nodes("vless://5fac9665-9db4-46dd-953a-d72fb7bedf6c@x.example:443?security=tls&type=ws&path=%2Fx#Example").unwrap();
        assert_eq!(parsed.nodes[0].config["ws-opts"]["path"], "/x");
        assert!(!is_public_unicast_ip("127.0.0.1".parse().unwrap()));
        assert!(!is_public_unicast_ip("::ffff:127.0.0.1".parse().unwrap()));
        assert!(is_public_unicast_ip("1.1.1.1".parse().unwrap()));
    }
}
