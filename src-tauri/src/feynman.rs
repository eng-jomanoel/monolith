use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;

use chrono::{NaiveDate, Utc};
use serde::Deserialize;
use serde_json::json;
use sqlx::SqlitePool;

use crate::attachments::{self, MultimodalImagePayload};
use crate::db;
use crate::engine;
use crate::models::{
    AiProviderConfig, AiProviderKind, AiVerdict, AppError, FeynmanGateFeedback, FeynmanGateResult,
    FeynmanGateRubric, FeynmanGateRunPayload, FollowUpAnswer, ReportSyntax, SessionMode,
    SessionRecord, SessionStatus,
};

#[derive(Debug, Deserialize)]
struct RawRubricPayload {
    verdict: String,
    summary: String,
    #[serde(default)]
    missing_points: Vec<String>,
    #[serde(default)]
    follow_up_questions: Vec<String>,
    #[serde(default)]
    syntax_notes: Vec<String>,
    #[serde(default)]
    ig_draft_line: Option<String>,
}

/// Non-blocking syntax check for Typst, LaTeX, and plain-text study reports.
/// Syntax notes are advisory only and never fail an otherwise sound concept check.
pub fn check_report_syntax(syntax: ReportSyntax, report_text: &str) -> Vec<String> {
    match syntax {
        ReportSyntax::Plain => Vec::new(),
        ReportSyntax::Latex => check_latex_syntax(report_text),
        ReportSyntax::Typst => check_typst_syntax(report_text),
    }
}

fn check_latex_syntax(text: &str) -> Vec<String> {
    let mut notes = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len();
    let mut i = 0;

    let mut in_display_math = false;
    let mut inline_dollar_count: usize = 0;
    let mut brace_depth: i32 = 0;
    let mut brace_underflow = false;
    let mut left_count: usize = 0;
    let mut right_count: usize = 0;
    let mut env_stack: Vec<String> = Vec::new();

    while i < len {
        let ch = chars[i];

        if ch == '%' {
            while i < len && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }

        if ch == '\\' {
            if i + 1 >= len {
                break;
            }
            let next = chars[i + 1];
            if matches!(next, '\\' | '$' | '{' | '}' | '%' | '&' | '#' | '_') {
                i += 2;
                continue;
            }

            if next.is_ascii_alphabetic() {
                let cmd_start = i + 1;
                let mut cmd_end = cmd_start;
                while cmd_end < len && chars[cmd_end].is_ascii_alphabetic() {
                    cmd_end += 1;
                }
                let cmd: String = chars[cmd_start..cmd_end].iter().collect();
                i = cmd_end;

                if cmd == "left" {
                    left_count += 1;
                } else if cmd == "right" {
                    right_count += 1;
                } else if cmd == "begin" || cmd == "end" {
                    if let Some((env_name, after_env)) = read_braced_arg(&chars, i) {
                        i = after_env;
                        if cmd == "begin" {
                            env_stack.push(env_name);
                        } else if let Some(top) = env_stack.pop() {
                            if top != env_name {
                                notes.push(format!(
                                    "Mismatched LaTeX environment: \\begin{{{top}}} closed by \\end{{{env_name}}}."
                                ));
                            }
                        } else {
                            notes.push(format!(
                                "Unexpected LaTeX \\end{{{env_name}}} without a matching \\begin{{{env_name}}}."
                            ));
                        }
                    }
                }
                continue;
            }

            i += 2;
            continue;
        }

        if ch == '$' {
            if i + 1 < len && chars[i + 1] == '$' {
                in_display_math = !in_display_math;
                i += 2;
            } else {
                if !in_display_math {
                    inline_dollar_count += 1;
                }
                i += 1;
            }
            continue;
        }

        if ch == '{' {
            brace_depth += 1;
        } else if ch == '}' {
            brace_depth -= 1;
            if brace_depth < 0 {
                brace_underflow = true;
                brace_depth = 0;
            }
        }

        i += 1;
    }

    if in_display_math {
        notes.push("Unbalanced LaTeX display math delimiter ($$).".to_string());
    }
    if inline_dollar_count % 2 != 0 {
        notes.push("Unbalanced LaTeX inline math delimiter ($).".to_string());
    }
    if brace_underflow || brace_depth != 0 {
        notes.push("Unbalanced LaTeX braces ({ and }).".to_string());
    }
    if left_count != right_count {
        notes.push(format!(
            "Unbalanced LaTeX delimiter sizing commands (\\left: {left_count}, \\right: {right_count})."
        ));
    }
    for unclosed in env_stack.into_iter().rev() {
        notes.push(format!(
            "Unclosed LaTeX environment: \\begin{{{unclosed}}} is missing \\end{{{unclosed}}}."
        ));
    }

    notes
}

