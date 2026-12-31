use crate::crypto::sha256_file;
use crate::error::{Result, RustLeafError};
use crate::storage::{atomic_write_json, get_book, now_millis, upsert_book, BookRecord, ChapterMeta};
use pulldown_cmark::{html as md_html, Options, Parser};
use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use zip::ZipArchive;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChapterContent {
    pub index: usize,
    pub total: usize,
    pub title: String,
    pub format: String,
    pub raw: String,
    pub html: String,
    #[serde(rename = "resourcesBasePath")]
    pub resources_base_path: String,
}

fn detect_format(source_path: &Path, original_name: &str) -> String {
    let ext = Path::new(original_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let mut header = [0u8; 8];
    if let Ok(mut f) = File::open(source_path) {
        let _ = f.read(&mut header);
    }

    if header.starts_with(b"%PDF") {
        return "pdf".to_string();
    }
    if header.starts_with(b"PK\x03\x04") {
        if ext == "cbz" {
            return "cbz".to_string();
        }
        return "epub".to_string();
    }
    match ext.as_str() {
        "epub" | "fb2" | "cbz" | "md" | "markdown" | "txt" | "pdf" => {
            if ext == "markdown" {
                "md".to_string()
            } else {
                ext
            }
        }
        _ => "txt".to_string(),
    }
}

fn title_from_filename(name: &str) -> String {
    Path::new(name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled")
        .replace(['_', '-'], " ")
        .trim()
        .to_string()
}

fn sanitize_zip_rel(name: &str) -> Option<PathBuf> {
    let p = Path::new(name);
    let mut out = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::Normal(c) => out.push(c),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

pub fn import_book(data_dir: &Path, source_path: &Path, original_name: &str) -> Result<BookRecord> {
    if !source_path.exists() {
        return Err(RustLeafError::NotFound(format!(
            "Source file missing: {}",
            source_path.display()
        )));
    }
    let format = detect_format(source_path, original_name);
    let full_hash = sha256_file(source_path)?;
    let id = full_hash[..16].to_string();
    let book_dir = data_dir.join("books").join(&id);
    let chapters_dir = book_dir.join("chapters");
    fs::create_dir_all(&chapters_dir)?;

    let stored_source = book_dir.join(format!("source.{format}"));
    if !stored_source.exists() {
        fs::copy(source_path, &stored_source)?;
    }

    let mut title = title_from_filename(original_name);
    let mut author = "Unknown".to_string();
    let mut language = "en".to_string();
    let mut cover_path: Option<String> = None;
    let mut chapters: Vec<ChapterMeta> = Vec::new();

    match format.as_str() {
        "epub" => {
            let meta = parse_epub(&stored_source, &book_dir, &chapters_dir, data_dir, &id)?;
            if !meta.title.is_empty() {
                title = meta.title;
            }
            if !meta.author.is_empty() {
                author = meta.author;
            }
            if !meta.language.is_empty() {
                language = meta.language;
            }
            cover_path = meta.cover_path;
            chapters = meta.chapters;
        }
        "fb2" => {
            let raw = fs::read_to_string(&stored_source)?;
            let meta = parse_fb2(&raw, &chapters_dir)?;
            if !meta.title.is_empty() {
                title = meta.title;
            }
            if !meta.author.is_empty() {
                author = meta.author;
            }
            chapters = meta.chapters;
        }
        "cbz" => {
            let meta = parse_cbz(&stored_source, &book_dir, &chapters_dir, data_dir, &id)?;
            cover_path = meta.cover_path;
            chapters = meta.chapters;
        }
        "md" => {
            let raw = fs::read_to_string(&stored_source)?;
            chapters = parse_markdown(&raw, &chapters_dir, &title)?;
        }
        "txt" => {
            let raw = fs::read_to_string(&stored_source)?;
            chapters = parse_txt(&raw, &chapters_dir, &title)?;
        }
        "pdf" => {
            // Actual page rendering is delegated to Android's built-in PdfRenderer via Kotlin RPC.
            chapters.push(ChapterMeta {
                index: 0,
                title: "PDF Document".to_string(),
                href: "pdf:0".to_string(),
            });
        }
        other => {
            return Err(RustLeafError::UnsupportedFormat(other.to_string()));
        }
    }

    if chapters.is_empty() {
        chapters.push(ChapterMeta {
            index: 0,
            title: title.clone(),
            href: "chapter_0.json".to_string(),
        });
        atomic_write_json(
            &chapters_dir.join("chapter_0.json"),
            &json!({
                "raw": "",
                "html": "<p>(Empty book)</p>"
            }),
        )?;
    }

    let record = BookRecord {
        id: id.clone(),
        title,
        author,
        language,
        format,
        chapter_count: chapters.len(),
        cover_path,
        source_path: stored_source.to_string_lossy().to_string(),
        added_at: now_millis(),
        last_opened_at: None,
        last_chapter: 0,
        last_progress: 0.0,
        chapters,
        ext_meta: json!({}),
    };

    upsert_book(data_dir, record)
}

struct ParsedMeta {
    title: String,
    author: String,
    language: String,
    cover_path: Option<String>,
    chapters: Vec<ChapterMeta>,
}

fn parse_epub(
    zip_path: &Path,
    book_dir: &Path,
    chapters_dir: &Path,
    data_dir: &Path,
    book_id: &str,
) -> Result<ParsedMeta> {
    let file = File::open(zip_path)?;
    let mut archive = ZipArchive::new(file)?;
    let res_dir = book_dir.join("res");
    fs::create_dir_all(&res_dir)?;

    // Safely extract archive assets so embedded images/CSS/fonts resolve via /books/<id>/res/...
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        if let Some(rel) = sanitize_zip_rel(entry.name()) {
            let out_path = res_dir.join(rel);
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut out = File::create(&out_path)?;
            io::copy(&mut entry, &mut out)?;
        }
    }

    // Locate OPF via META-INF/container.xml
    let container_path = res_dir.join("META-INF").join("container.xml");
    let mut opf_rel = String::new();
    if container_path.exists() {
        let xml = fs::read_to_string(&container_path)?;
        let mut reader = Reader::from_str(&xml);
        let mut buf = Vec::new();
        while let Ok(ev) = reader.read_event_into(&mut buf) {
            match ev {
                Event::Empty(e) | Event::Start(e) if e.name().as_ref().ends_with(b"rootfile") => {
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref() == b"full-path" {
                            opf_rel = String::from_utf8_lossy(&attr.value).to_string();
                        }
                    }
                }
                Event::Eof => break,
                _ => {}
            }
            buf.clear();
        }
    }

    let opf_path = if !opf_rel.is_empty() {
        res_dir.join(&opf_rel)
    } else {
        find_first_ext(&res_dir, "opf").unwrap_or_else(|| res_dir.join("content.opf"))
    };
    let opf_dir = opf_path.parent().unwrap_or(&res_dir).to_path_buf();

    let mut title = String::new();
    let mut author = String::new();
    let mut language = String::new();
    let mut cover_id: Option<String> = None;
    let mut manifest: HashMap<String, (String, String)> = HashMap::new(); // id -> (href, media_type)
    let mut spine: Vec<String> = Vec::new();

    if opf_path.exists() {
        let xml = fs::read_to_string(&opf_path)?;
        let mut reader = Reader::from_str(&xml);
        let mut buf = Vec::new();
        let mut current_tag = String::new();
        while let Ok(ev) = reader.read_event_into(&mut buf) {
            match ev {
                Event::Start(e) => {
                    let local = String::from_utf8_lossy(e.local_name().as_ref()).to_string();
                    current_tag = local.clone();
                    if local == "item" {
                        let (mut id, mut href, mut mt) = (String::new(), String::new(), String::new());
                        for attr in e.attributes().flatten() {
                            match attr.key.as_ref() {
                                b"id" => id = String::from_utf8_lossy(&attr.value).to_string(),
                                b"href" => href = String::from_utf8_lossy(&attr.value).to_string(),
                                b"media-type" => mt = String::from_utf8_lossy(&attr.value).to_string(),
                                _ => {}
                            }
                        }
                        if !id.is_empty() && !href.is_empty() {
                            manifest.insert(id, (href, mt));
                        }
                    } else if local == "itemref" {
                        for attr in e.attributes().flatten() {
                            if attr.key.as_ref() == b"idref" {
                                spine.push(String::from_utf8_lossy(&attr.value).to_string());
                            }
                        }
                    } else if local == "meta" {
                        let (mut name, mut content) = (String::new(), String::new());
                        for attr in e.attributes().flatten() {
                            match attr.key.as_ref() {
                                b"name" => name = String::from_utf8_lossy(&attr.value).to_string(),
                                b"content" => content = String::from_utf8_lossy(&attr.value).to_string(),
                                _ => {}
                            }
                        }
                        if name == "cover" && !content.is_empty() {
                            cover_id = Some(content);
                        }
                    }
                }
                Event::Empty(e) => {
                    let local = String::from_utf8_lossy(e.local_name().as_ref()).to_string();
                    if local == "item" {
                        let (mut id, mut href, mut mt, mut props) =
                            (String::new(), String::new(), String::new(), String::new());
                        for attr in e.attributes().flatten() {
                            match attr.key.as_ref() {
                                b"id" => id = String::from_utf8_lossy(&attr.value).to_string(),
                                b"href" => href = String::from_utf8_lossy(&attr.value).to_string(),
                                b"media-type" => mt = String::from_utf8_lossy(&attr.value).to_string(),
                                b"properties" => props = String::from_utf8_lossy(&attr.value).to_string(),
                                _ => {}
                            }
                        }
                        if props.contains("cover-image") {
                            cover_id = Some(id.clone());
                        }
                        if !id.is_empty() && !href.is_empty() {
                            manifest.insert(id, (href, mt));
                        }
                    } else if local == "itemref" {
                        for attr in e.attributes().flatten() {
                            if attr.key.as_ref() == b"idref" {
                                spine.push(String::from_utf8_lossy(&attr.value).to_string());
                            }
                        }
                    } else if local == "meta" {
                        let (mut name, mut content) = (String::new(), String::new());
                        for attr in e.attributes().flatten() {
                            match attr.key.as_ref() {
                                b"name" => name = String::from_utf8_lossy(&attr.value).to_string(),
                                b"content" => content = String::from_utf8_lossy(&attr.value).to_string(),
                                _ => {}
                            }
                        }
                        if name == "cover" && !content.is_empty() {
                            cover_id = Some(content);
                        }
                    }
                }
                Event::Text(t) => {
                    let txt = t.unescape().map(|s| s.trim().to_string()).unwrap_or_default();
                    if !txt.is_empty() {
                        match current_tag.as_str() {
                            "title" if title.is_empty() => title = txt,
                            "creator" if author.is_empty() => author = txt,
                            "language" if language.is_empty() => language = txt,
                            _ => {}
                        }
                    }
                }
                Event::End(_) => current_tag.clear(),
                Event::Eof => break,
                _ => {}
            }
            buf.clear();
        }
    }

    // Copy cover if found
    let mut cover_path: Option<String> = None;
    if let Some(cid) = cover_id {
        if let Some((href, _)) = manifest.get(&cid) {
            let src = opf_dir.join(href);
            if src.exists() {
                let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("img");
                let dst = data_dir.join("covers").join(format!("{book_id}.{ext}"));
                if fs::copy(&src, &dst).is_ok() {
                    cover_path = Some(format!("/covers/{book_id}.{ext}"));
                }
            }
        }
    }

    // Build normalized chapter JSON files from spine
    let mut chapters = Vec::new();
    for (idx, idref) in spine.iter().enumerate() {
        let Some((href, _)) = manifest.get(idref) else {
            continue;
        };
        let clean_href = href.split('#').next().unwrap_or(href);
        let ch_path = opf_dir.join(clean_href);
        if !ch_path.exists() {
            continue;
        }
        let html_full = fs::read_to_string(&ch_path).unwrap_or_default();
        let ch_title = extract_html_title(&html_full)
            .unwrap_or_else(|| format!("Chapter {}", idx + 1));
        let body_html = extract_body_inner(&html_full);
        let raw_text = strip_tags(&body_html);
        let rel_dir = ch_path
            .parent()
            .and_then(|p| p.strip_prefix(&res_dir).ok())
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        let base_url = if rel_dir.is_empty() {
            format!("/books/{book_id}/res/")
        } else {
            format!("/books/{book_id}/res/{rel_dir}/")
        };

        let ch_index = chapters.len();
        atomic_write_json(
            &chapters_dir.join(format!("chapter_{ch_index}.json")),
            &json!({
                "raw": raw_text,
                "html": sanitize_html_basic(&body_html),
                "base": base_url
            }),
        )?;
        chapters.push(ChapterMeta {
            index: ch_index,
            title: ch_title,
            href: clean_href.to_string(),
        });
    }

    Ok(ParsedMeta {
        title,
        author,
        language,
        cover_path,
        chapters,
    })
}

fn parse_fb2(xml: &str, chapters_dir: &Path) -> Result<ParsedMeta> {
    let mut title = String::new();
    let mut author = String::new();
    let mut chapters = Vec::new();
    let mut buf = Vec::new();
    let mut reader = Reader::from_str(xml);

    let mut in_title_info = false;
    let mut in_body = false;
    let mut in_section = false;
    let mut in_title = false;
    let mut current_tag = String::new();
    let mut sec_title = String::new();
    let mut sec_html = String::new();
    let mut sec_raw = String::new();

    while let Ok(ev) = reader.read_event_into(&mut buf) {
        match ev {
            Event::Start(e) => {
                let local = String::from_utf8_lossy(e.local_name().as_ref()).to_string();
                match local.as_str() {
                    "title-info" => in_title_info = true,
                    "body" => in_body = true,
                    "section" if in_body => {
                        in_section = true;
                        sec_title.clear();
                        sec_html.clear();
                        sec_raw.clear();
                    }
                    "title" if in_section => in_title = true,
                    _ => {}
                }
                current_tag = local;
            }
            Event::Text(t) => {
                let txt = t.unescape().map(|s| s.trim().to_string()).unwrap_or_default();
                if txt.is_empty() {
                    buf.clear();
                    continue;
                }
                if in_title_info && current_tag == "book-title" && title.is_empty() {
                    title = txt.clone();
                } else if in_title_info
                    && matches!(current_tag.as_str(), "first-name" | "last-name")
                {
                    if !author.is_empty() {
                        author.push(' ');
                    }
                    author.push_str(&txt);
                } else if in_section && in_title {
                    if !sec_title.is_empty() {
                        sec_title.push(' ');
                    }
                    sec_title.push_str(&txt);
                } else if in_section && current_tag == "p" {
                    sec_html.push_str(&format!("<p>{}</p>\n", escape_html(&txt)));
                    sec_raw.push_str(&txt);
                    sec_raw.push('\n');
                }
            }
            Event::End(e) => {
                let local = String::from_utf8_lossy(e.local_name().as_ref()).to_string();
                match local.as_str() {
                    "title-info" => in_title_info = false,
                    "body" => in_body = false,
                    "title" => in_title = false,
                    "section" if in_section => {
                        in_section = false;
                        if !sec_raw.trim().is_empty() {
                            let idx = chapters.len();
                            let t = if sec_title.is_empty() {
                                format!("Section {}", idx + 1)
                            } else {
                                sec_title.clone()
                            };
                            atomic_write_json(
                                &chapters_dir.join(format!("chapter_{idx}.json")),
                                &json!({
                                    "raw": sec_raw,
                                    "html": format!("<h2>{}</h2>\n{}", escape_html(&t), sec_html)
                                }),
                            )?;
                            chapters.push(ChapterMeta {
                                index: idx,
                                title: t,
                                href: format!("fb2:{idx}"),
                            });
                        }
                    }
                    _ => {}
                }
                current_tag.clear();
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }

    Ok(ParsedMeta {
        title,
        author,
        language: "en".to_string(),
        cover_path: None,
        chapters,
    })
}

fn parse_cbz(
    zip_path: &Path,
    book_dir: &Path,
    chapters_dir: &Path,
    data_dir: &Path,
    book_id: &str,
) -> Result<ParsedMeta> {
    let file = File::open(zip_path)?;
    let mut archive = ZipArchive::new(file)?;
    let pages_dir = book_dir.join("pages");
    fs::create_dir_all(&pages_dir)?;

    let mut image_names: Vec<String> = Vec::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().to_string();
        let lower = name.to_ascii_lowercase();
        if !(lower.ends_with(".jpg")
            || lower.ends_with(".jpeg")
            || lower.ends_with(".png")
            || lower.ends_with(".webp")
            || lower.ends_with(".gif"))
        {
            continue;
        }
        if let Some(rel) = sanitize_zip_rel(&name) {
            let out_path = pages_dir.join(&rel);
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut out = File::create(&out_path)?;
            io::copy(&mut entry, &mut out)?;
            image_names.push(rel.to_string_lossy().replace('\\', "/"));
        }
    }
    image_names.sort();

    let mut cover_path: Option<String> = None;
    if let Some(first) = image_names.first() {
        let src = pages_dir.join(first);
        let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("jpg");
        let dst = data_dir.join("covers").join(format!("{book_id}.{ext}"));
        if fs::copy(&src, &dst).is_ok() {
            cover_path = Some(format!("/covers/{book_id}.{ext}"));
        }
    }

    let mut html = String::from("<div class=\"rl-comic-stack\">");
    for name in &image_names {
        html.push_str(&format!(
            "<img class=\"rl-comic-page\" loading=\"lazy\" src=\"/books/{book_id}/pages/{}\" alt=\"Page\"/>",
            escape_html(name)
        ));
    }
    html.push_str("</div>");

    atomic_write_json(
        &chapters_dir.join("chapter_0.json"),
        &json!({
            "raw": format!("{} pages", image_names.len()),
            "html": html,
            "base": format!("/books/{book_id}/pages/")
        }),
    )?;

    Ok(ParsedMeta {
        title: String::new(),
        author: String::new(),
        language: "en".to_string(),
        cover_path,
        chapters: vec![ChapterMeta {
            index: 0,
            title: format!("All Pages ({})", image_names.len()),
            href: "cbz:0".to_string(),
        }],
    })
}

fn parse_markdown(raw: &str, chapters_dir: &Path, default_title: &str) -> Result<Vec<ChapterMeta>> {
    let mut sections: Vec<(String, String)> = Vec::new();
    let mut cur_title = default_title.to_string();
    let mut cur_body = String::new();

    for line in raw.lines() {
        if let Some(heading) = line.strip_prefix("# ") {
            if !cur_body.trim().is_empty() {
                sections.push((cur_title.clone(), cur_body.clone()));
                cur_body.clear();
            }
            cur_title = heading.trim().to_string();
        }
        cur_body.push_str(line);
        cur_body.push('\n');
    }
    if !cur_body.trim().is_empty() || sections.is_empty() {
        sections.push((cur_title, cur_body));
    }

    let mut chapters = Vec::new();
    for (idx, (t, body)) in sections.into_iter().enumerate() {
        let mut opts = Options::empty();
        opts.insert(Options::ENABLE_STRIKETHROUGH);
        opts.insert(Options::ENABLE_TABLES);
        let parser = Parser::new_ext(&body, opts);
        let mut html_out = String::new();
        md_html::push_html(&mut html_out, parser);
        atomic_write_json(
            &chapters_dir.join(format!("chapter_{idx}.json")),
            &json!({
                "raw": body,
                "html": html_out
            }),
        )?;
        chapters.push(ChapterMeta {
            index: idx,
            title: t,
            href: format!("md:{idx}"),
        });
    }
    Ok(chapters)
}

fn parse_txt(raw: &str, chapters_dir: &Path, default_title: &str) -> Result<Vec<ChapterMeta>> {
    let chunk_size = 24_000usize;
    let chars: Vec<char> = raw.chars().collect();
    let mut chapters = Vec::new();
    if chars.is_empty() {
        return Ok(chapters);
    }

    let mut start = 0;
    while start < chars.len() {
        let mut end = (start + chunk_size).min(chars.len());
        if end < chars.len() {
            if let Some(nl) = chars[start..end].iter().rposition(|&c| c == '\n') {
                if nl > chunk_size / 2 {
                    end = start + nl + 1;
                }
            }
        }
        let slice: String = chars[start..end].iter().collect();
        let mut html_out = String::new();
        for para in slice.split("\n\n") {
            let trimmed = para.trim();
            if !trimmed.is_empty() {
                html_out.push_str(&format!(
                    "<p>{}</p>\n",
                    escape_html(trimmed).replace('\n', "<br/>")
                ));
            }
        }
        let idx = chapters.len();
        let title = if chars.len() <= chunk_size {
            default_title.to_string()
        } else {
            format!("Part {}", idx + 1)
        };
        atomic_write_json(
            &chapters_dir.join(format!("chapter_{idx}.json")),
            &json!({
                "raw": slice,
                "html": html_out
            }),
        )?;
        chapters.push(ChapterMeta {
            index: idx,
            title,
            href: format!("txt:{idx}"),
        });
        start = end;
    }
    Ok(chapters)
}

pub fn read_chapter(data_dir: &Path, book_id: &str, chapter_index: usize) -> Result<ChapterContent> {
    let book = get_book(data_dir, book_id)?;
    let ch_meta = book
        .chapters
        .get(chapter_index)
        .ok_or_else(|| RustLeafError::NotFound(format!("Chapter {chapter_index} not found")))?;

    if book.format == "pdf" {
        return Ok(ChapterContent {
            index: chapter_index,
            total: book.chapter_count,
            title: ch_meta.title.clone(),
            format: "pdf".to_string(),
            raw: String::new(),
            html: format!("<div class=\"rl-pdf-host\" data-book-id=\"{}\"></div>", book.id),
            resources_base_path: format!("/pdf/{}/", book.id),
        });
    }

    let ch_path = data_dir
        .join("books")
        .join(&book.id)
        .join("chapters")
        .join(format!("chapter_{chapter_index}.json"));
    if !ch_path.exists() {
        return Err(RustLeafError::NotFound(format!(
            "Chapter file missing: {}",
            ch_path.display()
        )));
    }
    let val: serde_json::Value = serde_json::from_str(&fs::read_to_string(&ch_path)?)?;
    Ok(ChapterContent {
        index: chapter_index,
        total: book.chapter_count,
        title: ch_meta.title.clone(),
        format: book.format.clone(),
        raw: val.get("raw").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        html: val.get("html").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        resources_base_path: val
            .get("base")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
    })
}

fn find_first_ext(dir: &Path, ext: &str) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            if let Some(found) = find_first_ext(&p, ext) {
                return Some(found);
            }
        } else if p.extension().and_then(|e| e.to_str()) == Some(ext) {
            return Some(p);
        }
    }
    None
}

fn extract_html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let gt = lower[start..].find('>')? + start + 1;
    let end = lower[gt..].find("</title>")? + gt;
    let t = html[gt..end].trim();
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

fn extract_body_inner(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    if let Some(b_start) = lower.find("<body") {
        if let Some(gt) = lower[b_start..].find('>') {
            let content_start = b_start + gt + 1;
            if let Some(b_end) = lower[content_start..].rfind("</body>") {
                return html[content_start..content_start + b_end].to_string();
            }
            return html[content_start..].to_string();
        }
    }
    html.to_string()
}

fn sanitize_html_basic(input: &str) -> String {
    // Strip <script>...</script> blocks from untrusted book XHTML.
    let mut out = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let mut cursor = 0;
    while let Some(rel_start) = lower[cursor..].find("<script") {
        let start = cursor + rel_start;
        out.push_str(&input[cursor..start]);
        if let Some(rel_end) = lower[start..].find("</script>") {
            cursor = start + rel_end + "</script>".len();
        } else {
            cursor = input.len();
            break;
        }
    }
    out.push_str(&input[cursor..]);
    out
}

fn strip_tags(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
