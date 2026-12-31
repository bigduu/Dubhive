use crate::{Error, Result, board};
use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{fs, path::Path};
use uuid::Uuid;

pub fn init(db: &Connection) -> Result<()> {
    board::init(db)?;
    db.execute_batch("
    CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,workspace TEXT UNIQUE NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS resources(
      project TEXT REFERENCES projects,kind TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,
      PRIMARY KEY(project,kind,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS schedules(
      project TEXT REFERENCES projects,id TEXT PRIMARY KEY,ticket TEXT NOT NULL,
      due INTEGER NOT NULL,status TEXT NOT NULL,command TEXT NOT NULL,body TEXT NOT NULL
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS reservation ON schedules(project,ticket) WHERE status='scheduled';
    CREATE INDEX IF NOT EXISTS upcoming ON schedules(due) WHERE status='scheduled';
    CREATE TABLE IF NOT EXISTS requests(
      scope TEXT,op TEXT,request TEXT NOT NULL,reply TEXT NOT NULL,PRIMARY KEY(scope,op)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS warnings(assignment TEXT PRIMARY KEY,notice TEXT NOT NULL) STRICT;")?;
    Ok(())
}
fn invalid(s: &str) -> Error {
    Error(400, s.into())
}
fn conflict(s: &str) -> Error {
    Error(409, s.into())
}
fn missing() -> Error {
    Error(404, "当前项目中没有此记录".into())
}
fn uid() -> String {
    Uuid::new_v4().to_string()
}

pub fn field<'a>(input: &'a Value, key: &str, limit: usize) -> Result<&'a str> {
    let s = input[key].as_str().unwrap_or("").trim();
    if s.is_empty() || s.contains('\0') || s.chars().count() > limit {
        return Err(invalid(&format!("{key} 不能为空且最多为 {limit} 字符")));
    }
    Ok(s)
}
fn rows(db: &Connection, sql: &str, args: &[&str]) -> Result<Vec<Value>> {
    let mut stmt = db.prepare(sql)?;
    let values = stmt.query_map(rusqlite::params_from_iter(args), |r| r.get::<_, String>(0))?;
    values.map(|v| Ok(serde_json::from_str(&v?)?)).collect()
}
fn projects(db: &Connection) -> Result<Vec<Value>> {
    rows(
        db,
        "SELECT json_object('id',id,'name',name,'workspace',workspace) FROM projects ORDER BY rowid",
        &[],
    )
}

fn require_project_dir(path: &Path) -> Result<()> {
    if !fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
        || !fs::canonicalize(path).is_ok_and(|actual| actual.as_os_str() == path.as_os_str())
    {
        return Err(conflict("项目目录缺失或路径已变化，请先恢复原目录"));
    }
    Ok(())
}

/// The execution client derives its path from the project ID, while the board
/// displays the stored path. Before enabling dispatch both must agree exactly.
pub fn verify_workspaces(db: &Connection, root: &Path) -> Result<()> {
    let base = root.join("projects");
    require_project_dir(&base)?;
    for project in projects(db)? {
        let id = project["id"].as_str().unwrap_or_default();
        if !Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id) {
            return Err(conflict("项目编号无效，请检查项目记录"));
        }
        let dir = base.join(id);
        let workspace = dir.join("workspace");
        if workspace.to_str() != project["workspace"].as_str() {
            return Err(conflict("工作区位置与项目记录不一致，请先恢复原目录"));
        }
        require_project_dir(&dir)?;
        require_project_dir(&workspace)?;
        // A renamed sibling can have the expected path but a different owner.
        let marker = dir.join("project.json");
        if !fs::symlink_metadata(&marker).is_ok_and(|meta| meta.is_file()) {
            return Err(conflict("项目标识文件缺失或已被替换"));
        }
        let identity: Value = serde_json::from_slice(&fs::read(marker)?)?;
        if identity["id"] != id || identity["schema"] != 1 {
            return Err(conflict("项目标识文件与项目记录不一致"));
        }
    }
    Ok(())
}

/// Refresh discovery in one statement. Existing assignments and their frozen
/// requests remain bound to the same execution until the client reconciles them.
pub fn refresh_connections(db: &Connection, available: &[Value]) -> Result<()> {
    db.execute(
        "UPDATE resources SET body=json_patch(body, CASE WHEN EXISTS (
             SELECT 1 FROM json_each(?1) AS host
             WHERE json_extract(host.value,'$.id')=resources.id
               AND json_extract(host.value,'$.kind')=json_extract(resources.body,'$.kind')
         ) THEN json_object('status','pending','detail','正在核对本机连接')
           ELSE json_object('status','offline','detail','本机未配置原执行端，请检查后重新连接')
         END)
         WHERE kind='connection' AND json_extract(body,'$.status') IN ('connected','pending')",
        [serde_json::to_string(available)?],
    )?;
    Ok(())
}