fn read_braced_arg(chars: &[char], start: usize) -> Option<(String, usize)> {
    let mut i = start;
    while i < chars.len() && chars[i].is_whitespace() {
        i += 1;
    }
    if i >= chars.len() || chars[i] != '{' {
        return None;
    }
    i += 1;
    let name_start = i;
    while i < chars.len() && chars[i] != '}' && chars[i] != '\n' {
        i += 1;
    }
    if i >= chars.len() || chars[i] != '}' {
        return None;
    }
    let name: String = chars[name_start..i].iter().collect();
    let trimmed = name.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some((trimmed, i + 1))
    }
}

fn check_typst_syntax(text: &str) -> Vec<String> {
    let mut notes = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len();
    let mut i = 0;

    let mut dollar_count: usize = 0;
    let mut paren_depth: i32 = 0;
    let mut bracket_depth: i32 = 0;
    let mut brace_depth: i32 = 0;
    let mut paren_underflow = false;
    let mut bracket_underflow = false;
    let mut brace_underflow = false;
    let mut in_string = false;

    while i < len {
        let ch = chars[i];

        if in_string {
            if ch == '\\' && i + 1 < len {
                i += 2;
                continue;
            }
            if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }

        if ch == '/' && i + 1 < len && chars[i + 1] == '/' {
            while i < len && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }

        if ch == '/' && i + 1 < len && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < len && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(len);
            continue;
        }

        if ch == '\\' && i + 1 < len {
            i += 2;
            continue;
        }

        if ch == '"' {
            in_string = true;
            i += 1;
            continue;
        }

        match ch {
            '$' => dollar_count += 1,
            '(' => paren_depth += 1,
            ')' => {
                paren_depth -= 1;
                if paren_depth < 0 {
                    paren_underflow = true;
                    paren_depth = 0;
                }
            }
            '[' => bracket_depth += 1,
            ']' => {
                bracket_depth -= 1;
                if bracket_depth < 0 {
                    bracket_underflow = true;
                    bracket_depth = 0;
                }
            }
            '{' => brace_depth += 1,
            '}' => {
                brace_depth -= 1;
                if brace_depth < 0 {
                    brace_underflow = true;
                    brace_depth = 0;
                }
            }
            _ => {}
        }

        i += 1;
    }

    if dollar_count % 2 != 0 {
        notes.push("Unbalanced Typst math delimiter ($).".to_string());
    }
    if paren_underflow || paren_depth != 0 {
        notes.push("Unbalanced Typst parentheses (( and )).".to_string());
    }
    if bracket_underflow || bracket_depth != 0 {
        notes.push("Unbalanced Typst brackets ([ and ]).".to_string());
    }
    if brace_underflow || brace_depth != 0 {
        notes.push("Unbalanced Typst braces ({ and }).".to_string());
    }

    notes
}

pub fn parse_rubric_response(raw_text: &str) -> Result<FeynmanGateRubric, AppError> {
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation(
            "AI rubric response was empty".to_string(),
        ));
    }

    let raw_payload = extract_json_candidates(trimmed)
        .into_iter()
        .find_map(|candidate| serde_json::from_str::<RawRubricPayload>(&candidate).ok())
        .ok_or_else(|| {
            AppError::Validation("AI rubric response did not contain valid rubric JSON".to_string())
        })?;

    let verdict = match raw_payload.verdict.trim().to_ascii_uppercase().as_str() {
        "PASS" => AiVerdict::Pass,
        "RETRY" => AiVerdict::Retry,
        other => {
            return Err(AppError::Validation(format!(
                "invalid rubric verdict '{other}': expected PASS or RETRY"
            )));
        }
    };

    let summary = raw_payload.summary.trim().to_string();
    if summary.is_empty() {
        return Err(AppError::Validation(
            "rubric summary cannot be empty".to_string(),
        ));
    }

    let missing_points = clean_string_list(raw_payload.missing_points);
    let follow_up_questions = clean_string_list(raw_payload.follow_up_questions);
    let syntax_notes = clean_string_list(raw_payload.syntax_notes);
    let ig_draft_line = raw_payload
        .ig_draft_line
        .map(|s| normalize_single_line(&s))
        .filter(|s| !s.is_empty());

    Ok(FeynmanGateRubric {
        verdict,
        summary,
        missing_points,
        follow_up_questions,
        syntax_notes,
        ig_draft_line,
    })
}

