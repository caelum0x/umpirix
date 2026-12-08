mod engine;
pub mod http;
#[cfg(feature = "native")]
pub mod native;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

pub use engine::run_local;

#[derive(Debug, Deserialize)]
pub struct Request {
    pub model: Option<String>,
    pub state: Value,
    pub questions: BTreeMap<String, Question>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type")]
pub enum Question {
    #[serde(rename = "noul")]
    Noul {
        instructions: String,
        criteria: Option<NoulCriteria>,
    },
    #[serde(rename = "choice")]
    Choice {
        instructions: String,
        criteria: BTreeMap<String, Option<String>>,
    },
    #[serde(rename = "score")]
    Score {
        instructions: String,
        criteria: Vec<String>,
    },
}

#[derive(Debug, Deserialize)]
pub struct NoulCriteria {
    #[serde(rename = "true")]
    pub yes: Option<String>,
    #[serde(rename = "false")]
    pub no: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Response {
    pub model: String,
    pub answers: BTreeMap<String, Answer>,
    pub usage: Usage,
    pub latency_ms: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Usage {
    pub input_tokens: u32,
    pub output_tokens: u32,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(tag = "type")]
pub enum Answer {
    #[serde(rename = "noul")]
    Noul { noul: f64 },
    #[serde(rename = "choice")]
    Choice {
        choice: String,
        probabilities: BTreeMap<String, f64>,
        confidence: f64,
    },
    #[serde(rename = "score")]
    Score {
        score: f64,
        legend: BTreeMap<String, String>,
        probabilities: BTreeMap<String, f64>,
        confidence: f64,
    },
}

/// Evaluate a raw `/v1/systemone`-shaped JSON request and return the raw JSON response.
/// Default build (no `native` feature): always the pure-Rust engine below -- no native
/// `.so`, no `DYLD_LIBRARY_PATH`/`LD_LIBRARY_PATH`, no manual step, on any box. With
/// `--features native`, tries the faster C++ kernel first and falls back to pure Rust
/// if it errors, so the HTTP server (`http.rs`) is just as zero-manual-step either way.
pub fn ask_json(raw: &str) -> Result<String, String> {
    #[cfg(feature = "native")]
    {
        if let Ok(out) = native::eval_json(raw) {
            return Ok(out);
        }
    }
    let req: Request = serde_json::from_str(raw).map_err(|e| format!("invalid request json: {e}"))?;
    let res = ask(req);
    serde_json::to_string(&res).map_err(|e| format!("could not serialize response: {e}"))
}

pub fn ask(req: Request) -> Response {
    let model = req
        .model
        .clone()
        .unwrap_or_else(|| "system-one".to_string());
    run_local(&req, &model)
}

/// Engine identity string. Native build reports the C++ kernel's own version; the
/// default pure-Rust build reports its own, with no native call at all.
pub fn version() -> String {
    #[cfg(feature = "native")]
    {
        return native::version();
    }
    #[cfg(not(feature = "native"))]
    {
        format!("openjev-rust-pure/{}", env!("CARGO_PKG_VERSION"))
    }
}