fn list(db: &Connection, p: &str, kind: &str) -> Result<Vec<Value>> {
    rows(
        db,
        "SELECT body FROM resources WHERE project=? AND kind=? ORDER BY rowid",
        &[p, kind],
    )
}
pub fn get(db: &Connection, p: &str, kind: &str, id: &str) -> Result<Value> {
    rows(
        db,
        "SELECT body FROM resources WHERE project=? AND kind=? AND id=?",
        &[p, kind, id],
    )?
    .pop()
    .ok_or_else(missing)
}
pub fn put(db: &Connection, p: &str, kind: &str, v: Value) -> Result<Value> {
    db.execute("INSERT INTO resources VALUES(?,?,?,?) ON CONFLICT(project,kind,id) DO UPDATE SET body=excluded.body",
        params![p,kind,field(&v,"id",160)?,v.to_string()])?;
    Ok(v)
}
pub fn probes(db: &Connection) -> Result<Vec<Value>> {
    rows(
        db,
        "SELECT json_set(body,'$.projectId',project) FROM resources WHERE kind='connection' AND json_extract(body,'$.status')='pending'",
        &[],
    )
}
pub fn snapshot(db: &Connection, chosen: Option<&str>, available: &[Value]) -> Result<Value> {
    let projects = projects(db)?;
    let active = match chosen {
        Some(p) => Some(
            projects
                .iter()
                .find(|pr| pr["id"] == p)
                .ok_or_else(missing)?,
        ),
        None => projects.first(),
    };
    let p = active.and_then(|pr| pr["id"].as_str()).unwrap_or("");
    let mut data = board::snapshot(db, p)?;
    for assignment in data["assignments"].as_array_mut().unwrap() {
        if matches!(assignment["status"].as_str(), Some("queued" | "running")) {
            let warning: Option<String> = db
                .query_row(
                    "SELECT notice FROM warnings WHERE assignment=?",
                    [field(assignment, "id", 160)?],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(w) = warning {
                assignment["warning"] = json!(w);
            }
        }
    }
    data["projectId"] = json!(active.map(|a| &a["id"]));
    data["host"] = json!({"id":"project","workspace":active.and_then(|a|a["workspace"].as_str()).unwrap_or("")});
    data["connections"] = json!(list(db, p, "connection")?);
    data["bots"] = json!(list(db, p, "bot")?);
    data["knowledge"] = json!(list(db, p, "note")?);
    data["schedules"] = json!(rows(
        db,
        "SELECT json_set(body,'$.status',status) FROM schedules WHERE project=? ORDER BY due DESC",
        &[p]
    )?);
    data["projects"] = json!(projects);
    data["availableConnections"] = json!(available);
    Ok(data)
}

fn create_project(db: &Connection, root: &Path, name: &str) -> Result<Value> {
    let id = uid();
    let dir = root.join("projects").join(&id);
    fs::create_dir(&dir)?;
    let workspace = dir.join("workspace");
    fs::create_dir(&workspace)?;
    if fs::canonicalize(&workspace)? != workspace {
        return Err(conflict("项目目录发生变化"));
    }
    let project = json!({"id":id,"name":name,"workspace":workspace});
    fs::write(
        dir.join("project.json"),
        serde_json::to_vec_pretty(&json!({"id":id,"schema":1}))?,
    )?;
    db.execute(
        "INSERT INTO projects VALUES(?,?,?)",
        params![id, name, workspace.to_string_lossy()],
    )?;
    Ok(project)
}

// Freeze only selected notes. Later edits cannot change an approved schedule.
fn dispatch_input(db: &Connection, p: &str, ticket: &str, body: &Value) -> Result<Value> {
    let bot = get(db, p, "bot", field(body, "botId", 80)?)?;
    let c = get(db, p, "connection", field(&bot, "connectionId", 80)?)?;
    if c["status"] != "connected" {
        return Err(conflict("请先连接所选 Bot 的执行端"));
    }
    let mut notes = vec![];
    let ids = body["knowledgeIds"]
        .as_array()
        .ok_or_else(|| invalid("请选择知识条目"))?;
    if ids.len() > 8 {
        return Err(invalid("每次最多引用 8 条知识"));
    }
    for id in ids {
        let note = get(db, p, "note", id.as_str().ok_or_else(missing)?)?;
        if notes.contains(&note) {
            return Err(invalid("不能重复引用同一条知识"));
        }
        notes.push(note);
    }
    if serde_json::to_vec(&notes)?.len() > 24000 {
        return Err(invalid("所选知识合计超过 24 KB，请减少引用"));
    }
    Ok(
        json!({"operationId":uid(),"ticketId":ticket,"version":body["version"],"hostId":c["kind"],
      "context":{"bot":bot,"connectionId":c["id"],"connectionName":c["name"],"knowledge":notes}}),
    )
}

fn dispatch(db: &Connection, p: &str, ticket: &str, body: &Value, later: bool) -> Result<Value> {
    let reserved:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM schedules WHERE project=? AND ticket=? AND status='scheduled')",[p,ticket],|r|r.get(0))?;
    if reserved {
        return Err(conflict("该工单已有预约，请先取消原调度"));
    }
    let command = dispatch_input(db, p, ticket, body)?;
    if !later {
        return board::command(db, p, "dispatch", &command);
    }
    let task = rows(
        db,
        "SELECT body FROM work_tickets WHERE project=? AND id=?",
        &[p, ticket],
    )?
    .pop()
    .ok_or_else(missing)?;
    if task["version"] != body["version"] || task["status"] != "backlog" {
        return Err(conflict("工单版本或状态已变化"));
    }
    let due = DateTime::parse_from_rfc3339(field(body, "runAt", 64)?)
        .map_err(|_| invalid("调度时间无效"))?;
    if due.timestamp_millis() <= Utc::now().timestamp_millis() {
        return Err(invalid("请选择未来时间"));
    }
    let id = uid();
    let item = json!({"id":id,"ticketId":ticket,"botId":body["botId"],"runAt":due.to_rfc3339(),"status":"scheduled","knowledgeIds":body["knowledgeIds"]});
    db.execute(
        "INSERT INTO schedules VALUES (?,?,?,?,'scheduled',?,?)",
        params![
            p,
            id,
            ticket,
            due.timestamp_millis(),
            command.to_string(),
            item.to_string()
        ],
    )?;
    Ok(item)
}