fn extract_json_candidates(trimmed: &str) -> Vec<String> {
    let mut candidates = Vec::new();
    candidates.push(trimmed.to_string());

    let mut search_from = 0;
    while let Some(rel_start) = trimmed[search_from..].find("```") {
        let fence_start = search_from + rel_start + 3;
        let Some(rel_end) = trimmed[fence_start..].find("```") else {
            break;
        };
        let fence_end = fence_start + rel_end;
        let block = trimmed[fence_start..fence_end].trim();
        let body = if let Some(newline_idx) = block.find('\n') {
            let first_line = block[..newline_idx].trim().to_ascii_lowercase();
            if first_line == "json" || first_line.is_empty() {
                block[newline_idx + 1..].trim()
            } else {
                block
            }
        } else {
            block
        };
        if !body.is_empty() {
            candidates.push(body.to_string());
        }
        search_from = fence_end + 3;
    }

    if let (Some(first_brace), Some(last_brace)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if first_brace < last_brace {
            let slice = trimmed[first_brace..=last_brace].trim();
            if !slice.is_empty() {
                candidates.push(slice.to_string());
            }
        }
    }

    candidates
}

fn clean_string_list(items: Vec<String>) -> Vec<String> {
    items
        .into_iter()
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty())
        .collect()
}

fn normalize_single_line(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let truncated: String = text.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{}…", truncated.trim_end())
}

pub fn build_ig_draft_line(
    session: &SessionRecord,
    summary: &str,
    provider_draft: Option<&str>,
) -> String {
    let clean_provider = provider_draft
        .map(normalize_single_line)
        .filter(|s| !s.is_empty());

    if let Some(draft) = clean_provider {
        let grounded = if draft.contains(&session.course) {
            draft
        } else {
            format!(
                "{} ({} | {}): {}",
                session.course,
                session.date,
                session.mode.as_str(),
                draft
            )
        };
        return truncate_chars(&grounded, 280);
    }

    let clean_summary = normalize_single_line(summary);
    let summary_part = if clean_summary.is_empty() {
        "Concept check passed.".to_string()
    } else {
        clean_summary
    };

    let line = format!(
        "{} ({} | {}): {} — @eng.jomanoel",
        session.course,
        session.date,
        session.mode.as_str(),
        summary_part
    );
    truncate_chars(&line, 280)
}

fn merge_syntax_notes(local_notes: &[String], provider_notes: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut merged = Vec::new();
    for note in local_notes.iter().chain(provider_notes.iter()) {
        let cleaned = note.trim();
        if !cleaned.is_empty() && seen.insert(cleaned.to_ascii_lowercase()) {
            merged.push(cleaned.to_string());
        }
    }
    merged
}

fn merge_follow_up_qa(
    previous: &[FollowUpAnswer],
    incoming: &[FollowUpAnswer],
) -> Vec<FollowUpAnswer> {
    let mut merged = Vec::new();
    let mut seen = HashSet::new();
    for item in previous.iter().chain(incoming.iter()) {
        let q = item.question.trim().to_string();
        let a = item.answer.trim().to_string();
        if a.is_empty() {
            continue;
        }
        let key = format!("{}||{}", q.to_ascii_lowercase(), a.to_ascii_lowercase());
        if seen.insert(key) {
            merged.push(FollowUpAnswer {
                question: q,
                answer: a,
            });
        }
    }
    merged
}

fn default_manual_checklist() -> Vec<String> {
    vec![
        "Verify units and dimensional consistency on every equation term.".to_string(),
        "Confirm sign conventions, coordinate axes, and boundary conditions / equilibrium.".to_string(),
        "State key modeling assumptions and explain where they would break down.".to_string(),
    ]
}

