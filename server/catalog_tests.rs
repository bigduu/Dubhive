use crate::{Result, board, catalog};
use chrono::{Duration, Utc};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, path::Path};
use tempfile::TempDir;

struct Catalog {
    db: Connection,
    home: TempDir,
    available: [Value; 1],
}

struct Project {
    id: String,
    bot: Value,
    note: Value,
    ticket: Value,
}

fn id(v: &Value) -> &str {
    v["id"].as_str().unwrap()
}

impl Catalog {
    fn new() -> Result<Self> {
        let home = tempfile::tempdir()?;
        fs::create_dir(home.path().join("projects"))?;
        let db = Connection::open_in_memory()?;
        db.pragma_update(None, "foreign_keys", true)?;
        catalog::init(&db)?;
        Ok(Self {
            db,
            home,
            available: [json!({"id":"demo","name":"Demo","kind":"demo"})],
        })
    }

    fn post(&self, path: &[&str], body: &Value) -> Result<Value> {
        let tx = self.db.unchecked_transaction()?;
        let reply = catalog::command(
            &tx,
            &self.home.path().canonicalize()?,
            &self.available,
            path,
            body,
        )?;
        tx.commit()?;
        Ok(reply)
    }

    fn tick(&self, now: i64) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        catalog::due(&tx, now)?;
        tx.commit()?;
        Ok(())
    }

    fn snapshot(&self, p: &str) -> Result<Value> {
        catalog::snapshot(&self.db, Some(p), &self.available)
    }

    // Use the same operation IDs inside each project to exercise receipt scoping.
    fn seed(&self, name: &str) -> Result<Project> {
        let created = self.post(&["projects"], &json!({"operationId":name, "name":name}))?;
        let p = id(&created);
        let mut c = self.post(
            &["projects", p, "connections"],
            &json!({"operationId":"connect", "connectionId":"demo"}),
        )?;
        assert_eq!(c["status"], "pending");
        c["status"] = json!("connected");
        catalog::put(&self.db, p, "connection", c)?;
        let bot = self.post(&["projects",p,"bots"],
            &json!({"operationId":"bot","connectionId":"demo","name":name,"instructions":"读取指定条目"}))?;
        let note = self.post(
            &["projects", p, "knowledge"],
            &json!({"operationId":"note","title":"初稿","content":name}),
        )?;
        let goal = self.post(
            &["projects", p, "goals"],
            &json!({"operationId":"goal","title":name}),
        )?;
        let ticket = self.post(&["projects",p,"tickets"],
            &json!({"operationId":"ticket","goalId":goal["id"],"title":name,"acceptance":"提交检查报告"}))?;
        Ok(Project {
            id: p.into(),
            bot,
            note,
            ticket,
        })
    }
}

impl Project {
    fn request(&self, op: &str) -> Value {
        json!({"operationId":op,"botId":self.bot["id"],"knowledgeIds":[self.note["id"]],
               "version":self.ticket["version"],"runAt":(Utc::now()+Duration::hours(1)).to_rfc3339()})
    }

    fn route(&self, action: &'static str) -> [&str; 5] {
        ["projects", &self.id, "tickets", id(&self.ticket), action]
    }
}

fn due_at(request: &Value) -> i64 {
    chrono::DateTime::parse_from_rfc3339(request["runAt"].as_str().unwrap())
        .unwrap()
        .timestamp_millis()
}

#[test]
fn projects_have_isolated_workspaces_resources_and_receipts() -> Result<()> {
    let c = Catalog::new()?;
    let a = c.seed("甲")?;
    let b = c.seed("乙")?;
    let original = c.post(&["projects"], &json!({"operationId":"甲","name":"甲"}))?;
    assert_eq!(id(&original), a.id);
    assert_eq!(
        c.post(&["projects"], &json!({"operationId":"甲","name":"丙"}))
            .unwrap_err()
            .0,
        409
    );
    let projects = c.home.path().canonicalize()?.join("projects");
    assert_eq!(fs::read_dir(&projects)?.count(), 2);
    for p in [&a, &b] {
        let snap = c.snapshot(&p.id)?;
        let workspace = Path::new(snap["host"]["workspace"].as_str().unwrap());
        assert_eq!(workspace, projects.join(&p.id).join("workspace"));
        assert!(workspace.is_dir());
        let meta: Value =
            serde_json::from_slice(&fs::read(projects.join(&p.id).join("project.json"))?)?;
        assert_eq!(meta["id"], p.id);
        assert_eq!(snap["projectId"], p.id);
        assert_eq!(snap["projects"].as_array().unwrap().len(), 2);
        assert_eq!(snap["bots"], json!([p.bot]));
        assert_eq!(snap["knowledge"], json!([p.note]));
        assert_eq!(snap["tickets"], json!([p.ticket]));
    }
    assert_eq!(c.snapshot("missing").unwrap_err().0, 404);
    Ok(())
}

