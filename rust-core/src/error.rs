use serde::Serialize;
use serde_json::json;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum RustLeafError {
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("ZIP error: {0}")]
    Zip(#[from] zip::result::ZipError),

    #[error("XML error: {0}")]
    Xml(#[from] quick_xml::Error),

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Invalid request: {0}")]
    InvalidRequest(String),

    #[error("Security violation: {0}")]
    Security(String),

    #[error("Unsupported format: {0}")]
    UnsupportedFormat(String),

    #[error("Internal error: {0}")]
    Internal(String),
}

impl RustLeafError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Io(_) => "IO_ERROR",
            Self::Json(_) => "JSON_ERROR",
            Self::Zip(_) => "ZIP_ERROR",
            Self::Xml(_) => "XML_ERROR",
            Self::NotFound(_) => "NOT_FOUND",
            Self::InvalidRequest(_) => "INVALID_REQUEST",
            Self::Security(_) => "SECURITY_VIOLATION",
            Self::UnsupportedFormat(_) => "UNSUPPORTED_FORMAT",
            Self::Internal(_) => "INTERNAL_ERROR",
        }
    }
}

pub type Result<T> = std::result::Result<T, RustLeafError>;

pub fn ok_envelope<T: Serialize>(data: T) -> String {
    match serde_json::to_value(data) {
        Ok(val) => serde_json::to_string(&json!({ "ok": true, "data": val }))
            .unwrap_or_else(|e| err_json("JSON_ERROR", &e.to_string())),
        Err(e) => err_json("JSON_ERROR", &e.to_string()),
    }
}

pub fn err_envelope(err: &RustLeafError) -> String {
    err_json(err.code(), &err.to_string())
}

pub fn err_json(code: &str, message: &str) -> String {
    serde_json::to_string(&json!({
        "ok": false,
        "error": {
            "code": code,
            "message": message
        }
    }))
    .unwrap_or_else(|_| {
        "{\"ok\":false,\"error\":{\"code\":\"INTERNAL_ERROR\",\"message\":\"Serialization failure\"}}"
            .to_string()
    })
}
