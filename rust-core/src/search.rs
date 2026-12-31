use crate::error::Result;
use crate::storage::{get_book, list_books, BookRecord};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    #[serde(rename = "bookId")]
    pub book_id: String,
    #[serde(rename = "bookTitle")]
    pub book_title: String,
    #[serde(rename = "chapterIndex")]
    pub chapter_index: usize,
    #[serde(rename = "chapterTitle")]
    pub chapter_title: String,
    pub snippet: String,
    #[serde(rename = "matchStart")]
    pub match_start: usize,
    #[serde(rename = "matchEnd")]
    pub match_end: usize,
}

pub fn search_query(
    data_dir: &Path,
    scope: &str,
    query: &str,
    book_id: Option<&str>,
    max_hits: usize,
) -> Result<Vec<SearchHit>> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let books: Vec<BookRecord> = if scope == "book" {
        if let Some(bid) = book_id {
            vec![get_book(data_dir, bid)?]
        } else {
            Vec::new()
        }
    } else {
        list_books(data_dir)?
    };

    let mut hits = Vec::new();
    let limit = max_hits.clamp(1, 200);

    for book in books {
        if hits.len() >= limit {
            break;
        }
        // Check metadata match when searching library scope
        if scope != "book" && book.title.to_lowercase().contains(&q) {
            let lower = book.title.to_lowercase();
            let pos = lower.find(&q).unwrap_or(0);
            hits.push(SearchHit {
                book_id: book.id.clone(),
                book_title: book.title.clone(),
                chapter_index: 0,
                chapter_title: "Title match".to_string(),
                snippet: book.title.clone(),
                match_start: pos,
                match_end: pos + q.len(),
            });
        }
        for ch in &book.chapters {
            if hits.len() >= limit {
                break;
            }
            let ch_path = data_dir
                .join("books")
                .join(&book.id)
                .join("chapters")
                .join(format!("chapter_{}.json", ch.index));
            if !ch_path.exists() {
                continue;
            }
            let Ok(content) = fs::read_to_string(&ch_path) else {
                continue;
            };
            let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) else {
                continue;
            };
            let raw = val.get("raw").and_then(|v| v.as_str()).unwrap_or("");
            let lower = raw.to_lowercase();
            if let Some(byte_pos) = lower.find(&q) {
                let start = byte_pos.saturating_sub(60);
                let end = (byte_pos + q.len() + 60).min(raw.len());
                let safe_start = floor_char_boundary(raw, start);
                let safe_end = ceil_char_boundary(raw, end);
                let snippet = raw[safe_start..safe_end].replace('\n', " ").trim().to_string();
                let snip_lower = snippet.to_lowercase();
                let ms = snip_lower.find(&q).unwrap_or(0);
                let me = ms + q.len();
                hits.push(SearchHit {
                    book_id: book.id.clone(),
                    book_title: book.title.clone(),
                    chapter_index: ch.index,
                    chapter_title: ch.title.clone(),
                    snippet,
                    match_start: ms,
                    match_end: me,
                });
            }
        }
    }
    Ok(hits)
}

fn floor_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn ceil_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    idx
}
