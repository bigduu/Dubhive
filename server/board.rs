//! Project-owned board state. The caller supplies a single transaction per request.
//! Public records are separate from immutable, private execution requests.
use crate::{Error, Result};
use chrono::{SecondsFormat, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use uuid::Uuid;

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch("
    CREATE TABLE IF NOT EXISTS work_goals (
        project TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY (project,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS work_tickets (
        project TEXT NOT NULL, id TEXT NOT NULL, goal_id TEXT NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY (project,id), FOREIGN KEY (project,goal_id) REFERENCES work_goals(project,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS work_assignments (
        project TEXT NOT NULL, id TEXT NOT NULL, ticket_id TEXT NOT NULL, generation INTEGER NOT NULL,
        body TEXT NOT NULL, request TEXT NOT NULL,
        status TEXT AS (json_extract(body,'$.status')) NOT NULL,
        execution_id TEXT AS (json_extract(body,'$.executionId')),
        PRIMARY KEY (project,id), UNIQUE(project,ticket_id,generation), UNIQUE(project,execution_id),
        FOREIGN KEY (project,ticket_id) REFERENCES work_tickets(project,id)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS work_one_execution ON work_assignments(project)
        WHERE status IN ('queued','running');
    CREATE UNIQUE INDEX IF NOT EXISTS work_one_delivery ON work_assignments(project,ticket_id)
        WHERE status IN ('queued','running','review');
    CREATE TABLE IF NOT EXISTS work_events (
        project TEXT NOT NULL, id INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(project,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS work_receipts (
        project TEXT NOT NULL, operation_id TEXT NOT NULL, request TEXT NOT NULL,
        response TEXT NOT NULL, PRIMARY KEY(project,operation_id)
    ) STRICT;")?;
    Ok(())
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn invalid(reason: &str) -> Error {
    Error(400, reason.into())
}
fn conflict(reason: &str) -> Error {
    Error(409, reason.into())
}

fn text<'a>(value: &'a Value, label: &str, limit: usize, optional: bool) -> Result<&'a str> {
    let s = value
        .as_str()
        .ok_or_else(|| invalid(&format!("{label}必须是文本")))?
        .trim();
    if !optional && s.is_empty() {
        return Err(invalid(&format!("{label}不能为空")));
    }
    if s.contains('\0') || s.chars().count() > limit {
        return Err(invalid(&format!(
            "{label}含有无效字符或超过 {limit} 个字符"
        )));
    }
    Ok(s)
}

fn id<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    let s = text(&value[key], "标识", 160, false)?;
    if value[key] != s {
        return Err(invalid("标识不能包含首尾空格"));
    }
    Ok(s)
}

fn get_record(
    db: &Connection,
    sql: &str,
    project: &str,
    key: &str,
    missing: &str,
) -> Result<Value> {
    let raw: String = db
        .query_row(sql, [project, key], |r| r.get(0))
        .optional()?
        .ok_or_else(|| Error(404, missing.into()))?;
    Ok(serde_json::from_str(&raw)?)
}

fn ticket(db: &Connection, project: &str, key: &str) -> Result<Value> {
    get_record(
        db,
        "SELECT body FROM work_tickets WHERE project=? AND id=?",
        project,
        key,
        "未找到工单",
    )
}

pub fn snapshot(db: &Connection, project: &str) -> Result<Value> {
    let rows = |sql: &str| -> Result<Vec<Value>> {
        let mut stmt = db.prepare(sql)?;
        let rows = stmt.query_map([project], |r| r.get::<_, String>(0))?;
        rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
    };
    Ok(json!({
        "goals": rows("SELECT body FROM work_goals WHERE project=? ORDER BY rowid")?,
        "tickets": rows("SELECT body FROM work_tickets WHERE project=? ORDER BY rowid")?,
        "assignments": rows("SELECT body FROM work_assignments WHERE project=? ORDER BY rowid")?,
        "events": rows("SELECT body FROM work_events WHERE project=? ORDER BY id")?,
    }))
}

pub fn pending(db: &Connection) -> Result<Vec<Value>> {
    let mut stmt = db.prepare(
        "SELECT project,body,request FROM work_assignments
        WHERE status IN ('queued','running') ORDER BY rowid",
    )?;
    let mut rows = stmt.query([])?;
    let mut tasks = Vec::new();
    while let Some(row) = rows.next()? {
        let mut task: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
        task["projectId"] = Value::String(row.get(0)?);
        task["request"] = serde_json::from_str(&row.get::<_, String>(2)?)?;
        tasks.push(task);
    }
    Ok(tasks)
}

fn event(
    db: &Connection,
    project: &str,
    kind: &str,
    goal: &str,
    ticket: Option<&Value>,
    assignment: Option<&str>,
    at: &str,
) -> Result<()> {
    let index: i64 = db.query_row(
        "SELECT COALESCE(MAX(id),0)+1 FROM work_events WHERE project=?",
        [project],
        |r| r.get(0),
    )?;
    let row = json!({
        "id": index, "goalId": goal, "ticketId": ticket.map(|t| &t["id"]),
        "assignmentId": assignment, "version": ticket.map(|t| &t["version"]),
        "type": kind, "createdAt": at,
    });
    db.execute(
        "INSERT INTO work_events VALUES (?,?,?)",
        params![project, index, row.to_string()],
    )?;
    Ok(())
}

fn advance(
    db: &Connection,
    project: &str,
    t: &mut Value,
    status: &str,
    kind: &str,
    assignment: &str,
    at: &str,
) -> Result<()> {
    t["status"] = json!(status);
    t["version"] = json!(
        t["version"]
            .as_i64()
            .ok_or_else(|| conflict("工单版本无效"))?
            + 1
    );
    t["updatedAt"] = json!(at);
    db.execute(
        "UPDATE work_tickets SET body=? WHERE project=? AND id=?",
        params![t.to_string(), project, id(t, "id")?],
    )?;
    event(
        db,
        project,
        kind,
        id(t, "goalId")?,
        Some(t),
        Some(assignment),
        at,
    )
}

pub fn command(db: &Connection, project: &str, op: &str, data: &Value) -> Result<Value> {
    let operation = id(data, "operationId")?;
    let payload = json!([op, data]);
    let receipt = db
        .query_row(
            "SELECT request,response FROM work_receipts WHERE project=? AND operation_id=?",
            [project, operation],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    if let Some((input, reply)) = receipt {
        if serde_json::from_str::<Value>(&input)? != payload {
            return Err(conflict("同一操作标识已用于不同请求"));
        }
        return Ok(serde_json::from_str(&reply)?);
    }
    let at = now();
    let reply = match op {
        "goal" => {
            let key = Uuid::new_v4().to_string();
            let goal =
                json!({"id":key,"title":text(&data["title"],"目标标题",160,false)?,"createdAt":at});
            db.execute(
                "INSERT INTO work_goals VALUES (?,?,?)",
                params![project, key, goal.to_string()],
            )?;
            event(db, project, "goal.created", &key, None, None, &at)?;
            goal
        }
        "ticket" => {
            let goal = id(data, "goalId")?;
            get_record(
                db,
                "SELECT body FROM work_goals WHERE project=? AND id=?",
                project,
                goal,
                "未找到项目目标",
            )?;
            let key = Uuid::new_v4().to_string();
            let description = data
                .get("description")
                .map(|d| text(d, "工单描述", 4000, true))
                .transpose()?
                .unwrap_or("");
            let ticket = json!({
                "id": key, "goalId": goal, "title": text(&data["title"], "工单标题", 160, false)?,
                "description": description, "acceptance": text(&data["acceptance"], "验收标准", 2000, false)?,
                "status": "backlog", "version": 1, "createdAt": at, "updatedAt": at,
            });
            db.execute(
                "INSERT INTO work_tickets VALUES (?,?,?,?)",
                params![project, key, goal, ticket.to_string()],
            )?;
            event(
                db,
                project,
                "ticket.created",
                goal,
                Some(&ticket),
                None,
                &at,
            )?;
            ticket
        }
        "dispatch" | "review" => {
            let mut t = ticket(db, project, id(data, "ticketId")?)?;
            if data["version"].as_i64().is_none_or(|v| v < 1) {
                return Err(invalid("工单版本无效"));
            }
            if t["version"] != data["version"] {
                return Err(conflict("工单已更新，请刷新后重试"));
            }
            match op {
                "dispatch" if t["status"] == "backlog" => dispatch(db, project, &mut t, data, &at)?,
                "review" if t["status"] == "review" => review(db, project, t, data, &at)?,
                _ => return Err(conflict("当前工单状态不允许此操作")),
            }
        }
        _ => return Err(invalid("未知工单操作")),
    };
    db.execute(
        "INSERT INTO work_receipts VALUES (?,?,?,?)",
        params![project, operation, payload.to_string(), reply.to_string()],
    )?;
    Ok(reply)
}

fn dispatch(
    db: &Connection,
    project: &str,
    t: &mut Value,
    data: &Value,
    at: &str,
) -> Result<Value> {
    let host = id(data, "hostId")?;
    if !matches!(host, "bamboo" | "acp" | "demo") {
        return Err(invalid("不支持的执行主机"));
    }
    let context = &data["context"];
    let bot = &context["bot"];
    let knowledge = context["knowledge"]
        .as_array()
        .ok_or_else(|| invalid("派工知识快照无效"))?;
    let mut sources = Vec::new();
    for item in knowledge {
        sources.push(json!({"id":id(item,"id")?,"title":item["title"]}));
    }
    let busy: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM work_assignments
         WHERE project=? AND status IN ('queued','running'))",
        [project],
        |r| r.get(0),
    )?;
    if busy {
        return Err(Error(
            423,
            "该项目已有待执行或执行中的工单，请等待当前执行完成".into(),
        ));
    }
    let ticket_id = id(t, "id")?.to_owned();
    let goal = get_record(
        db,
        "SELECT body FROM work_goals WHERE project=? AND id=?",
        project,
        id(t, "goalId")?,
        "未找到项目目标",
    )?;
    // A failed ACP preflight consumes a generation but contributes no delivery.
    let (generation, previous): (i64, Option<String>) = db.query_row(
        "SELECT COALESCE(MAX(generation),0)+1,
                (SELECT body FROM work_assignments
                 WHERE project=?1 AND ticket_id=?2 AND status!='failed'
                 ORDER BY generation DESC LIMIT 1)
         FROM work_assignments WHERE project=?1 AND ticket_id=?2",
        [project, &ticket_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let key = Uuid::new_v4().to_string();
    let mut request = json!({
        "principal": "local", "assignmentId": key, "generation": generation, "goal": goal["title"],
        "title": t["title"], "description": t["description"], "acceptance": t["acceptance"],
        "inputRevision": t["version"].to_string(), "feedback": "", "context": context,
    });
    if let Some(last) = previous {
        let prior: Value = serde_json::from_str(&last)?;
        if prior["status"] != "rework" {
            return Err(conflict("上一次派工尚未退回"));
        }
        request["feedback"] = prior["review"]["note"].clone();
        request["previousDelivery"] = prior["result"]["summary"].clone();
    }
    let assignment = json!({
        "id": key, "ticketId": ticket_id, "hostId": host, "generation": generation,
        "status": "queued", "executionId": null, "createdAt": at,
        "review": null, "result": null, "binding": null,
        "botId": id(bot,"id")?, "botName": bot["name"],
        "connectionId": id(context, "connectionId")?, "connectionName": context["connectionName"],
        "knowledgeIds": sources.iter().map(|s| &s["id"]).collect::<Vec<_>>(),
        "knowledgeSources": sources,
    });
    db.execute(
        "INSERT INTO work_assignments (project,id,ticket_id,generation,body,request) VALUES (?,?,?,?,?,?)",
        params![project,key,ticket_id,generation,assignment.to_string(),request.to_string()],
    )?;
    advance(db, project, t, "queued", "assignment.queued", &key, at)?;
    Ok(assignment)
}

fn save_assignment(db: &Connection, project: &str, a: &Value) -> Result<()> {
    db.execute(
        "UPDATE work_assignments SET body=? WHERE project=? AND id=?",
        params![a.to_string(), project, id(a, "id")?],
    )?;
    Ok(())
}

fn review(db: &Connection, project: &str, mut t: Value, data: &Value, at: &str) -> Result<Value> {
    let accept = match data["decision"].as_str() {
        Some("accept") => true,
        Some("rework") => false,
        _ => return Err(invalid("请选择验收通过或退回返工")),
    };
    let note = match data.get("note") {
        None if accept => "",
        _ => text(&data["note"], "验收意见", 2000, accept)?,
    };
    let mut a = get_record(
        db,
        "SELECT body FROM work_assignments WHERE project=? AND ticket_id=? AND status='review'",
        project,
        id(&t, "id")?,
        "未找到待验收的交付",
    )?;
    if a["result"]["terminated"] != true {
        return Err(conflict("执行尚未确认终止"));
    }
    a["review"] = json!({"decision":data["decision"],"note":note});
    a["status"] = json!(if accept { "accepted" } else { "rework" });
    save_assignment(db, project, &a)?;
    let (status, kind) = if accept {
        ("accepted", "ticket.accepted")
    } else {
        ("backlog", "ticket.rework")
    };
    advance(db, project, &mut t, status, kind, id(&a, "id")?, at)?;
    Ok(t)
}

fn validate_delivery(result: &Value) -> Result<()> {
    if result["terminated"] != true {
        return Err(conflict("主机尚未确认执行终止，不能提交验收"));
    }
    text(&result["revision"], "交付版本", 160, false)?;
    text(&result["summary"], "交付正文", 262144, false)?;
    let checks = result["checks"]
        .as_array()
        .filter(|c| c.len() <= 100)
        .ok_or_else(|| invalid("检查记录必须是最多 100 项的列表"))?;
    for check in checks {
        text(check, "检查记录", 1000, false)?;
    }
    Ok(())
}

/// A completed first observation includes admission. Validate both halves before
/// updating the ticket so a malformed delivery cannot consume a queued attempt.
pub fn observe(db: &Connection, project: &str, observation: &Value) -> Result<()> {
    let key = id(observation, "assignmentId")?;
    let mut a = get_record(
        db,
        "SELECT body FROM work_assignments WHERE project=? AND id=?",
        project,
        key,
        "未找到派工记录",
    )?;
    if a["generation"] != observation["generation"] || a["status"] == "rework" {
        return Err(conflict("派工轮次已变化或已退回"));
    }
    // Only the ACP adapter can certify that no prompt was sent. A timeout,
    // ambiguous state or existing execution binding must retain the project lock.
    if observation["status"] == "not_started" {
        if a["hostId"] != "acp"
            || a["status"] != "queued"
            || ["executionId", "binding", "result"]
                .iter()
                .any(|&k| !a[k].is_null() || !observation[k].is_null())
        {
            return Err(conflict("无法确认执行尚未开始，保留原派工"));
        }
        let notice = text(&observation["notice"], "未执行原因", 2000, false)?;
        let mut t = ticket(db, project, id(&a, "ticketId")?)?;
        if t["status"] != "queued" {
            return Err(conflict("工单与派工进度不一致"));
        }
        a["status"] = json!("failed");
        a["warning"] = json!(notice);
        save_assignment(db, project, &a)?;
        return advance(
            db,
            project,
            &mut t,
            "backlog",
            "assignment.failed",
            key,
            &now(),
        );
    }
    let execution = id(observation, "executionId")?;
    let binding = &observation["binding"];
    id(binding, "sessionId")?;
    let run = id(binding, "runId")?;
    if run != execution {
        return Err(conflict("执行编号与主机回执不一致"));
    }
    let result = &observation["result"];
    let completed = match observation["status"].as_str() {
        Some("running") if result.is_null() => false,
        Some("completed") => {
            validate_delivery(result)?;
            true
        }
        _ => return Err(conflict("执行状态或交付结果无效")),
    };
    let queued = a["status"] == "queued";
    if queued {
        let used: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM work_assignments WHERE project=? AND execution_id=?)",
            [project, execution],
            |r| r.get(0),
        )?;
        if used {
            return Err(conflict("该执行已绑定其他派工"));
        }
    } else {
        if a["executionId"] != execution || a["binding"] != *binding {
            return Err(conflict("主机回执与首次执行绑定不一致"));
        }
        // A late running notification cannot undo review or acceptance.
        if !completed {
            return Ok(());
        }
        if a["status"] != "running" {
            return if a["result"] == *result {
                Ok(())
            } else {
                Err(conflict("同一次派工不能更换交付结果"))
            };
        }
    }
    let mut t = ticket(db, project, id(&a, "ticketId")?)?;
    if t["status"] != a["status"] {
        return Err(conflict("工单与派工进度不一致"));
    }
    let at = now();
    if queued {
        a["executionId"] = json!(execution);
        a["binding"] = binding.clone();
        a["status"] = json!("running");
        advance(
            db,
            project,
            &mut t,
            "running",
            "assignment.running",
            key,
            &at,
        )?;
    }
    if completed {
        a["result"] = result.clone();
        a["status"] = json!("review");
        advance(
            db,
            project,
            &mut t,
            "review",
            "assignment.submitted",
            key,
            &at,
        )?;
    }
    save_assignment(db, project, &a)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed(db: &Connection, project: &str) -> Result<Value> {
        let goal = command(
            db,
            project,
            "goal",
            &json!({"operationId":"g","title":"改善文档"}),
        )?;
        command(
            db,
            project,
            "ticket",
            &json!({"operationId":"t","goalId":goal["id"],
            "title":"更新示例","description":"说明用法","acceptance":"示例可以执行"}),
        )
    }

    fn dispatch_for(ticket: &Value, op: &str) -> Value {
        json!({"operationId":op,"ticketId":ticket["id"],"version":ticket["version"],"hostId":"bamboo",
        "context":{"bot":{"id":"bot-1","name":"文档助手","instructions":"私有指令"},
            "connectionId":"h-1","connectionName":"本地主机","knowledge":[
                {"id":"k-1","title":"产品说明","content":"私有内容"}
            ]}})
    }

    fn delivered(a: &Value, run: &str) -> Value {
        json!({"assignmentId":a["id"], "generation":a["generation"], "executionId":run,
            "status":"completed","binding":{"sessionId":"s","runId":run},
            "result":{"revision":run,"summary":"上次交付","checks":["已核对"],"terminated":true}})
    }

    fn not_started(a: &Value) -> Value {
        json!({"assignmentId":a["id"], "generation":a["generation"],
               "status":"not_started","notice":"请先登录执行端"})
    }

    #[test]
    fn only_an_unbound_queued_acp_attempt_can_be_released() -> Result<()> {
        let db = Connection::open_in_memory()?;
        init(&db)?;
        for host in ["demo", "bamboo", "acp"] {
            let ticket = seed(&db, host)?;
            let mut send = dispatch_for(&ticket, "send");
            send["hostId"] = json!(host);
            let a = command(&db, host, "dispatch", &send)?;
            let failure = not_started(&a);
            let before = snapshot(&db, host)?;
            if host != "acp" {
                assert_eq!(observe(&db, host, &failure).unwrap_err().0, 409);
                assert_eq!(snapshot(&db, host)?, before);
                continue;
            }
            for (field, value) in [
                ("binding", json!({"sessionId":"s","runId":"r"})),
                ("executionId", json!("r")),
                ("result", json!({"terminated":true})),
                ("generation", json!(2)),
                ("notice", json!("  ")),
                ("status", json!("unknown")),
            ] {
                let mut invalid = failure.clone();
                invalid[field] = value;
                assert!(observe(&db, host, &invalid).is_err());
                assert_eq!(snapshot(&db, host)?, before);
            }
            let mut running = delivered(&a, "r");
            running["status"] = json!("running");
            running["result"] = Value::Null;
            observe(&db, host, &running)?;
            let active = snapshot(&db, host)?;
            assert_eq!(observe(&db, host, &failure).unwrap_err().0, 409);
            assert_eq!(snapshot(&db, host)?, active);
            assert_eq!(active["tickets"][0]["status"], "running");
        }
        Ok(())
    }

    #[test]
    fn acp_preflight_failure_keeps_history_and_the_last_rework_across_retries() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("work.db");
        let db = Connection::open(&path)?;
        init(&db)?;
        let original = seed(&db, "p")?;
        let mut send = dispatch_for(&original, "send");
        send["hostId"] = json!("acp");
        let failed = command(&db, "p", "dispatch", &send)?;
        observe(&db, "p", &not_started(&failed))?;
        drop(db);
        let db = Connection::open(&path)?;
        init(&db)?;
        let history = snapshot(&db, "p")?;
        let back = &history["tickets"][0];
        assert_eq!(back["status"], "backlog");
        assert_eq!(back["version"], 3);
        assert_eq!(history["events"][3]["type"], "assignment.failed");
        assert_eq!(history["assignments"][0]["status"], "failed");
        assert_eq!(history["assignments"][0]["warning"], "请先登录执行端");
        assert_eq!(command(&db, "p", "dispatch", &send)?, failed);
        assert!(pending(&db)?.is_empty());
        let second = command(&db, "p", "dispatch", &dispatch_for(back, "retry"))?;
        let next = &pending(&db)?[0];
        assert_eq!(next["generation"], 2);
        assert_eq!(next["request"]["feedback"], "");
        assert!(next["request"].get("previousDelivery").is_none());
        assert!(observe(&db, "p", &not_started(&failed)).is_err());
        assert!(observe(&db, "p", &delivered(&failed, "stale")).is_err());
        observe(&db, "p", &delivered(&second, "run"))?;
        let mut reopened = command(
            &db,
            "p",
            "review",
            &json!({
                "ticketId":original["id"],"version":6,"operationId":"rework",
                "decision":"rework","note":"请补充运行记录"
            }),
        )?;
        for op in ["third", "fourth"] {
            let mut req = dispatch_for(&reopened, op);
            req["hostId"] = json!("acp");
            let job = command(&db, "p", "dispatch", &req)?;
            observe(&db, "p", &not_started(&job))?;
            reopened = snapshot(&db, "p")?["tickets"][0].clone();
        }
        let last = command(&db, "p", "dispatch", &dispatch_for(&reopened, "fifth"))?;
        assert_eq!(last["generation"], 5);
        let next = &pending(&db)?[0]["request"];
        assert_eq!(next["feedback"], "请补充运行记录");
        assert_eq!(next["previousDelivery"], "上次交付");
        let board = snapshot(&db, "p")?;
        let states: Vec<_> = board["assignments"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| &v["status"])
            .collect();
        assert_eq!(states, ["failed", "rework", "failed", "failed", "queued"]);
        Ok(())
    }

    #[test]
    fn caller_rollback_restores_versions_events_and_receipts() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        init(&db)?;
        let ticket = seed(&db, "project")?;
        let initial = snapshot(&db, "project")?;
        let mut data = dispatch_for(&ticket, "send");
        data["hostId"] = json!("acp");
        let transaction = db.transaction()?;
        let assignment = command(&transaction, "project", "dispatch", &data)?;
        let mut completed = delivered(&assignment, "original");
        completed["executionId"] = json!("another");
        assert_eq!(
            observe(&transaction, "project", &completed).unwrap_err().0,
            409
        );
        assert_eq!(pending(&transaction)?[0]["status"], "queued");
        completed["executionId"] = json!("original");
        observe(&transaction, "project", &completed)?;
        completed["result"]["revision"] = json!("replacement");
        assert_eq!(
            observe(&transaction, "project", &completed).unwrap_err().0,
            409
        );
        assert_eq!(
            snapshot(&transaction, "project")?["tickets"][0]["version"],
            4
        );
        transaction.rollback()?;
        assert_eq!(snapshot(&db, "project")?, initial);
        assert!(pending(&db)?.is_empty());
        data["hostId"] = json!("demo");
        let retry = command(&db, "project", "dispatch", &data)?;
        assert_ne!(retry["id"], assignment["id"]);
        observe(&db, "project", &delivered(&retry, "original"))?;
        assert_eq!(snapshot(&db, "project")?["tickets"][0]["status"], "review");
        Ok(())
    }

    #[test]
    fn project_scopes_receipts_queries_and_busy_state() -> Result<()> {
        let db = Connection::open_in_memory()?;
        init(&db)?;
        let a = seed(&db, "a")?;
        let b = seed(&db, "b")?;
        let other = command(
            &db,
            "a",
            "ticket",
            &json!({"operationId":"t2","goalId":a["goalId"],
            "title":"第二个任务","acceptance":"可验证"}),
        )?;
        let send = dispatch_for(&a, "send");
        let first = command(&db, "a", "dispatch", &send)?;
        assert_eq!(command(&db, "a", "dispatch", &send)?, first);
        let mut changed = send.clone();
        changed["context"]["bot"]["name"] = json!("改名");
        assert_eq!(command(&db, "a", "dispatch", &changed).unwrap_err().0, 409);
        assert_eq!(command(&db, "b", "dispatch", &send).unwrap_err().0, 404);
        assert_eq!(
            command(&db, "a", "dispatch", &dispatch_for(&other, "busy"))
                .unwrap_err()
                .0,
            423
        );
        let second = command(&db, "b", "dispatch", &dispatch_for(&b, "send"))?;
        assert_eq!(pending(&db)?.len(), 2);
        let receipt = delivered(&first, "run");
        assert_eq!(observe(&db, "b", &receipt).unwrap_err().0, 404);
        observe(&db, "a", &receipt)?;
        observe(&db, "a", &receipt)?;
        let board = snapshot(&db, "a")?;
        assert_eq!(
            board["assignments"],
            json!([{
                "id":first["id"], "ticketId":a["id"],"generation":1,"hostId":"bamboo","status":"review",
                "createdAt":first["createdAt"],"executionId":"run","binding":receipt["binding"],"result":receipt["result"],
                "review":null,"botId":"bot-1","botName":"文档助手","connectionId":"h-1","connectionName":"本地主机",
                "knowledgeIds":["k-1"],"knowledgeSources":[{"id":"k-1","title":"产品说明"}]
            }])
        );
        assert!(!board.to_string().contains("私有"));
        assert_eq!(board["tickets"][0]["version"], 4);
        assert_eq!(board["events"].as_array().unwrap().len(), 6);
        assert_eq!(snapshot(&db, "b")?["assignments"], json!([second]));
        assert_eq!(pending(&db)?[0]["projectId"], "b");
        command(&db, "a", "dispatch", &dispatch_for(&other, "busy"))?;
        Ok(())
    }

    #[test]
    fn rework_keeps_the_prior_delivery_and_never_reopens_an_old_generation() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("board.db");
        let db = Connection::open(&path)?;
        init(&db)?;
        let ticket = seed(&db, "p")?;
        let send = dispatch_for(&ticket, "send");
        let first = command(&db, "p", "dispatch", &send)?;
        let delivery = delivered(&first, "run-1");
        let mut bad = delivery.clone();
        bad["result"]["terminated"] = json!(false);
        assert_eq!(observe(&db, "p", &bad).unwrap_err().0, 409);
        assert_eq!(pending(&db)?[0]["status"], "queued");
        let mut running = delivery.clone();
        running["status"] = json!("running");
        running["result"] = Value::Null;
        observe(&db, "p", &running)?;
        drop(db);
        let db = Connection::open(&path)?;
        init(&db)?;
        observe(&db, "p", &running)?;
        assert_eq!(command(&db, "p", "dispatch", &send)?, first);
        let mut invalid = delivery.clone();
        invalid["binding"]["sessionId"] = json!("different");
        for stale in [&invalid, &delivered(&first, "run-2")] {
            assert_eq!(observe(&db, "p", stale).unwrap_err().0, 409);
        }
        observe(&db, "p", &delivery)?;
        let note = json!({"ticketId":ticket["id"],"version":4,"operationId":"redo","decision":"rework","note":"补图"});
        let reopened = command(&db, "p", "review", &note)?;
        assert_eq!(reopened["status"], "backlog");
        assert!(pending(&db)?.is_empty());
        let second = command(&db, "p", "dispatch", &dispatch_for(&reopened, "again"))?;
        let work = &pending(&db)?[0];
        assert_eq!(work["generation"], 2);
        assert_eq!(work["request"]["feedback"], "补图");
        assert_eq!(work["request"]["previousDelivery"], "上次交付");
        assert_eq!(work["request"]["inputRevision"], "5");
        assert_eq!(work["request"]["context"], send["context"]);
        assert_eq!(observe(&db, "p", &delivery).unwrap_err().0, 409);
        assert_eq!(
            observe(&db, "p", &delivered(&second, "run-1"))
                .unwrap_err()
                .0,
            409
        );
        let mut stale = delivered(&second, "run-2");
        stale["generation"] = json!(1);
        assert_eq!(observe(&db, "p", &stale).unwrap_err().0, 409);
        observe(&db, "p", &delivered(&second, "run-2"))?;
        let mut accept =
            json!({"ticketId":ticket["id"],"version":4,"operationId":"ok","decision":"accept"});
        assert_eq!(command(&db, "p", "review", &accept).unwrap_err().0, 409);
        accept["version"] = json!(8);
        let closed = command(&db, "p", "review", &accept)?;
        assert_eq!(closed["version"], 9);
        assert_eq!(command(&db, "p", "review", &accept)?, closed);
        let history = snapshot(&db, "p")?;
        assert_eq!(history["assignments"][0]["review"]["note"], "补图");
        assert_eq!(history["assignments"][0]["result"], delivery["result"]);
        assert_eq!(history["assignments"][1]["status"], "accepted");
        assert_eq!(history["events"].as_array().unwrap().len(), 10);
        Ok(())
    }
}