#[test]
fn startup_rejects_moved_missing_or_mismatched_workspaces() -> Result<()> {
    let c = Catalog::new()?;
    let root = c.home.path().canonicalize()?;
    catalog::verify_workspaces(&c.db, &root)?;
    let a = c.seed("甲")?;
    let b = c.seed("乙")?;
    let projects = root.join("projects");
    let first = projects.join(&a.id);
    let second = projects.join(&b.id);
    let workspace = second.join("workspace");
    catalog::verify_workspaces(&c.db, &root)?;

    // A lexical alias still resolves to the same directory, but the saved path
    // must be byte-for-byte identical to the project's canonical workspace.
    let save = |path: &Path| {
        c.db.execute(
            "UPDATE projects SET workspace=? WHERE id=?",
            [path.to_str().unwrap(), &b.id],
        )
    };
    save(&second.join(".").join("workspace"))?;
    assert!(catalog::verify_workspaces(&c.db, &root).is_err());
    save(&workspace)?;
    fs::rename(&workspace, second.join("moved"))?;
    assert!(catalog::verify_workspaces(&c.db, &root).is_err());
    fs::write(&workspace, "file")?;
    assert!(catalog::verify_workspaces(&c.db, &root).is_err());
    fs::remove_file(&workspace)?;
    fs::rename(second.join("moved"), &workspace)?;
    catalog::verify_workspaces(&c.db, &root)?;
    fs::rename(&second, projects.join("old"))?;
    fs::rename(&first, &second)?;
    fs::rename(projects.join("old"), &first)?;
    assert!(catalog::verify_workspaces(&c.db, &root).is_err());
    Ok(())
}

#[cfg(unix)]
#[test]
fn startup_rejects_symlinked_project_paths_and_identity_files() -> Result<()> {
    use std::os::unix::fs::symlink;
    let c = Catalog::new()?;
    let p = c.seed("甲")?;
    let root = c.home.path().canonicalize()?;
    let projects = root.join("projects");
    let dir = projects.join(&p.id);
    let target = root.join("moved");
    for path in [
        dir.join("workspace"),
        dir.join("project.json"),
        dir,
        projects,
    ] {
        fs::rename(&path, &target)?;
        symlink(&target, &path)?;
        assert!(
            catalog::verify_workspaces(&c.db, &root).is_err(),
            "{path:?}"
        );
        fs::remove_file(&path)?;
        fs::rename(&target, &path)?;
        catalog::verify_workspaces(&c.db, &root)?;
    }
    Ok(())
}

#[test]
fn startup_reprobes_registered_connections_without_resubmitting_work() -> Result<()> {
    let c = Catalog::new()?;
    let a = c.seed("甲")?;
    let b = c.seed("乙")?;
    let body = a.request("send");
    let assignment = c.post(&a.route("dispatch"), &body)?;
    let pending = board::pending(&c.db)?;
    let original = board::snapshot(&c.db, &a.id)?;
    let mut offline = catalog::get(&c.db, &b.id, "connection", "demo")?;
    offline["status"] = json!("offline");
    offline["detail"] = json!("需手动重连");
    catalog::put(&c.db, &b.id, "connection", offline.clone())?;
    for status in ["pending", "connected"] {
        catalog::put(
            &c.db,
            &b.id,
            "connection",
            json!({"id":status, "name":"已移除", "kind":"acp", "status":status}),
        )?;
    }
    for _ in 0..2 {
        catalog::refresh_connections(&c.db, &c.available)?;
        let probes = catalog::probes(&c.db)?;
        assert_eq!(probes.len(), 1);
        assert_eq!(probes[0]["projectId"], a.id);
        assert_eq!(probes[0]["id"], "demo");
        assert_eq!(probes[0]["status"], "pending");
        assert_eq!(catalog::get(&c.db, &b.id, "connection", "demo")?, offline);
        for id in ["pending", "connected"] {
            assert_eq!(
                catalog::get(&c.db, &b.id, "connection", id)?["status"],
                "offline"
            );
        }
        assert_eq!(c.post(&a.route("dispatch"), &body)?, assignment);
        assert_eq!(board::pending(&c.db)?, pending);
        assert_eq!(board::snapshot(&c.db, &a.id)?, original);
    }
    // A reused identifier for a different adapter must not silently retarget a bot.
    catalog::refresh_connections(&c.db, &[json!({"id":"demo","name":"ACP","kind":"acp"})])?;
    assert_eq!(
        catalog::get(&c.db, &a.id, "connection", "demo")?["status"],
        "offline"
    );
    catalog::refresh_connections(&c.db, &c.available)?;
    assert!(catalog::probes(&c.db)?.is_empty());
    assert_eq!(board::pending(&c.db)?, pending);
    Ok(())
}