fn default_retry_questions(missing_points: &[String]) -> Vec<String> {
    let mut questions = Vec::new();
    for point in missing_points.iter().take(2) {
        questions.push(format!("Address this gap in 1-2 sentences: {point}"));
    }
    if questions.is_empty() {
        questions.push(
            "Which sign convention and boundary condition anchor your solution, and why?"
                .to_string(),
        );
        questions.push(
            "Check the units of your final expression and state the main modeling assumption."
                .to_string(),
        );
    }
    questions
}

fn build_unavailable_feedback(
    config: &AiProviderConfig,
    reason: String,
    local_syntax_notes: Vec<String>,
    attempt_number: u32,
    follow_up_qa: Vec<FollowUpAnswer>,
) -> FeynmanGateFeedback {
    FeynmanGateFeedback {
        verdict: AiVerdict::Unavailable,
        summary: "AI Feynman Gate is unavailable right now. Complete the manual self-check below or retry when the provider responds."
            .to_string(),
        missing_points: Vec::new(),
        follow_up_questions: default_manual_checklist(),
        syntax_notes: local_syntax_notes,
        ig_draft_line: None,
        provider_kind: config.provider_kind,
        model: config.model.clone(),
        fallback_used: true,
        fallback_reason: Some(reason),
        attempt_number,
        follow_up_qa,
        evaluated_at: Utc::now().to_rfc3339(),
        override_reason: None,
    }
}

fn contains_word_like(lower_text: &str, tokens: &[&str]) -> bool {
    let words: HashSet<&str> = lower_text
        .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '/')
        .filter(|w| !w.is_empty())
        .collect();
    tokens.iter().any(|t| words.contains(*t))
}

fn contains_any_substr(lower_text: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| lower_text.contains(needle))
}

fn count_substantive_sentences(text: &str) -> usize {
    text.split(|c| matches!(c, '.' | '!' | '?' | '\n'))
        .map(str::trim)
        .filter(|seg| {
            seg.split_whitespace()
                .filter(|w| w.chars().any(|c| c.is_alphanumeric()))
                .count()
                >= 2
        })
        .count()
}

fn has_worked_equation(text: &str) -> bool {
    let has_rel = text.contains('=') || text.contains("\\frac") || text.contains("->");
    let has_num_or_op = text
        .chars()
        .any(|c| c.is_ascii_digit() || matches!(c, '+' | '-' | '*' | '/' | '^'));
    has_rel && has_num_or_op && text.trim().len() >= 8
}

