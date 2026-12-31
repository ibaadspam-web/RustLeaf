use crate::crypto::sha256_file;
use crate::error::{Result, RustLeafError};
use crate::storage::{list_extensions, now_millis, safe_id, save_extensions, ExtensionEntry};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use zip::ZipArchive;

const MAX_EXT_UNCOMPRESSED_BYTES: u64 = 50 * 1024 * 1024; // 50 MB zip-bomb cap
const MAX_EXT_FILES: usize = 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InspectReport {
    pub manifest: Value,
    pub sha256: String,
    #[serde(rename = "fileCount")]
    pub file_count: usize,
    #[serde(rename = "totalBytes")]
    pub total_bytes: u64,
}

fn validate_entry_path(name: &str) -> Result<PathBuf> {
    if name.starts_with('/') || name.starts_with('\\') || name.contains('\0') {
        return Err(RustLeafError::Security(format!("Absolute or invalid path in archive: {name}")));
    }
    let path = Path::new(name);
    let mut clean = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Normal(c) => clean.push(c),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(RustLeafError::Security(format!("Zip-slip blocked: {name}")));
            }
        }
    }
    if clean.as_os_str().is_empty() {
        return Err(RustLeafError::Security(format!("Empty path in archive: {name}")));
    }
    Ok(clean)
}

fn validate_manifest(manifest: &Value) -> Result<String> {
    let obj = manifest
        .as_object()
        .ok_or_else(|| RustLeafError::InvalidRequest("manifest.json must be an object".into()))?;
    let mv = obj.get("manifestVersion").and_then(|v| v.as_u64()).unwrap_or(0);
    if mv != 1 {
        return Err(RustLeafError::InvalidRequest(
            "manifestVersion must be 1".into(),
        ));
    }
    let id = obj
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| RustLeafError::InvalidRequest("manifest.id is required".into()))?;
    let safe = safe_id(id)?;
    for req in ["name", "version", "entry"] {
        if obj.get(req).and_then(|v| v.as_str()).unwrap_or("").is_empty() {
            return Err(RustLeafError::InvalidRequest(format!(
                "manifest.{req} is required"
            )));
        }
    }
    let entry = obj.get("entry").and_then(|v| v.as_str()).unwrap_or("");
    validate_entry_path(entry)?;
    if let Some(styles) = obj.get("styles").and_then(|v| v.as_array()) {
        for s in styles {
            if let Some(st) = s.as_str() {
                validate_entry_path(st)?;
            }
        }
    }
    Ok(safe)
}

pub fn inspect_archive(zip_path: &Path) -> Result<InspectReport> {
    if !zip_path.exists() {
        return Err(RustLeafError::NotFound(format!(
            "Extension archive missing: {}",
            zip_path.display()
        )));
    }
    let sha256 = sha256_file(zip_path)?;
    let file = File::open(zip_path)?;
    let mut archive = ZipArchive::new(file)?;

    if archive.len() > MAX_EXT_FILES {
        return Err(RustLeafError::Security(format!(
            "Archive contains too many files: {}",
            archive.len()
        )));
    }

    let mut total_bytes: u64 = 0;
    let mut file_count: usize = 0;
    let mut manifest_raw: Option<String> = None;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        // Reject symlinks stored inside zip unix mode bits
        if let Some(mode) = entry.unix_mode() {
            if (mode & 0o170000) == 0o120000 {
                return Err(RustLeafError::Security(format!(
                    "Symlink blocked in archive: {}",
                    entry.name()
                )));
            }
        }
        let clean = validate_entry_path(entry.name())?;
        total_bytes = total_bytes.saturating_add(entry.size());
        if total_bytes > MAX_EXT_UNCOMPRESSED_BYTES {
            return Err(RustLeafError::Security(
                "Archive exceeds 50 MB uncompressed limit".into(),
            ));
        }
        file_count += 1;
        if clean == Path::new("manifest.json") {
            let mut s = String::new();
            entry.read_to_string(&mut s)?;
            manifest_raw = Some(s);
        }
    }

    let raw = manifest_raw
        .ok_or_else(|| RustLeafError::InvalidRequest("Missing manifest.json at archive root".into()))?;
    let manifest: Value = serde_json::from_str(&raw)?;
    validate_manifest(&manifest)?;

    Ok(InspectReport {
        manifest,
        sha256,
        file_count,
        total_bytes,
    })
}

pub fn install_archive(data_dir: &Path, zip_path: &Path) -> Result<ExtensionEntry> {
    let report = inspect_archive(zip_path)?;
    let ext_id = validate_manifest(&report.manifest)?;
    let ext_root = data_dir.join("extensions");
    fs::create_dir_all(&ext_root)?;

    let stage_dir = ext_root.join(format!(".staging_{}_{}", ext_id, now_millis()));
    fs::create_dir_all(&stage_dir)?;

    let file = File::open(zip_path)?;
    let mut archive = ZipArchive::new(file)?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        let clean = validate_entry_path(entry.name())?;
        let target = stage_dir.join(&clean);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut out = File::create(&target)?;
        io::copy(&mut entry, &mut out)?;
    }

    // Atomic swap into extensions/<extId>
    let final_dir = ext_root.join(&ext_id);
    let backup_dir = ext_root.join(format!(".old_{}_{}", ext_id, now_millis()));
    if final_dir.exists() {
        fs::rename(&final_dir, &backup_dir)?;
    }
    if let Err(e) = fs::rename(&stage_dir, &final_dir) {
        if backup_dir.exists() {
            let _ = fs::rename(&backup_dir, &final_dir);
        }
        let _ = fs::remove_dir_all(&stage_dir);
        return Err(e.into());
    }
    if backup_dir.exists() {
        let _ = fs::remove_dir_all(&backup_dir);
    }

    let mut list = list_extensions(data_dir)?;
    let entry = ExtensionEntry {
        id: ext_id.clone(),
        name: report.manifest["name"].as_str().unwrap_or(&ext_id).to_string(),
        version: report.manifest["version"].as_str().unwrap_or("1.0.0").to_string(),
        author: report.manifest["author"].as_str().unwrap_or("").to_string(),
        description: report.manifest["description"].as_str().unwrap_or("").to_string(),
        // Newly installed extensions start DISABLED until user approves permissions & enables.
        enabled: false,
        sha256: report.sha256,
        installed_at: now_millis(),
        manifest: report.manifest,
        errors: Vec::new(),
    };
    if let Some(existing) = list.iter_mut().find(|e| e.id == ext_id) {
        let keep_enabled = existing.enabled;
        *existing = entry.clone();
        existing.enabled = keep_enabled;
        let updated = existing.clone();
        save_extensions(data_dir, &list)?;
        return Ok(updated);
    }
    list.push(entry.clone());
    save_extensions(data_dir, &list)?;
    Ok(entry)
}

pub fn uninstall_extension(data_dir: &Path, ext_id: &str, wipe_data: bool) -> Result<bool> {
    let id = safe_id(ext_id)?;
    let mut list = list_extensions(data_dir)?;
    let before = list.len();
    list.retain(|e| e.id != id);
    if list.len() != before {
        save_extensions(data_dir, &list)?;
    }
    let dir = data_dir.join("extensions").join(&id);
    if dir.exists() {
        fs::remove_dir_all(&dir)?;
    }
    if wipe_data {
        let ddir = data_dir.join("ext_data").join(&id);
        if ddir.exists() {
            fs::remove_dir_all(&ddir)?;
        }
    }
    Ok(list.len() != before)
}