#[test]
fn dispatch_and_schedule_reject_foreign_bots_notes_and_tickets() -> Result<()> {
    let c = Catalog::new()?;
    let a = c.seed("甲")?;
    let b = c.seed("乙")?;
    for action in ["dispatch", "schedule"] {
        let mut bot = a.request("other-bot");
        bot["botId"] = b.bot["id"].clone();
        let mut notes = a.request("other-note");
        notes["knowledgeIds"] = json!([a.note["id"], b.note["id"]]);
        for body in [bot, notes] {
            assert_eq!(c.post(&a.route(action), &body).unwrap_err().0, 404);
        }
        assert_eq!(
            c.post(
                &["projects", &a.id, "tickets", id(&b.ticket), action],
                &a.request("other-ticket")
            )
            .unwrap_err()
            .0,
            404
        );
    }
    assert_eq!(
        c.post(
            &["projects", &a.id, "knowledge"],
            &json!({"operationId":"edit","id":b.note["id"],"title":"修改","content":"越界"})
        )
        .unwrap_err()
        .0,
        404
    );
    assert_eq!(c.snapshot(&b.id)?["knowledge"], json!([b.note]));
    assert_eq!(c.snapshot(&a.id)?["schedules"], json!([]));
    assert!(board::pending(&c.db)?.is_empty());
    Ok(())
}

#[test]
fn cancellation_releases_only_the_reserved_ticket_and_is_replayable() -> Result<()> {
    let c = Catalog::new()?;
    let a = c.seed("甲")?;
    let b = c.seed("乙")?;
    let booking = a.request("schedule");
    let item = c.post(&a.route("schedule"), &booking)?;
    for action in ["dispatch", "schedule"] {
        assert_eq!(
            c.post(&a.route(action), &a.request("duplicate"))
                .unwrap_err()
                .0,
            409
        );
    }
    let cancel = json!({"operationId":"cancel"});
    let route = |p| ["projects", p, "schedules", id(&item), "cancel"];
    assert_eq!(c.post(&route(&b.id), &cancel).unwrap_err().0, 409);
    let receipt = c.post(&route(&a.id), &cancel)?;
    assert_eq!(receipt["status"], "cancelled");
    assert_eq!(c.post(&route(&a.id), &cancel)?, receipt);
    c.tick(due_at(&booking))?;
    assert!(board::pending(&c.db)?.is_empty());
    assert_eq!(c.snapshot(&a.id)?["schedules"][0]["status"], "cancelled");
    let direct = a.request("direct");
    let assignment = c.post(&a.route("dispatch"), &direct)?;
    assert_eq!(c.post(&a.route("dispatch"), &direct)?, assignment);
    assert_eq!(board::pending(&c.db)?.len(), 1);
    Ok(())
}

#[test]
fn schedule_uses_only_selected_knowledge_as_of_booking() -> Result<()> {
    let c = Catalog::new()?;
    let a = c.seed("甲")?;
    let path = ["projects", &a.id, "knowledge"];
    c.post(
        &path,
        &json!({"operationId":"extra","title":"私有","content":"未被选中"}),
    )?;
    let booking = a.request("book");
    let item = c.post(&a.route("schedule"), &booking)?;
    let edit = c.post(
        &path,
        &json!({"operationId":"edit","id":a.note["id"],"title":"新标题","content":"已修订"}),
    )?;
    assert_eq!(c.snapshot(&a.id)?["knowledge"][0], edit);
    assert_eq!(c.post(&a.route("schedule"), &booking)?, item);
    c.tick(due_at(&booking) - 1)?;
    assert!(board::pending(&c.db)?.is_empty());
    c.tick(due_at(&booking))?;
    let pending = board::pending(&c.db)?;
    assert_eq!(pending.len(), 1);
    assert_eq!(
        pending[0]["request"]["context"],
        json!({"bot":a.bot,"knowledge":[a.note],
        "connectionId":"demo","connectionName":"Demo"})
    );
    let snap = c.snapshot(&a.id)?;
    assert_eq!(snap["schedules"][0]["status"], "dispatched");
    assert_eq!(
        snap["assignments"][0]["knowledgeSources"][0]["title"],
        "初稿"
    );
    assert_eq!(
        c.post(
            &["projects", &a.id, "schedules", id(&item), "cancel"],
            &json!({"operationId":"too-late"})
        )
        .unwrap_err()
        .0,
        409
    );
    Ok(())
}