fn evaluate_deterministic_local(
    session: &SessionRecord,
    report_text: &str,
    images: &[MultimodalImagePayload],
    attempt_number: u32,
    follow_up_qa: &[FollowUpAnswer],
    local_syntax_notes: &[String],
) -> FeynmanGateRubric {
    let trimmed_report = report_text.trim();
    let answers_combined = follow_up_qa
        .iter()
        .map(|qa| qa.answer.trim())
        .filter(|a| !a.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let answer_words = answers_combined.split_whitespace().count();

    let combined = if answers_combined.is_empty() {
        trimmed_report.to_string()
    } else {
        format!("{trimmed_report}\n{answers_combined}")
    };
    let combined_lower = combined.to_ascii_lowercase();
    let total_words = combined.split_whitespace().count();
    let sentence_count = count_substantive_sentences(&combined);
    let equation_present = has_worked_equation(&combined);

    let is_light_mode = matches!(session.mode, SessionMode::Floor | SessionMode::ReEntry);
    if is_light_mode {
        let two_sentence_ok = sentence_count >= 2 && total_words >= 5;
        let image_ok = !images.is_empty() && trimmed_report.len() >= 8;
        let follow_up_ok = attempt_number >= 2 && answer_words >= 4;

        if two_sentence_ok || equation_present || image_ok || follow_up_ok {
            let basis = if two_sentence_ok {
                "two-sentence concept check"
            } else if equation_present {
                "worked equation"
            } else if image_ok {
                "attached solution image with caption"
            } else {
                "follow-up clarification"
            };
            return FeynmanGateRubric {
                verdict: AiVerdict::Pass,
                summary: format!(
                    "Passed {} mode check via {basis} for {}.",
                    session.mode.as_str(),
                    session.course
                ),
                missing_points: Vec::new(),
                follow_up_questions: Vec::new(),
                syntax_notes: local_syntax_notes.to_vec(),
                ig_draft_line: None,
            };
        }

        return FeynmanGateRubric {
            verdict: AiVerdict::Retry,
            summary: format!(
                "{} mode requires either a 2-sentence explanation, a worked equation, or an attached solution image.",
                session.mode.as_str()
            ),
            missing_points: vec![
                "Add at least two concise sentences explaining the key idea, or include one worked equation with a result."
                    .to_string(),
            ],
            follow_up_questions: vec![
                "In one sentence, what physical principle or formula did you apply today?"
                    .to_string(),
                "What units or sign convention check confirms your result makes sense?"
                    .to_string(),
            ],
            syntax_notes: local_syntax_notes.to_vec(),
            ig_draft_line: None,
        };
    }

    // FULL mode deterministic rubric
    let has_units = contains_word_like(
        &combined_lower,
        &[
            "mpa", "gpa", "kpa", "pa", "kn", "mm", "cm", "kg", "rad", "deg", "m/s", "n/m", "nm",
            "watt", "unit", "units", "unidade", "unidades",
        ],
    ) || contains_any_substr(&combined_lower, &["n·m", "kn·m", "kg/m", "dimens"]);

    let has_signs = contains_word_like(
        &combined_lower,
        &[
            "sign",
            "signs",
            "sinal",
            "sinais",
            "positive",
            "negative",
            "positivo",
            "negativo",
            "tension",
            "compression",
            "tracao",
            "compressao",
            "clockwise",
            "counterclockwise",
            "sentido",
            "direction",
            "axis",
            "eixo",
        ],
    ) || contains_any_substr(&combined_lower, &["tração", "compressão", "direção", "direcao"]);

    let has_boundary_or_law = contains_word_like(
        &combined_lower,
        &[
            "boundary",
            "contorno",
            "equilibrium",
            "equilibrio",
            "fixed",
            "support",
            "apoio",
            "engaste",
            "moment",
            "momento",
            "continuity",
            "continuidade",
            "conservation",
            "conservacao",
            "bernoulli",
            "reynolds",
            "fbd",
            "dcl",
            "sigma",
            "tau",
            "stress",
            "strain",
            "shear",
            "bending",
            "flow",
            "pressure",
            "yield",
        ],
    ) || contains_any_substr(
        &combined_lower,
        &[
            "equilíbrio",
            "conservação",
            "free-body",
            "deformação",
            "deformacao",
            "tensão",
            "tensao",
            "cisalhamento",
            "flexão",
            "flexao",
            "escoamento",
            "pressão",
            "pressao",
        ],
    );

    let has_assumptions = contains_any_substr(
        &combined_lower,
        &[
            "assum",
            "hipótese",
            "hipotese",
            "linear",
            "elastic",
            "elástico",
            "elastico",
            "isotropic",
            "isotrópico",
            "isotropico",
            "steady",
            "permanente",
            "incompressible",
            "incompressível",
            "incompressivel",
            "laminar",
            "turbulent",
            "quasi-static",
            "ideal",
            "neglig",
            "desprez",
        ],
    );

    let categories_hit = [has_units, has_signs, has_boundary_or_law, has_assumptions]
        .into_iter()
        .filter(|b| *b)
        .count();

    let substantial = total_words >= 25 || combined.len() >= 120;
    let retry_ok = attempt_number >= 2
        && answer_words >= 8
        && categories_hit >= 1
        && (total_words >= 18 || equation_present);

    if (substantial && categories_hit >= 2) || retry_ok {
        return FeynmanGateRubric {
            verdict: AiVerdict::Pass,
            summary: format!(
                "Passed FULL Feynman check for {} ({categories_hit}/4 engineering reasoning checks addressed).",
                session.course
            ),
            missing_points: Vec::new(),
            follow_up_questions: Vec::new(),
            syntax_notes: local_syntax_notes.to_vec(),
            ig_draft_line: None,
        };
    }

    let mut missing = Vec::new();
    let mut questions = Vec::new();

    if !substantial {
        missing.push(
            "Explanation is too brief for FULL mode; walk through the concept step by step."
                .to_string(),
        );
    }
    if !has_units {
        missing.push("Units or dimensional consistency were not verified.".to_string());
        if questions.len() < 2 {
            questions.push(
                "What units appear on each side of your governing equation, and do they balance?"
                    .to_string(),
            );
        }
    }
    if !has_signs {
        missing.push("Sign convention or coordinate direction was not stated.".to_string());
        if questions.len() < 2 {
            questions.push(
                "Which sign convention (axes/tension/compression/direction) did you choose?"
                    .to_string(),
            );
        }
    }
    if !has_boundary_or_law {
        missing.push(
            "Boundary conditions, equilibrium, or governing conservation law were not explicit."
                .to_string(),
        );
        if questions.len() < 2 {
            questions.push(
                "Which boundary condition or equilibrium/conservation relation fixes the solution?"
                    .to_string(),
            );
        }
    }
    if !has_assumptions {
        missing.push("Key modeling assumptions were not stated.".to_string());
        if questions.len() < 2 {
            questions.push(
                "What simplifying assumption makes your model valid here, and when would it fail?"
                    .to_string(),
            );
        }
    }

    questions.truncate(2);

    FeynmanGateRubric {
        verdict: AiVerdict::Retry,
        summary: format!(
            "Concept explanation for {} needs more engineering rigor before PASS ({categories_hit}/4 reasoning checks present).",
            session.course
        ),
        missing_points: missing,
        follow_up_questions: questions,
        syntax_notes: local_syntax_notes.to_vec(),
        ig_draft_line: None,
    }
}

fn build_system_prompt() -> &'static str {
    "You are an engineering Feynman Gate reviewer for a mechanical engineering study tracker. \
Evaluate the learner's explanation strictly for conceptual soundness: sign conventions, boundary \
conditions, units/dimensions, and modeling assumptions. \
Do NOT fail a sound engineering explanation because of Typst or LaTeX syntax mistakes; put \
formatting observations in syntax_notes only. \
If mode is FLOOR or RE_ENTRY, apply a lower bar: PASS if the learner provides either a solid \
2-sentence check or one worked equation/attached solution image with context. \
If mode is FULL, require clear engineering reasoning addressing relevant sign conventions, \
boundary conditions, units, and assumptions. \
Respond with ONLY a single JSON object matching this exact schema:\n\
{\"verdict\":\"PASS\"|\"RETRY\",\"summary\":\"string\",\"missing_points\":[\"string\"],\
\"follow_up_questions\":[\"string\"],\"syntax_notes\":[\"string\"],\"ig_draft_line\":\"string|null\"}\n\
Rules: keep tone neutral, factual, technical, and concise. \
On RETRY, set ig_draft_line to null and provide 1-2 targeted follow_up_questions. \
On PASS, optionally set ig_draft_line to one plain single-line copyable bullet grounded strictly \
in the logged course, date, mode, and summary for @eng.jomanoel."
}

