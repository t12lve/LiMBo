//! Handles single-instance coordination and `limbo://` deep-link forwarding over a Windows
//! Named Pipe (`\\.\pipe\limbo-single-instance`).

use std::sync::Arc;

const PIPE_NAME: &str = r"\\.\pipe\limbo-single-instance";

/// Returns `true` if another LiMBo instance is already running and received our wake-up signal.
/// In that case the caller should exit immediately.
pub fn try_forward_to_running_instance() -> bool {
    #[cfg(windows)]
    {
        use std::io::Write;
        if let Ok(mut client) = std::fs::OpenOptions::new().write(true).open(PIPE_NAME) {
            let msg = std::env::args()
                .find(|a| a.starts_with("limbo://") || a == "--show")
                .unwrap_or_else(|| "--show".to_string());
            let _ = client.write_all(msg.as_bytes());
            let _ = client.flush();
            return true;
        }
    }
    false
}

/// Spawns the named-pipe listener on the tokio runtime so secondary launches (`--show` or
/// `limbo://open`) wake up and focus the already-running window.
pub fn spawn_single_instance_listener(on_show: Arc<dyn Fn() + Send + Sync>) {
    #[cfg(windows)]
    tokio::spawn(async move {
        use tokio::io::AsyncReadExt;
        use tokio::net::windows::named_pipe::ServerOptions;

        loop {
            let mut server = match ServerOptions::new().create(PIPE_NAME) {
                Ok(s) => s,
                Err(err) => {
                    eprintln!("protocol: failed to create named pipe: {err}");
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
            };

            if server.connect().await.is_err() {
                continue;
            }

            let mut buf = [0u8; 512];
            let n = server.read(&mut buf).await.unwrap_or(0);
            let msg = String::from_utf8_lossy(&buf[..n]).trim().to_string();
            if msg.is_empty() || msg.starts_with("limbo://") || msg == "--show" {
                on_show();
            }
        }
    });

    #[cfg(not(windows))]
    let _ = on_show;
}
