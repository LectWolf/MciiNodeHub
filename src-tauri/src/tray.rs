use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};

use crate::api::AppState;
use crate::proxy::ProxyStatus;

struct TrayControls {
    pause: MenuItem<Wry>,
    rule: CheckMenuItem<Wry>,
    global: CheckMenuItem<Wry>,
    direct: CheckMenuItem<Wry>,
    system: CheckMenuItem<Wry>,
    tun: CheckMenuItem<Wry>,
}

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn install(app: &AppHandle, mode: &str) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "显示 MCII", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "启动代理", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let rule = CheckMenuItem::with_id(app, "rule", "规则", true, mode == "rule", None::<&str>)?;
    let global = CheckMenuItem::with_id(app, "global", "全局", true, mode == "global", None::<&str>)?;
    let direct = CheckMenuItem::with_id(app, "direct", "直连", true, mode == "direct", None::<&str>)?;
    let system = CheckMenuItem::with_id(app, "system", "系统代理", false, false, None::<&str>)?;
    let tun = CheckMenuItem::with_id(app, "tun", "虚拟网卡", false, false, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "退出 MCII", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &pause, &separator, &rule, &global, &direct, &system, &tun, &exit])?;
    let mut builder = TrayIconBuilder::with_id("mcii")
        .tooltip("MCII 节点共享")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let action = event.id().as_ref();
            match action {
                "open" => show_window(app),
                "exit" => app.exit(0),
                "pause" | "rule" | "global" | "direct" | "system" | "tun" => {
                    let app = app.clone();
                    let action = action.to_owned();
                    tauri::async_runtime::spawn(async move { tray_action(app, action).await; });
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
                show_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() { builder = builder.icon(icon.clone()); }
    builder.build(app)?;
    app.manage(TrayControls { pause, rule, global, direct, system, tun });
    Ok(())
}

async fn tray_action(app: AppHandle, action: String) {
    let state = app.state::<AppState>();
    let status = state.proxy.status(&state).await;
    let result = match action.as_str() {
        "pause" if status.running || status.paused => state.proxy.toggle_pause(&app, &state).await,
        "pause" => {
            show_window(&app);
            let _ = app.emit("mcii:tray-start", ());
            return;
        }
        "system" => state.proxy.set_system_proxy(&state, !status.system_proxy).await,
        "tun" => state.proxy.set_tun(&app, &state, !status.tun_enabled).await,
        _ => state.proxy.set_mode(&state, action).await,
    };
    match result {
        Ok(status) => publish_status(&app, status),
        Err(error) => {
            publish_status(&app, state.proxy.status(&state).await);
            show_window(&app);
            let message = if error == "TUN_REQUIRES_ADMIN" { "启用虚拟网卡需要管理员权限" } else { &error };
            let _ = app.emit("mcii:tray-error", message);
        }
    }
}

pub fn publish_status(app: &AppHandle, status: ProxyStatus) {
    if let Some(tray) = app.try_state::<TrayControls>() {
        let _ = tray.pause.set_text(if status.running { "暂停代理" } else if status.paused { "恢复代理" } else { "启动代理" });
        let _ = tray.rule.set_checked(status.mode == "rule");
        let _ = tray.global.set_checked(status.mode == "global");
        let _ = tray.direct.set_checked(status.mode == "direct");
        let _ = tray.system.set_enabled(status.running);
        let _ = tray.system.set_checked(status.system_proxy);
        let _ = tray.tun.set_enabled(status.running);
        let _ = tray.tun.set_checked(status.tun_enabled);
    }
    let _ = app.emit("mcii:proxy-stats", status);
}