fn build_user_prompt(
    session: &SessionRecord,
    report_syntax: ReportSyntax,
    report_text: &str,
    attempt_number: u32,
    follow_up_qa: &[FollowUpAnswer],
    image_count: usize,
    local_syntax_notes: &[String],
) -> String {
    let mut prompt = String::new();
    prompt.push_str(&format!(
        "Date: {}\nCourse: {}\nMode: {}\nReport syntax: {}\nAttempt: {}\nAttached images: {}\n\n",
        session.date,
        session.course,
        session.mode.as_str(),
        report_syntax.as_str(),
        attempt_number,
        image_count
    ));
    prompt.push_str("Report:\n");
    if report_text.trim().is_empty() {
        prompt.push_str("(empty)\n");
    } else {
        prompt.push_str(report_text);
        prompt.push('\n');
    }

    if !follow_up_qa.is_empty() {
        prompt.push_str("\nFollow-up Q&A:\n");
        for qa in follow_up_qa {
            prompt.push_str(&format!("Q: {}\nA: {}\n", qa.question, qa.answer));
        }
    }

    if !local_syntax_notes.is_empty() {
        prompt.push_str("\nLocal non-blocking syntax notes:\n");
        for note in local_syntax_notes {
            prompt.push_str(&format!("- {note}\n"));
        }
    }

    prompt
}