#[test]
fn busy_project_defers_its_booking_without_blocking_another_project() -> Result<()> {
    let c = Catalog::new()?;
    let a = c.seed("甲")?;
    let b = c.seed("乙")?;
    let other = c.post(&["projects",&a.id,"tickets"],
        &json!({"operationId":"other","goalId":a.ticket["goalId"],"title":"先执行","acceptance":"通过"}))?;
    let job = c.post(
        &["projects", &a.id, "tickets", id(&other), "dispatch"],
        &a.request("first"),
    )?;
    let booking = a.request("book");
    let second = b.request("book");
    c.post(&a.route("schedule"), &booking)?;
    c.post(&b.route("schedule"), &second)?;
    let now = due_at(&booking).max(due_at(&second));
    c.tick(now)?;
    assert_eq!(c.snapshot(&a.id)?["schedules"][0]["status"], "scheduled");
    assert_eq!(c.snapshot(&b.id)?["schedules"][0]["status"], "dispatched");
    board::observe(
        &c.db,
        &a.id,
        &json!({"assignmentId":job["id"],"generation":1,
        "executionId":"r","status":"completed","binding":{"sessionId":"s","runId":"r"},
        "result":{"summary":"完成","revision":"1","checks":[],"terminated":true}}),
    )?;
    c.tick(now + 1)?;
    let snap = c.snapshot(&a.id)?;
    assert_eq!(snap["schedules"][0]["status"], "dispatched");
    assert_eq!(snap["assignments"][1]["ticketId"], a.ticket["id"]);
    assert_eq!(board::pending(&c.db)?.len(), 2);
    Ok(())
}

#[test]
fn offline_or_reconnecting_host_keeps_booking_pending_until_connected() -> Result<()> {
    let c = Catalog::new()?;
    let a = c.seed("甲")?;
    let booking = a.request("book");
    c.post(&a.route("schedule"), &booking)?;
    let mut connection = catalog::get(&c.db, &a.id, "connection", "demo")?;
    let due = due_at(&booking);
    for status in ["offline", "pending"] {
        connection["status"] = json!(status);
        catalog::put(&c.db, &a.id, "connection", connection.clone())?;
        c.tick(due)?;
        assert_eq!(c.snapshot(&a.id)?["schedules"][0]["status"], "scheduled");
        assert!(board::pending(&c.db)?.is_empty());
    }
    connection["status"] = json!("connected");
    catalog::put(&c.db, &a.id, "connection", connection)?;
    c.tick(due + 1)?;
    assert_eq!(c.snapshot(&a.id)?["schedules"][0]["status"], "dispatched");
    assert_eq!(board::pending(&c.db)?.len(), 1);
    Ok(())
}

#[test]
fn failed_tick_rolls_back_and_retry_dispatches_exactly_once() -> Result<()> {
    let c = Catalog::new()?;
    let a = c.seed("甲")?;
    let booking = a.request("book");
    let item = c.post(&a.route("schedule"), &booking)?;
    let before = c.snapshot(&a.id)?;
    let due = due_at(&booking);
    // Fail after the assignment and its receipt were written, before commit.
    c.db.execute_batch(
        "CREATE TEMP TRIGGER interrupt_dispatch BEFORE UPDATE OF status ON schedules
        WHEN NEW.status='dispatched' BEGIN SELECT RAISE(ABORT,'interrupted'); END;",
    )?;
    assert_eq!(c.tick(due).unwrap_err().0, 500);
    assert_eq!(c.snapshot(&a.id)?, before);
    assert!(board::pending(&c.db)?.is_empty());
    c.db.execute_batch("DROP TRIGGER interrupt_dispatch;")?;
    c.tick(due)?;
    let committed = c.snapshot(&a.id)?;
    assert_eq!(committed["assignments"].as_array().unwrap().len(), 1);
    assert_eq!(committed["schedules"][0]["status"], "dispatched");
    assert_eq!(c.post(&a.route("schedule"), &booking)?, item);
    c.tick(due + 1)?;
    assert_eq!(c.snapshot(&a.id)?, committed);
    assert_eq!(board::pending(&c.db)?.len(), 1);
    Ok(())
}
