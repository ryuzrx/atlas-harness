//! Starts the Atlas engine (the local Python service) and waits for its port.
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

pub struct Engine {
    pub port: u16,
    pub token: String,
    child: Child,
    pub log: PathBuf,
}

/// Where the UI, the engine and its Python packages are.
pub struct Parts {
    pub ui: PathBuf,
    pub backend: PathBuf,
    pub pylib: Option<PathBuf>,
}

impl Parts {
    /// Inside the built app, or in the repository while developing.
    pub fn find(resources: &Path) -> Parts {
        if resources.join("backend/atlas/main.py").is_file() {
            return Parts { ui: resources.join("ui"), backend: resources.join("backend"), pylib: Some(resources.join("pylib")) };
        }
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        Parts { ui: repo.join("apps/desktop/dist"), backend: repo.join("backend"), pylib: None }
    }
}

const BOOT: &str = "import sys, runpy; n = int(sys.argv[1]); sys.path[:0] = sys.argv[2:2 + n]; del sys.argv[1:2 + n]; runpy.run_module('atlas.main', run_name='__main__')";

fn token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// The page's saved layout belongs to its address, so the same port is used again when it's free.
fn usual_port(data: &Path) -> u16 {
    fs::read_to_string(data.join("port")).ok().and_then(|p| p.trim().parse().ok())
        .filter(|p| std::net::TcpListener::bind(("127.0.0.1", *p)).is_ok()).unwrap_or(0)
}

fn python() -> PathBuf {
    if let Some(p) = std::env::var_os("ATLAS_PYTHON") {
        return p.into();
    }
    let system = PathBuf::from("/usr/bin/python3");
    if system.is_file() { system } else { "python3".into() }
}

/// Apps opened from the Finder get a short PATH, so the places coding agents install to are added.
fn path_for_agents() -> std::ffi::OsString {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    let mut dirs = vec![home.join(".local/bin"), "/opt/homebrew/bin".into(), "/usr/local/bin".into()];
    let own = std::env::var_os("PATH").unwrap_or_else(|| "/usr/bin:/bin:/usr/sbin:/sbin".into());
    dirs.extend(std::env::split_paths(&own));
    std::env::join_paths(dirs).unwrap_or(own)
}

impl Engine {
    pub fn start(parts: &Parts, data: &Path) -> Result<Engine, String> {
        let logs = data.join("logs");
        fs::create_dir_all(&logs).map_err(|e| format!("Can't write to {}: {e}", data.display()))?;
        let log = logs.join("engine.log");
        let mut out = File::create(&log).map_err(|e| e.to_string())?;
        let token = token()?;
        let paths: Vec<&PathBuf> = std::iter::once(&parts.backend).chain(&parts.pylib).collect();

        let mut cmd = Command::new(python());
        cmd.args(["-c", BOOT]).arg(paths.len().to_string()).args(&paths).arg("--static").arg(&parts.ui)
            .env("ATLAS_PORT", usual_port(data).to_string())
            .env("ATLAS_TOKEN", &token)
            .env("ATLAS_SUPERVISOR_PID", std::process::id().to_string())
            .env("ATLAS_DATA_DIR", data)
            .env("PYTHONNOUSERSITE", "1")
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .env("PYTHONUNBUFFERED", "1")
            .env("PATH", path_for_agents())
            .current_dir(data)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(out.try_clone().map_err(|e| e.to_string())?);
        let mut child = cmd.spawn().map_err(|e| format!("Python 3 didn't start ({e}). On a Mac, run xcode-select --install in Terminal, then open Atlas IDE again."))?;

        let (tx, rx) = mpsc::channel();
        let stdout = child.stdout.take().expect("piped");
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some(port) = line.strip_prefix("ATLAS_READY ").and_then(|p| p.trim().parse::<u16>().ok()) {
                    let _ = tx.send(port);
                } else {
                    let _ = writeln!(out, "{line}");
                }
            }
        });
        match rx.recv_timeout(Duration::from_secs(40)) {
            Ok(port) => {
                let _ = fs::write(data.join("port"), port.to_string());
                Ok(Engine { port, token, child, log })
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(tail(&log))
            }
        }
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/#/ide?token={}", self.port, self.token)
    }

    /// The exit code once the engine has stopped by itself.
    pub fn stopped(&mut self) -> Option<String> {
        self.child.try_wait().ok().flatten().map(|s| s.to_string())
    }

    /// Ask it to finish first, so running agents and terminals are closed properly.
    pub fn stop(&mut self) {
        #[cfg(unix)]
        {
            let _ = Command::new("/bin/kill").arg(self.child.id().to_string()).status();
            for _ in 0..30 {
                if self.stopped().is_some() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn tail(log: &Path) -> String {
    let text = fs::read_to_string(log).unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(12)..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_long_and_never_repeat() {
        let (a, b) = (token().unwrap(), token().unwrap());
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
    }

    #[test]
    fn the_same_port_is_used_only_when_it_is_free() {
        let data = std::env::temp_dir().join(format!("atlas-ide-port-{}", std::process::id()));
        fs::create_dir_all(&data).unwrap();
        assert_eq!(usual_port(&data), 0);
        let taken = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = taken.local_addr().unwrap().port();
        fs::write(data.join("port"), port.to_string()).unwrap();
        assert_eq!(usual_port(&data), 0);
        drop(taken);
        assert_eq!(usual_port(&data), port);
        fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn tail_keeps_the_last_lines() {
        let file = std::env::temp_dir().join(format!("atlas-ide-tail-{}", std::process::id()));
        fs::write(&file, (1..=20).map(|n| n.to_string()).collect::<Vec<_>>().join("\n")).unwrap();
        assert_eq!(tail(&file), (9..=20).map(|n| n.to_string()).collect::<Vec<_>>().join("\n"));
        fs::remove_file(&file).unwrap();
        assert_eq!(tail(&file), "");
    }
}