fn build_http_client(timeout_ms: i64) -> Result<reqwest::Client, String> {
    let clamped = timeout_ms.clamp(250, 120_000) as u64;
    reqwest::Client::builder()
        .timeout(Duration::from_millis(clamped))
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))
}

fn format_reqwest_error(err: reqwest::Error) -> String {
    if err.is_timeout() {
        "AI provider request timed out.".to_string()
    } else if err.is_connect() {
        "Could not connect to AI provider endpoint.".to_string()
    } else {
        format!("AI provider request failed: {err}")
    }
}

async fn evaluate_ollama(
    config: &AiProviderConfig,
    system_prompt: &str,
    user_prompt: &str,
    images: &[MultimodalImagePayload],
) -> Result<FeynmanGateRubric, String> {
    let client = build_http_client(config.timeout_ms)?;
    let url = format!("{}/api/chat", config.endpoint_url.trim_end_matches('/'));

    let mut user_message = json!({
        "role": "user",
        "content": user_prompt
    });
    if !images.is_empty() {
        let encoded_images: Vec<&str> = images.iter().map(|i| i.data_base64.as_str()).collect();
        user_message["images"] = json!(encoded_images);
    }

    let body = json!({
        "model": config.model,
        "stream": false,
        "format": "json",
        "messages": [
            { "role": "system", "content": system_prompt },
            user_message
        ]
    });

    let response = client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(format_reqwest_error)?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!("Ollama returned HTTP {status}."));
    }

    let payload: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("failed to decode Ollama response JSON: {e}"))?;

    let content = payload
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .ok_or_else(|| "Ollama response did not include message.content text.".to_string())?;

    parse_rubric_response(content).map_err(|e| e.to_string())
}

fn openai_chat_completions_url(endpoint_url: &str) -> String {
    let base = endpoint_url.trim_end_matches('/');
    if base.ends_with("/chat/completions") {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}/chat/completions")
    } else {
        format!("{base}/v1/chat/completions")
    }
}

async fn evaluate_openai_compatible(
    config: &AiProviderConfig,
    system_prompt: &str,
    user_prompt: &str,
    images: &[MultimodalImagePayload],
) -> Result<FeynmanGateRubric, String> {
    let client = build_http_client(config.timeout_ms)?;
    let url = openai_chat_completions_url(&config.endpoint_url);

    let user_content = if images.is_empty() {
        json!(user_prompt)
    } else {
        let mut parts = Vec::with_capacity(images.len() + 1);
        parts.push(json!({
            "type": "text",
            "text": user_prompt
        }));
        for img in images {
            let data_uri = format!("data:{};base64,{}", img.mime_type, img.data_base64);
            parts.push(json!({
                "type": "image_url",
                "image_url": { "url": data_uri }
            }));
        }
        json!(parts)
    };

    let body = json!({
        "model": config.model,
        "response_format": { "type": "json_object" },
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_content }
        ]
    });

    let mut req = client.post(&url).json(&body);
    let api_key = config.api_key.trim();
    if !api_key.is_empty() {
        req = req.bearer_auth(api_key);
    }

    let response = req.send().await.map_err(format_reqwest_error)?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("OpenAI-compatible provider returned HTTP {status}."));
    }

    let payload: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("failed to decode provider response JSON: {e}"))?;

    let content_value = payload
        .get("choices")
        .and_then(|c| c.as_array())
        .and_then(|arr| arr.first())
        .and_then(|choice| choice.get("message"))
        .and_then(|msg| msg.get("content"))
        .ok_or_else(|| {
            "OpenAI-compatible response did not include choices[0].message.content.".to_string()
        })?;

    let raw_text = if let Some(s) = content_value.as_str() {
        s.to_string()
    } else if let Some(parts) = content_value.as_array() {
        parts
            .iter()
            .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        return Err("OpenAI-compatible message.content had an unexpected format.".to_string());
    };

    parse_rubric_response(&raw_text).map_err(|e| e.to_string())
}

