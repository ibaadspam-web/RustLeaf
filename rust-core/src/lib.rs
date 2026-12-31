mod book_import;
mod crypto;
mod error;
mod ext_pkg;
mod search;
mod storage;

use crate::error::{err_envelope, err_json, ok_envelope, Result, RustLeafError};
use jni::objects::{JClass, JString};
use jni::sys::jstring;
use jni::JNIEnv;
use serde::Deserialize;
use serde_json::{json, Value};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;

#[derive(Deserialize)]
struct RpcRequest {
    method: String,
    #[serde(default)]
    params: Value,
}

fn req_str<'a>(params: &'a Value, key: &str) -> Result<&'a str> {
    params
        .get(key)
        .and_then(|v| v.as_str())
        .ok_or_else(|| RustLeafError::InvalidRequest(format!("Missing string param: {key}")))
}

fn dispatch(data_dir: &Path, request_json: &str) -> Result<String> {
    let req: RpcRequest = serde_json::from_str(request_json)?;
    let p = &req.params;

    match req.method.as_str() {
        "core.init" => {
            storage::ensure_dirs(data_dir)?;
            Ok(ok_envelope(json!({ "ready": true, "version": "5.0.0" })))
        }

        "book.import" => {
            let source_path = req_str(p, "sourcePath")?;
            let original_name = req_str(p, "originalName")?;
            let record = book_import::import_book(data_dir, Path::new(source_path), original_name)?;
            Ok(ok_envelope(record))
        }
        "book.list" => Ok(ok_envelope(storage::list_books(data_dir)?)),
        "book.get" => {
            let id = req_str(p, "bookId")?;
            Ok(ok_envelope(storage::get_book(data_dir, id)?))
        }
        "book.delete" => {
            let id = req_str(p, "bookId")?;
            let deleted = storage::delete_book(data_dir, id)?;
            Ok(ok_envelope(json!({ "deleted": deleted })))
        }
        "book.updateMeta" => {
            let id = req_str(p, "bookId")?;
            let patch = p.get("patch").unwrap_or(&Value::Null);
            Ok(ok_envelope(storage::update_book_meta(data_dir, id, patch)?))
        }

        "chapter.read" => {
            let id = req_str(p, "bookId")?;
            let idx = p.get("chapterIndex").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
            Ok(ok_envelope(book_import::read_chapter(data_dir, id, idx)?))
        }

        "search.query" => {
            let scope = p.get("scope").and_then(|v| v.as_str()).unwrap_or("library");
            let query = req_str(p, "query")?;
            let book_id = p.get("bookId").and_then(|v| v.as_str());
            let limit = p.get("limit").and_then(|v| v.as_u64()).unwrap_or(50) as usize;
            Ok(ok_envelope(search::search_query(
                data_dir, scope, query, book_id, limit,
            )?))
        }

        "annotation.list" => {
            let id = req_str(p, "bookId")?;
            Ok(ok_envelope(storage::list_annotations(data_dir, id)?))
        }
        "annotation.save" => {
            let ann_val = p.get("ann").cloned().unwrap_or_else(|| p.clone());
            let ann: storage::Annotation = serde_json::from_value(ann_val)?;
            Ok(ok_envelope(storage::save_annotation(data_dir, ann)?))
        }
        "annotation.delete" => {
            let id = req_str(p, "id")?;
            let book_id = p.get("bookId").and_then(|v| v.as_str());
            let deleted = storage::delete_annotation(data_dir, id, book_id)?;
            Ok(ok_envelope(json!({ "deleted": deleted })))
        }

        "kv.get" => {
            let ns = req_str(p, "namespace")?;
            let key = req_str(p, "key")?;
            Ok(ok_envelope(storage::kv_get(data_dir, ns, key)?))
        }
        "kv.set" => {
            let ns = req_str(p, "namespace")?;
            let key = req_str(p, "key")?;
            let val = p.get("value").cloned().unwrap_or(Value::Null);
            Ok(ok_envelope(storage::kv_set(data_dir, ns, key, val)?))
        }
        "kv.delete" => {
            let ns = req_str(p, "namespace")?;
            let key = req_str(p, "key")?;
            let deleted = storage::kv_delete(data_dir, ns, key)?;
            Ok(ok_envelope(json!({ "deleted": deleted })))
        }
        "kv.list" => {
            let ns = req_str(p, "namespace")?;
            Ok(ok_envelope(storage::kv_list(data_dir, ns)?))
        }

        "ext.inspectArchive" => {
            let zip_path = req_str(p, "zipPath")?;
            Ok(ok_envelope(ext_pkg::inspect_archive(Path::new(zip_path))?))
        }
        "ext.installArchive" => {
            let zip_path = req_str(p, "zipPath")?;
            Ok(ok_envelope(ext_pkg::install_archive(
                data_dir,
                Path::new(zip_path),
            )?))
        }
        "ext.uninstall" => {
            let ext_id = req_str(p, "extId")?;
            let wipe = p.get("wipeData").and_then(|v| v.as_bool()).unwrap_or(false);
            let removed = ext_pkg::uninstall_extension(data_dir, ext_id, wipe)?;
            Ok(ok_envelope(json!({ "removed": removed })))
        }
        "ext.list" => Ok(ok_envelope(storage::list_extensions(data_dir)?)),
        "ext.setEnabled" => {
            let ext_id = req_str(p, "extId")?;
            let enabled = p.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
            Ok(ok_envelope(storage::set_extension_enabled(
                data_dir, ext_id, enabled,
            )?))
        }
        "ext.logError" => {
            let ext_id = req_str(p, "extId")?;
            let source = p.get("source").and_then(|v| v.as_str()).unwrap_or("runtime");
            let message = p.get("message").and_then(|v| v.as_str()).unwrap_or("");
            storage::append_extension_error(data_dir, ext_id, source, message)?;
            Ok(ok_envelope(json!({ "logged": true })))
        }
        "ext.getErrors" => {
            let ext_id = req_str(p, "extId")?;
            Ok(ok_envelope(storage::get_extension_errors(data_dir, ext_id)?))
        }

        other => Err(RustLeafError::NotFound(format!("Unknown native method: {other}"))),
    }
}

#[no_mangle]
pub extern "system" fn Java_com_k_rustreader_NativeEngine_nativeCall<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass<'local>,
    data_dir: JString<'local>,
    request_json: JString<'local>,
) -> jstring {
    let response = catch_unwind(AssertUnwindSafe(|| -> String {
        let dir_str: String = match env.get_string(&data_dir) {
            Ok(s) => s.into(),
            Err(e) => return err_json("JNI_ERROR", &format!("Invalid data_dir: {e}")),
        };
        let req_str: String = match env.get_string(&request_json) {
            Ok(s) => s.into(),
            Err(e) => return err_json("JNI_ERROR", &format!("Invalid request_json: {e}")),
        };
        match dispatch(Path::new(&dir_str), &req_str) {
            Ok(json_out) => json_out,
            Err(e) => err_envelope(&e),
        }
    }))
    .unwrap_or_else(|_| err_json("PANIC", "Rust core caught an unexpected panic"));

    match env.new_string(response) {
        Ok(s) => s.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}
