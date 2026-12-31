mod board;
use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;
use std::fmt;

#[derive(Debug)]
pub struct Error(pub u16, pub String);
pub type Result<T> = std::result::Result<T, Error>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.1)
    }
}
impl std::error::Error for Error {}
impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        Self(500, "数据库操作失败".into())
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self(400, "无法解析 JSON".into())
    }
}
impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        Self(500, "无法访问本机目录或执行客户端".into())
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (
            StatusCode::from_u16(self.0).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            Json(json!({"error":self.1})),
        )
            .into_response()
    }
}
mod bridge;
mod catalog;
#[cfg(test)]
mod catalog_tests;

use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    middleware::{self, Next},
    routing::{get, post},
};
use rusqlite::{Connection, TransactionBehavior};
use serde_json::Value;
use std::{
    collections::HashMap,
    env, fs,
    net::Ipv4Addr,
    path::PathBuf,
    sync::{Arc, Mutex, mpsc},
    thread,
};

#[derive(Clone)]
struct App {
    home: PathBuf,
    db: Arc<Mutex<Connection>>,
    available: Arc<Vec<Value>>,
    port: u16,
}

impl App {
    fn transaction<T>(&self, operation: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let mut db = self
            .db
            .lock()
            .map_err(|_| Error(503, "无法访问项目数据".into()))?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = operation(&tx)?;
        tx.commit()?;
        Ok(result)
    }
}

async fn local(State(app): State<App>, request: Request, next: Next) -> Result<Response> {
    let headers = request.headers();
    let host = headers
        .get("host")
        .and_then(|s| s.to_str().ok())
        .unwrap_or_default();
    if (host != format!("127.0.0.1:{}", app.port) && host != format!("localhost:{}", app.port))
        || headers
            .get("origin")
            .is_some_and(|origin| origin.to_str().ok() != Some(&format!("http://{host}")))
    {
        return Err(Error(403, "只接受本机同源请求".into()));
    }
    let mut response = next.run(request).await;
    let h = response.headers_mut();
    h.insert("cache-control", "no-store".parse().unwrap());
    h.insert("x-content-type-options", "nosniff".parse().unwrap());
    h.insert("content-security-policy","default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'".parse().unwrap());
    Ok(response)
}

async fn read_board(
    State(app): State<App>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Value>> {
    let project = query.get("project").map(String::as_str);
    app.transaction(|db| catalog::snapshot(db, project, &app.available))
        .map(Json)
}

async fn post_command(
    State(app): State<App>,
    Path(path): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let segments: Vec<_> = path.split('/').collect();
    app.transaction(|db| catalog::command(db, &app.home, &app.available, &segments, &body))
        .map(Json)
}

async fn shutdown() {
    #[cfg(unix)]
    {
        let mut term =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}

#[tokio::main]
async fn main() -> Result<()> {
    let home = env::var_os("DUBHIVE_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            std::env::home_dir()
                .expect("请设置 DUBHIVE_HOME")
                .join(".dubhive/projects-local")
        });
    let mut dirs = fs::DirBuilder::new();
    dirs.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut dirs, 0o700);
    dirs.create(&home)?;
    let home = home.canonicalize()?;
    fs::create_dir_all(home.join("projects"))?;
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(home.join("platform.lock"))?;
    lock.try_lock()
        .map_err(|_| Error(409, "此目录已有 Dubhive 实例".into()))?;
    let port = env::var("DUBHIVE_PORT")
        .unwrap_or_else(|_| "4317".into())
        .parse::<u16>()
        .map_err(|_| Error(400, "无效端口".into()))?;
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
    let db = Connection::open(home.join("platform.sqlite"))?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;")?;
    catalog::init(&db)?;
    catalog::verify_workspaces(&db, &home)?;
    let mut client = bridge::Client::start(&home)?;
    let available = client.attach(&db)?;
    catalog::refresh_connections(&db, &available)?;
    let port = listener.local_addr()?.port();
    let app = App {
        db: Arc::new(Mutex::new(db)),
        home,
        available: Arc::new(available),
        port,
    };
    let router = Router::new()
        .route(
            "/",
            get(|| async { axum::response::Html(include_str!("../web/index.html")) }),
        )
        .route(
            "/app.js",
            get(|| async {
                (
                    [("content-type", "text/javascript; charset=utf-8")],
                    include_str!("../web/app.js"),
                )
            }),
        )
        .route(
            "/platform.js",
            get(|| async {
                (
                    [("content-type", "text/javascript; charset=utf-8")],
                    include_str!("../web/platform.js"),
                )
            }),
        )
        .route(
            "/styles.css",
            get(|| async {
                (
                    [("content-type", "text/css; charset=utf-8")],
                    include_str!("../web/styles.css"),
                )
            }),
        )
        .route("/favicon.ico", get(|| async { StatusCode::NO_CONTENT }))
        .route("/api/board", get(read_board))
        .route("/api/{*path}", post(post_command))
        .layer(DefaultBodyLimit::max(128 * 1024))
        .layer(middleware::from_fn_with_state(app.clone(), local))
        .with_state(app.clone());
    let (stop, receiver) = mpsc::channel();
    let worker = thread::spawn(move || bridge::run(app, client, receiver));
    println!("Dubhive · 枢巢   http://127.0.0.1:{port}");
    let result = axum::serve(listener, router)
        .with_graceful_shutdown(shutdown())
        .await;
    let _ = stop.send(());
    let _ = worker.join();
    Ok(result?)
}
