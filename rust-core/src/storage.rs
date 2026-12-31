use crate::error::{Result, RustLeafError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChapterMeta {
    pub index: usize,
    pub title: String,
    pub href: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookRecord {
    pub id: String,
    pub title: String,
    pub author: String,
    pub language: String,
    pub format: String,
    #[serde(rename = "chapterCount")]
    pub chapter_count: usize,
    #[serde(rename = "coverPath")]
    pub cover_path: Option<String>,
    #[serde(rename = "sourcePath")]
    pub source_path: String,
    #[serde(rename = "addedAt")]
    pub added_at: u64,
    #[serde(rename = "lastOpenedAt")]
    pub last_opened_at: Option<u64>,
    #[serde(rename = "lastChapter")]
    pub last_chapter: usize,
    #[serde(rename = "lastProgress")]
    pub last_progress: f64,
    pub chapters: Vec<ChapterMeta>,
    #[serde(rename = "extMeta", default)]
    pub ext_meta: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Annotation {
    pub id: String,
    #[serde(rename = "bookId")]
    pub book_id: String,
    #[serde(rename = "chapterIndex")]
    pub chapter_index: usize,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub quote: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub offset: Option<usize>,
    #[serde(rename = "createdAt", default)]
    pub created_at: u64,
    #[serde(rename = "extMeta", default)]
    pub ext_meta: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtensionEntry {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub description: String,
    pub enabled: bool,
    pub sha256: String,
    #[serde(rename = "installedAt")]
    pub installed_at: u64,
    #[serde(rename = "manifest")]
    pub manifest: Value,
    #[serde(default)]
    pub errors: Vec<ExtensionErrorLog>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtensionErrorLog {
    pub timestamp: u64,
    pub source: String,
    pub message: String,
}

pub fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn ensure_dirs(data_dir: &Path) -> Result<()> {
    for sub in ["books", "covers", "extensions", "ext_data", "index", "backups"] {
        fs::create_dir_all(data_dir.join(sub))?;
    }
    let lib_path = data_dir.join("library.json");
    if !lib_path.exists() {
        atomic_write_json(&lib_path, &json!([]))?;
    }
    let settings_path = data_dir.join("settings.json");
    if !settings_path.exists() {
        atomic_write_json(
            &settings_path,
            &json!({
                "theme": "light",
                "fontSize": 18,
                "lineHeight": 1.6,
                "marginX": 20,
                "measure": 680
            }),
        )?;
    }
    let ext_path = data_dir.join("extensions.json");
    if !ext_path.exists() {
        atomic_write_json(&ext_path, &json!([]))?;
    }
    Ok(())
}

pub fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp_name = format!(
        ".{}.{}.tmp",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("file"),
        now_millis()
    );
    let tmp_path = path.with_file_name(tmp_name);
    {
        let mut f = File::create(&tmp_path)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    fs::rename(&tmp_path, path)?;
    Ok(())
}

pub fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(value)?;
    atomic_write_bytes(path, &bytes)
}

pub fn read_json<T: for<'de> Deserialize<'de>>(path: &Path, default: T) -> Result<T> {
    if !path.exists() {
        return Ok(default);
    }
    let raw = fs::read_to_string(path)?;
    if raw.trim().is_empty() {
        return Ok(default);
    }
    Ok(serde_json::from_str(&raw)?)
}

pub fn safe_id(raw: &str) -> Result<String> {
    if raw.is_empty()
        || raw.len() > 128
        || raw.contains('/')
        || raw.contains('\\')
        || raw.contains("..")
        || !raw
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return Err(RustLeafError::Security(format!("Invalid identifier: {raw}")));
    }
    Ok(raw.to_string())
}

// --- Library CRUD ---

pub fn list_books(data_dir: &Path) -> Result<Vec<BookRecord>> {
    read_json(&data_dir.join("library.json"), Vec::new())
}

pub fn save_books(data_dir: &Path, books: &[BookRecord]) -> Result<()> {
    atomic_write_json(&data_dir.join("library.json"), &books)
}

pub fn get_book(data_dir: &Path, book_id: &str) -> Result<BookRecord> {
    let id = safe_id(book_id)?;
    list_books(data_dir)?
        .into_iter()
        .find(|b| b.id == id)
        .ok_or_else(|| RustLeafError::NotFound(format!("Book not found: {id}")))
}

pub fn upsert_book(data_dir: &Path, book: BookRecord) -> Result<BookRecord> {
    let mut books = list_books(data_dir)?;
    if let Some(existing) = books.iter_mut().find(|b| b.id == book.id) {
        *existing = book.clone();
    } else {
        books.insert(0, book.clone());
    }
    save_books(data_dir, &books)?;
    Ok(book)
}

pub fn delete_book(data_dir: &Path, book_id: &str) -> Result<bool> {
    let id = safe_id(book_id)?;
    let mut books = list_books(data_dir)?;
    let before = books.len();
    books.retain(|b| b.id != id);
    if books.len() == before {
        return Ok(false);
    }
    save_books(data_dir, &books)?;
    let book_dir = data_dir.join("books").join(&id);
    if book_dir.exists() {
        let _ = fs::remove_dir_all(&book_dir);
    }
    let cover_dir = data_dir.join("covers");
    if let Ok(entries) = fs::read_dir(cover_dir) {
        for entry in entries.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                if name.starts_with(&format!("{id}.")) {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
    let ann_path = data_dir.join("index").join(format!("ann_{id}.json"));
    if ann_path.exists() {
        let _ = fs::remove_file(ann_path);
    }
    Ok(true)
}

pub fn update_book_meta(data_dir: &Path, book_id: &str, patch: &Value) -> Result<BookRecord> {
    let id = safe_id(book_id)?;
    let mut books = list_books(data_dir)?;
    let book = books
        .iter_mut()
        .find(|b| b.id == id)
        .ok_or_else(|| RustLeafError::NotFound(format!("Book not found: {id}")))?;
    if let Some(obj) = patch.as_object() {
        if let Some(v) = obj.get("title").and_then(|v| v.as_str()) {
            book.title = v.to_string();
        }
        if let Some(v) = obj.get("author").and_then(|v| v.as_str()) {
            book.author = v.to_string();
        }
        if let Some(v) = obj.get("language").and_then(|v| v.as_str()) {
            book.language = v.to_string();
        }
        if let Some(v) = obj.get("lastOpenedAt").and_then(|v| v.as_u64()) {
            book.last_opened_at = Some(v);
        }
        if let Some(v) = obj.get("lastChapter").and_then(|v| v.as_u64()) {
            book.last_chapter = v as usize;
        }
        if let Some(v) = obj.get("lastProgress").and_then(|v| v.as_f64()) {
            book.last_progress = v.clamp(0.0, 1.0);
        }
        if let Some(v) = obj.get("extMeta") {
            if let (Some(dst), Some(src)) = (book.ext_meta.as_object_mut(), v.as_object()) {
                for (k, val) in src {
                    dst.insert(k.clone(), val.clone());
                }
            } else {
                book.ext_meta = v.clone();
            }
        }
    }
    let updated = book.clone();
    save_books(data_dir, &books)?;
    Ok(updated)
}

// --- Annotations CRUD ---

fn ann_path(data_dir: &Path, book_id: &str) -> Result<PathBuf> {
    let id = safe_id(book_id)?;
    Ok(data_dir.join("index").join(format!("ann_{id}.json")))
}

pub fn list_annotations(data_dir: &Path, book_id: &str) -> Result<Vec<Annotation>> {
    read_json(&ann_path(data_dir, book_id)?, Vec::new())
}

pub fn save_annotation(data_dir: &Path, mut ann: Annotation) -> Result<Annotation> {
    if ann.id.is_empty() {
        ann.id = format!("ann_{}", now_millis());
    }
    if ann.created_at == 0 {
        ann.created_at = now_millis();
    }
    let path = ann_path(data_dir, &ann.book_id)?;
    let mut items: Vec<Annotation> = read_json(&path, Vec::new())?;
    if let Some(existing) = items.iter_mut().find(|a| a.id == ann.id) {
        *existing = ann.clone();
    } else {
        items.push(ann.clone());
    }
    atomic_write_json(&path, &items)?;
    Ok(ann)
}

pub fn delete_annotation(data_dir: &Path, ann_id: &str, book_id: Option<&str>) -> Result<bool> {
    if let Some(bid) = book_id {
        let path = ann_path(data_dir, bid)?;
        let mut items: Vec<Annotation> = read_json(&path, Vec::new())?;
        let before = items.len();
        items.retain(|a| a.id != ann_id);
        if items.len() != before {
            atomic_write_json(&path, &items)?;
            return Ok(true);
        }
        return Ok(false);
    }
    let index_dir = data_dir.join("index");
    if let Ok(entries) = fs::read_dir(index_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if name.starts_with("ann_") && name.ends_with(".json") {
                    let mut items: Vec<Annotation> = read_json(&p, Vec::new())?;
                    let before = items.len();
                    items.retain(|a| a.id != ann_id);
                    if items.len() != before {
                        atomic_write_json(&p, &items)?;
                        return Ok(true);
                    }
                }
            }
        }
    }
    Ok(false)
}

// --- KV Storage ---

fn kv_file_path(data_dir: &Path, namespace: &str) -> Result<PathBuf> {
    if namespace == "settings" {
        return Ok(data_dir.join("settings.json"));
    }
    if namespace == "app" {
        return Ok(data_dir.join("app_kv.json"));
    }
    if let Some(ext_id) = namespace.strip_prefix("ext:") {
        let id = safe_id(ext_id)?;
        let dir = data_dir.join("ext_data").join(&id);
        fs::create_dir_all(&dir)?;
        return Ok(dir.join("data.json"));
    }
    let clean = safe_id(namespace)?;
    Ok(data_dir.join("ext_data").join(format!("{clean}.json")))
}

pub fn kv_get(data_dir: &Path, namespace: &str, key: &str) -> Result<Value> {
    let path = kv_file_path(data_dir, namespace)?;
    let map: HashMap<String, Value> = read_json(&path, HashMap::new())?;
    Ok(map.get(key).cloned().unwrap_or(Value::Null))
}

pub fn kv_set(data_dir: &Path, namespace: &str, key: &str, value: Value) -> Result<Value> {
    let path = kv_file_path(data_dir, namespace)?;
    let mut map: HashMap<String, Value> = read_json(&path, HashMap::new())?;
    map.insert(key.to_string(), value.clone());
    atomic_write_json(&path, &map)?;
    Ok(value)
}

pub fn kv_delete(data_dir: &Path, namespace: &str, key: &str) -> Result<bool> {
    let path = kv_file_path(data_dir, namespace)?;
    let mut map: HashMap<String, Value> = read_json(&path, HashMap::new())?;
    let removed = map.remove(key).is_some();
    if removed {
        atomic_write_json(&path, &map)?;
    }
    Ok(removed)
}

pub fn kv_list(data_dir: &Path, namespace: &str) -> Result<HashMap<String, Value>> {
    let path = kv_file_path(data_dir, namespace)?;
    read_json(&path, HashMap::new())
}

// --- Extensions Registry ---

pub fn list_extensions(data_dir: &Path) -> Result<Vec<ExtensionEntry>> {
    read_json(&data_dir.join("extensions.json"), Vec::new())
}

pub fn save_extensions(data_dir: &Path, list: &[ExtensionEntry]) -> Result<()> {
    atomic_write_json(&data_dir.join("extensions.json"), &list)
}

pub fn set_extension_enabled(data_dir: &Path, ext_id: &str, enabled: bool) -> Result<ExtensionEntry> {
    let id = safe_id(ext_id)?;
    let mut list = list_extensions(data_dir)?;
    let entry = list
        .iter_mut()
        .find(|e| e.id == id)
        .ok_or_else(|| RustLeafError::NotFound(format!("Extension not found: {id}")))?;
    entry.enabled = enabled;
    let updated = entry.clone();
    save_extensions(data_dir, &list)?;
    Ok(updated)
}

pub fn append_extension_error(
    data_dir: &Path,
    ext_id: &str,
    source: &str,
    message: &str,
) -> Result<()> {
    let id = safe_id(ext_id)?;
    let mut list = list_extensions(data_dir)?;
    if let Some(entry) = list.iter_mut().find(|e| e.id == id) {
        entry.errors.push(ExtensionErrorLog {
            timestamp: now_millis(),
            source: source.to_string(),
            message: message.to_string(),
        });
        if entry.errors.len() > 50 {
            let drain = entry.errors.len() - 50;
            entry.errors.drain(0..drain);
        }
        save_extensions(data_dir, &list)?;
    }
    Ok(())
}

pub fn get_extension_errors(data_dir: &Path, ext_id: &str) -> Result<Vec<ExtensionErrorLog>> {
    let id = safe_id(ext_id)?;
    let list = list_extensions(data_dir)?;
    let entry = list
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| RustLeafError::NotFound(format!("Extension not found: {id}")))?;
    Ok(entry.errors)
}
