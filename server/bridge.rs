//! A private JSON-lines pipe links the platform to the local execution client.
//! Never hold the platform transaction while an execution host is being queried.
use crate::{App, Error, Result, board, catalog};
use chrono::Utc;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

pub struct Client {
    child: Child,
    input: Option<ChildStdin>,
    replies: mpsc::Receiver<String>,
    healthy: bool,
}

impl Client {
    pub fn start(root: &Path) -> Result<Self> {
        let mut child = Command::new("node")
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/client.mjs"))
            .env("DUBHIVE_HOME", root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let input = child.stdin.take();
        let reader = BufReader::new(child.stdout.take().unwrap());
        let (tx, replies) = mpsc::sync_channel(1);
        thread::spawn(move || {
            for line in reader.lines() {
                let Ok(line) = line else { break };
                if line.len() > 4 * 1024 * 1024 || tx.send(line).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            input,
            replies,
            healthy: true,
        })
    }
    // A queued assignment can already have reached an agent when a reply
    // is lost. Never recreate that assignment against an empty journal.
    pub fn attach(&mut self, db: &Connection) -> Result<Vec<Value>> {
        let catalog = self.send(json!({"op":"catalog"}))?;
        let id = catalog::field(&catalog, "clientId", 80)?;
        let connections = catalog["connections"]
            .as_array()
            .cloned()
            .ok_or_else(|| Error(500, "无法读取本机连接".into()))?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS client_identity (
          slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL) STRICT;",
        )?;
        db.execute("INSERT OR IGNORE INTO client_identity VALUES (1,?)", [id])?;
        let expected: String =
            db.query_row("SELECT id FROM client_identity WHERE slot=1", [], |r| {
                r.get(0)
            })?;
        if expected != id {
            return Err(Error(
                409,
                "执行记录与平台不匹配，请恢复原客户端数据后重启".into(),
            ));
        }
        Ok(connections)
    }
    fn send(&mut self, command: Value) -> Result<Value> {
        self.healthy = false;
        writeln!(self.input.as_mut().unwrap(), "{command}")?;
        let line = self
            .replies
            .recv_timeout(Duration::from_secs(10))
            .map_err(|_| Error(503, "执行客户端失去响应".into()))?;
        let reply = serde_json::from_str(&line)?;
        self.healthy = true;
        Ok(reply)
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        self.input.take();
        for _ in 0..45 {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn tick(app: &App, client: &mut Client) -> Result<()> {
    let (checks, assignments) = app.transaction(|db| {
        catalog::due(db, Utc::now().timestamp_millis())?;
        Ok((catalog::probes(db)?, board::pending(db)?))
    })?;
    for entry in checks {
        let project = catalog::field(&entry, "projectId", 80)?;
        let id = catalog::field(&entry, "id", 80)?;
        let response =
            client.send(json!({"op":"connect","connectionId":id,"projectId":project}))?;
        if response["pending"] == true {
            continue;
        }
        app.transaction(|db| {
            let mut c = catalog::get(db, project, "connection", id)?;
            if let Some(detail) = response["detail"].as_str() {
                c["status"] = json!("connected");
                c["detail"] = json!(detail);
            } else {
                c["status"] = json!("offline");
                c["detail"] = response["error"].clone();
            }
            catalog::put(db, project, "connection", c)?;
            Ok(())
        })?;
    }
    for job in assignments {
        let project = catalog::field(&job, "projectId", 80)?;
        let id = catalog::field(&job, "id", 80)?;
        let reply = client.send(
            json!({"op":"sync","connectionId":job["request"]["context"]["connectionId"],
            "projectId":project,"assignment":job}),
        )?;
        if reply["pending"] == true {
            continue;
        }
        let mut warning = reply["warning"]
            .as_str()
            .or_else(|| reply["error"].as_str());
        if !reply["observation"].is_null() {
            let out = &reply["observation"];
            if out["assignmentId"] != id
                || app
                    .transaction(|db| board::observe(db, project, out))
                    .is_err()
            {
                warning = Some("回执与当前执行不一致，请核对执行端。");
            }
        }
        app.transaction(|db| {
            match warning {
                Some(msg) => {
                    db.execute("INSERT OR REPLACE INTO warnings VALUES(?,?)", [id, msg])?
                }
                None => db.execute("DELETE FROM warnings WHERE assignment=?", [id])?,
            };
            Ok(())
        })?;
    }
    Ok(())
}

pub fn run(app: App, mut client: Client, stop: mpsc::Receiver<()>) {
    loop {
        if let Err(error) = tick(&app, &mut client) {
            eprintln!("调度检查中断，保留已派工记录。{error}");
        }
        if !client.healthy {
            drop(client);
            loop {
                if !matches!(
                    stop.recv_timeout(Duration::from_secs(2)),
                    Err(mpsc::RecvTimeoutError::Timeout)
                ) {
                    return;
                }
                if let Ok(mut next) = Client::start(&app.home) {
                    let Ok(db) = app.db.lock() else { return };
                    match next.attach(&db) {
                        Ok(available)
                            if available == *app.available
                                && catalog::refresh_connections(&db, &available).is_ok() =>
                        {
                            drop(db);
                            client = next;
                            break;
                        }
                        Err(e) => eprintln!("执行客户端重连失败。{e}"),
                        _ => eprintln!("执行端列表已更改，请重启平台。"),
                    }
                }
            }
        }
        if !matches!(
            stop.recv_timeout(Duration::from_millis(900)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ) {
            return;
        }
    }
}