pub fn due(db: &Connection, now: i64) -> Result<()> {
    let jobs = rows(
        db,
        "SELECT json_object('id',id,'project',project,'data',json(command)) FROM schedules
        WHERE status='scheduled' AND due<=? ORDER BY due,rowid",
        &[&now.to_string()],
    )?;
    for job in jobs {
        let project = field(&job, "project", 80)?;
        let id = field(&job, "id", 80)?;
        let host = field(&job["data"]["context"], "connectionId", 80)?;
        if get(db, project, "connection", host)?["status"] != "connected" {
            continue;
        }
        match board::command(db, project, "dispatch", &job["data"]) {
            Ok(_) => {
                db.execute("UPDATE schedules SET status='dispatched' WHERE id=?", [id])?;
            }
            Err(Error(423, _)) => continue,
            Err(Error(400 | 404 | 409, why)) => {
                db.execute("UPDATE schedules SET status='failed',body=json_set(body,'$.error',?) WHERE id=?",[&why,id])?;
            }
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

pub fn command(
    db: &Connection,
    home: &Path,
    available: &[Value],
    path: &[&str],
    body: &Value,
) -> Result<Value> {
    let project = path.get(1).copied().unwrap_or("");
    let op = field(body, "operationId", 160)?;
    let raw = json!([path, body]).to_string();
    let prior = db
        .query_row(
            "SELECT request,reply FROM requests WHERE scope=? AND op=?",
            [project, op],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    if let Some((saved, reply)) = prior {
        if saved != raw {
            return Err(conflict("本操作编号已用于其它请求"));
        }
        return Ok(serde_json::from_str(&reply)?);
    }
    if path.len() > 1 && !projects(db)?.iter().any(|p| p["id"] == project) {
        return Err(missing());
    }
    let p = project;
    let result = match path {
        ["projects"] => create_project(db, home, field(body, "name", 100)?)?,
        ["projects", _, "rename"] => {
            let name = field(body, "name", 100)?;
            db.execute("UPDATE projects SET name=? WHERE id=?", [name, p])?;
            json!({"id":p,"name":name})
        }
        ["projects", _, "connections"] => {
            let key = field(body, "connectionId", 80)?;
            let mut c = available
                .iter()
                .find(|c| c["id"] == key)
                .cloned()
                .ok_or_else(missing)?;
            c["status"] = json!("pending");
            c["detail"] = json!("正在核对本机连接");
            put(db, p, "connection", c)?
        }
        ["projects", _, "bots"] => {
            let c = field(body, "connectionId", 80)?;
            if get(db, p, "connection", c)?["status"] != "connected" {
                return Err(conflict("执行端未连接"));
            }
            put(
                db,
                p,
                "bot",
                json!({"id":uid(),"connectionId":c,"name":field(body,"name",100)?,"instructions":field(body,"instructions",4000)?}),
            )?
        }
        ["projects", _, "knowledge"] => {
            let id = if let Some(v) = body.get("id") {
                let id = v.as_str().ok_or_else(missing)?;
                get(db, p, "note", id)?;
                id.to_owned()
            } else {
                uid()
            };
            put(
                db,
                p,
                "note",
                json!({"id":id,"title":field(body,"title",160)?,"content":field(body,"content",12000)?}),
            )?
        }
        ["projects", _, "goals"] => board::command(db, p, "goal", body)?,
        ["projects", _, "tickets"] => board::command(db, p, "ticket", body)?,
        ["projects", _, "tickets", ticket, "review"] => {
            let mut review = body.clone();
            review["ticketId"] = json!(ticket);
            board::command(db, p, "review", &review)?
        }
        ["projects", _, "tickets", ticket, "dispatch"] => dispatch(db, p, ticket, body, false)?,
        ["projects", _, "tickets", ticket, "schedule"] => dispatch(db, p, ticket, body, true)?,
        ["projects", _, "schedules", id, "cancel"] => {
            if db.execute("UPDATE schedules SET status='cancelled' WHERE project=? AND id=? AND status='scheduled'",[p,*id])?!=1 {
                return Err(conflict("预约已执行或已取消"))
            }
            json!({"id":id,"status":"cancelled"})
        }
        _ => return Err(missing()),
    };
    db.execute(
        "INSERT INTO requests VALUES(?,?,?,?)",
        params![p, op, raw, result.to_string()],
    )?;
    Ok(result)
}