pub async fn run_feynman_gate(
    pool: &SqlitePool,
    app_data_dir: &Path,
    today: NaiveDate,
    payload: &FeynmanGateRunPayload,
) -> Result<FeynmanGateResult, AppError> {
    let _validated_date = engine::parse_date(&payload.date)?;
    let mut session =
        engine::require_mutable_session_for_date(pool, today, &payload.date).await?;

    let next_status = if session.status == SessionStatus::Pending {
        SessionStatus::InProgress
    } else {
        session.status
    };
    session = db::save_feynman_input_state(
        pool,
        &payload.date,
        payload.report_syntax,
        &payload.report_text,
        next_status,
    )
    .await?;

    let previous_feedback = serde_json::from_str::<FeynmanGateFeedback>(&session.ai_feedback).ok();
    let attempt_number = previous_feedback
        .as_ref()
        .map(|prev| prev.attempt_number.saturating_add(1))
        .unwrap_or(1);
    let previous_qa = previous_feedback
        .as_ref()
        .map(|prev| prev.follow_up_qa.as_slice())
        .unwrap_or(&[]);
    let follow_up_qa = merge_follow_up_qa(previous_qa, &payload.follow_up_answers);

    let local_syntax_notes = check_report_syntax(payload.report_syntax, &payload.report_text);
    let multimodal_images =
        attachments::load_multimodal_images(app_data_dir, &payload.date, &session.attached_images)?;

    let config = db::get_ai_provider_config(pool).await?;

    let feedback = if !config.enabled {
        build_unavailable_feedback(
            &config,
            "AI provider is disabled in settings.".to_string(),
            local_syntax_notes,
            attempt_number,
            follow_up_qa,
        )
    } else {
        let rubric_result = match config.provider_kind {
            AiProviderKind::DeterministicLocal => Ok(evaluate_deterministic_local(
                &session,
                &payload.report_text,
                &multimodal_images,
                attempt_number,
                &follow_up_qa,
                &local_syntax_notes,
            )),
            AiProviderKind::Ollama => {
                let sys = build_system_prompt();
                let user = build_user_prompt(
                    &session,
                    payload.report_syntax,
                    &payload.report_text,
                    attempt_number,
                    &follow_up_qa,
                    multimodal_images.len(),
                    &local_syntax_notes,
                );
                evaluate_ollama(&config, sys, &user, &multimodal_images).await
            }
            AiProviderKind::OpenaiCompatible => {
                let sys = build_system_prompt();
                let user = build_user_prompt(
                    &session,
                    payload.report_syntax,
                    &payload.report_text,
                    attempt_number,
                    &follow_up_qa,
                    multimodal_images.len(),
                    &local_syntax_notes,
                );
                evaluate_openai_compatible(&config, sys, &user, &multimodal_images).await
            }
        };

        match rubric_result {
            Ok(rubric) => {
                let merged_syntax = merge_syntax_notes(&local_syntax_notes, &rubric.syntax_notes);
                let (ig_draft_line, follow_up_questions) = match rubric.verdict {
                    AiVerdict::Pass => (
                        Some(build_ig_draft_line(
                            &session,
                            &rubric.summary,
                            rubric.ig_draft_line.as_deref(),
                        )),
                        rubric.follow_up_questions,
                    ),
                    AiVerdict::Retry => {
                        let questions = if rubric.follow_up_questions.is_empty() {
                            default_retry_questions(&rubric.missing_points)
                        } else {
                            rubric.follow_up_questions
                        };
                        (None, questions)
                    }
                    AiVerdict::NotRun | AiVerdict::Unavailable => {
                        (None, default_manual_checklist())
                    }
                };

                FeynmanGateFeedback {
                    verdict: rubric.verdict,
                    summary: rubric.summary,
                    missing_points: rubric.missing_points,
                    follow_up_questions,
                    syntax_notes: merged_syntax,
                    ig_draft_line,
                    provider_kind: config.provider_kind,
                    model: config.model.clone(),
                    fallback_used: false,
                    fallback_reason: None,
                    attempt_number,
                    follow_up_qa,
                    evaluated_at: Utc::now().to_rfc3339(),
                    override_reason: None,
                }
            }
            Err(reason) => build_unavailable_feedback(
                &config,
                reason,
                local_syntax_notes,
                attempt_number,
                follow_up_qa,
            ),
        }
    };

    let feedback_json = serde_json::to_string(&feedback)?;
    let updated_session =
        db::update_session_ai_result(pool, &payload.date, feedback.verdict, &feedback_json).await?;

    Ok(FeynmanGateResult {
        session: updated_session,
        feedback,
    })
}
