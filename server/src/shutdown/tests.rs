//! Tests for the drain: a request in flight finishes, and one that never would is cut at the
//! limit.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::time::{Duration, Instant};

use axum::routing::get;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::*;

/// The server on a free port, stopping when `stop` fires, with handlers that take as long as
/// their path says.
async fn running(
    limit: Duration,
) -> (
    SocketAddr,
    tokio::sync::oneshot::Sender<()>,
    tokio::task::JoinHandle<std::io::Result<()>>,
) {
    let app = Router::new()
        .route(
            "/slow",
            get(|| async {
                tokio::time::sleep(Duration::from_millis(300)).await;
                "done"
            }),
        )
        .route("/never", get(std::future::pending::<&'static str>));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (fire, stop) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(serve(
        listener,
        app,
        async move {
            let _ = stop.await;
        },
        limit,
    ));
    (addr, fire, server)
}

/// Send a bare HTTP/1.1 request and read whatever comes back before the connection closes.
async fn ask(addr: SocketAddr, path: &str) -> String {
    let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
    let request = format!("GET {path} HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    let _ = stream.read_to_string(&mut answer).await;
    answer
}

#[tokio::test]
async fn a_request_in_flight_finishes_before_the_server_stops() {
    let (addr, fire, server) = running(Duration::from_secs(5)).await;
    let request = tokio::spawn(ask(addr, "/slow"));
    tokio::time::sleep(Duration::from_millis(50)).await;

    fire.send(()).unwrap();
    let answer = request.await.unwrap();

    assert!(answer.ends_with("done"), "{answer}");
    server.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_request_that_never_finishes_is_cut_at_the_limit() {
    let (addr, fire, server) = running(Duration::from_millis(200)).await;
    let _hanging = tokio::spawn(ask(addr, "/never"));
    tokio::time::sleep(Duration::from_millis(50)).await;

    let started = Instant::now();
    fire.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(3), server)
        .await
        .expect("the server stops at the limit")
        .unwrap()
        .unwrap();
    assert!(started.elapsed() >= Duration::from_millis(200));
}
