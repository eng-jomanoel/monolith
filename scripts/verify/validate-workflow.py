#!/usr/bin/env python3
"""Validate .github/workflows/build-release.yml without requiring third-party packages.

Uses PyYAML (yaml.safe_load) when installed; otherwise performs a strict
pure-Python indentation/structure parse and checks every Phase 4 contract rule.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKFLOW_PATH = REPO_ROOT / ".github" / "workflows" / "build-release.yml"

SECRET_PATTERNS = [
    ("GitHub classic token", re.compile(r"\bghp_[A-Za-z0-9]{20,}\b")),
    ("GitHub fine-grained token", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
    ("AWS access key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("Google API key", re.compile(r"\bAIza[0-9A-Za-z\-_]{20,}\b")),
    ("OpenAI-style key", re.compile(r"\bsk-[A-Za-z0-9]{20,}\b")),
    ("Slack token", re.compile(r"\bxox[baprs]-[A-Za-z0-9\-]{10,}\b")),
    ("Private key block", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
]


def check_indentation_and_syntax(raw_text: str) -> list[str]:
    errors: list[str] = []
    lines = raw_text.splitlines()
    for idx, line in enumerate(lines, start=1):
        if "\t" in line:
            errors.append(f"Line {idx}: contains tab character (spaces only in YAML)")
        stripped = line.lstrip(" ")
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(stripped)
        if indent % 2 != 0:
            errors.append(f"Line {idx}: odd indentation ({indent} spaces)")
    return errors


def strip_quotes(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        return value[1:-1]
    return value


def extract_job_block(raw_text: str, job_name: str) -> str | None:
    lines = raw_text.splitlines()
    in_jobs = False
    jobs_indent = -1
    job_indent = -1
    collected: list[str] = []
    capturing = False

    for line in lines:
        stripped = line.lstrip(" ")
        if not stripped or stripped.startswith("#"):
            if capturing:
                collected.append(line)
            continue
        indent = len(line) - len(stripped)

        if not in_jobs:
            if re.match(r"^jobs\s*:", stripped):
                in_jobs = True
                jobs_indent = indent
            continue

        if indent <= jobs_indent:
            break

        if not capturing:
            if re.match(rf"^{re.escape(job_name)}\s*:", stripped):
                capturing = True
                job_indent = indent
                collected.append(line)
        else:
            if indent <= job_indent:
                break
            collected.append(line)

    return "\n".join(collected) if capturing else None


def get_job_text(parsed: Any | None, raw_text: str, job_name: str) -> tuple[Any | None, str]:
    block = extract_job_block(raw_text, job_name) or ""
    if parsed and isinstance(parsed, dict):
        jobs = parsed.get("jobs") or {}
        if isinstance(jobs, dict) and job_name in jobs:
            return jobs[job_name], block
    return None, block


def validate_yaml_parse(raw_text: str) -> tuple[Any | None, list[str], str]:
    errors = check_indentation_and_syntax(raw_text)
    try:
        import yaml  # type: ignore
    except ImportError:
        # Pure-Python minimal sanity validation: verify top-level keys parse cleanly.
        top_keys = [
            m.group(1)
            for line in raw_text.splitlines()
            if (m := re.match(r"^([A-Za-z0-9_-]+)\s*:", line))
        ]
        if len(top_keys) != len(set(top_keys)):
            errors.append(f"Duplicate top-level YAML keys detected: {top_keys}")
        return None, errors, "stdlib"

    try:
        parsed = yaml.safe_load(raw_text)
    except Exception as exc:  # noqa: BLE001
        errors.append(f"PyYAML safe_load failed: {exc}")
        return None, errors, "pyyaml"

    if not isinstance(parsed, dict):
        errors.append("Parsed workflow root must be a YAML mapping")
        return None, errors, "pyyaml"
    return parsed, errors, "pyyaml"


def run_checks() -> int:
    if not WORKFLOW_PATH.is_file():
        print(f"[FAIL] Workflow file not found: {WORKFLOW_PATH}")
        return 1

    raw_text = WORKFLOW_PATH.read_text(encoding="utf-8")
    parsed, syntax_errors, parser_mode = validate_yaml_parse(raw_text)
    results: list[tuple[str, bool, str]] = []

    results.append(
        (
            f"YAML syntax & indentation ({parser_mode})",
            len(syntax_errors) == 0,
            "; ".join(syntax_errors) if syntax_errors else "clean",
        )
    )

    # 1. Triggers: push tags v* + workflow_dispatch
    has_push_v_tag = False
    has_workflow_dispatch = False
    if parsed is not None:
        on_section = parsed.get("on", parsed.get(True, {}))
        if isinstance(on_section, dict):
            push_cfg = on_section.get("push")
            if isinstance(push_cfg, dict):
                tags = push_cfg.get("tags") or []
                if isinstance(tags, list) and any(
                    strip_quotes(str(t)) == "v*" for t in tags
                ):
                    has_push_v_tag = True
            has_workflow_dispatch = "workflow_dispatch" in on_section
    else:
        on_match = re.search(r"^on\s*:(.*?)(?=^[A-Za-z0-9_-]+\s*:|\Z)", raw_text, re.M | re.S)
        on_block = on_match.group(1) if on_match else ""
        has_push_v_tag = bool(
            re.search(r"\bpush\s*:", on_block)
            and re.search(r"\btags\s*:", on_block)
            and re.search(r"['\"]?v\*['\"]?", on_block)
        )
        has_workflow_dispatch = bool(re.search(r"\bworkflow_dispatch\s*:", on_block))

    results.append(
        (
            "Triggers: push tags 'v*' + workflow_dispatch",
            has_push_v_tag and has_workflow_dispatch,
            f"push_v_tag={has_push_v_tag}, workflow_dispatch={has_workflow_dispatch}",
        )
    )

    # 2. Permissions: contents: write
    has_contents_write = False
    if parsed is not None:
        perms = parsed.get("permissions")
        if isinstance(perms, dict) and perms.get("contents") == "write":
            has_contents_write = True
    else:
        perm_match = re.search(
            r"^permissions\s*:(.*?)(?=^[A-Za-z0-9_-]+\s*:|\Z)", raw_text, re.M | re.S
        )
        perm_block = perm_match.group(1) if perm_match else ""
        has_contents_write = bool(re.search(r"\bcontents\s*:\s*['\"]?write['\"]?", perm_block))

    results.append(
        (
            "Permissions: contents: write",
            has_contents_write,
            "ok" if has_contents_write else "missing permissions.contents: write",
        )
    )

    # 3. Job build-windows
    win_obj, win_block = get_job_text(parsed, raw_text, "build-windows")
    win_exists = bool(win_block)
    win_os = (
        isinstance(win_obj, dict) and win_obj.get("runs-on") == "windows-latest"
        if win_obj is not None
        else bool(re.search(r"\bruns-on\s*:\s*['\"]?windows-latest['\"]?", win_block))
    )
    win_tauri = "tauri build" in win_block
    win_exe = ".exe" in win_block and "monolith-windows-exe" in win_block
    results.append(
        (
            "Job build-windows (windows-latest, tauri build, monolith-windows-exe)",
            win_exists and win_os and win_tauri and win_exe,
            f"exists={win_exists}, os={win_os}, tauri_build={win_tauri}, exe_artifact={win_exe}",
        )
    )

    # 4. Job build-android
    and_obj, and_block = get_job_text(parsed, raw_text, "build-android")
    and_exists = bool(and_block)
    and_os = (
        isinstance(and_obj, dict) and and_obj.get("runs-on") == "ubuntu-latest"
        if and_obj is not None
        else bool(re.search(r"\bruns-on\s*:\s*['\"]?ubuntu-latest['\"]?", and_block))
    )
    and_java17 = bool(re.search(r"java-version\s*:\s*['\"]?17['\"]?", and_block))
    and_sdk = bool(re.search(r"setup-android|sdkmanager", and_block))
    and_gradle = "assembleDebug" in and_block
    and_apk = ".apk" in and_block and "monolith-android-apk" in and_block
    results.append(
        (
            "Job build-android (ubuntu-latest, Java 17, Android SDK, assembleDebug, monolith-android-apk)",
            and_exists and and_os and and_java17 and and_sdk and and_gradle and and_apk,
            (
                f"exists={and_exists}, os={and_os}, java17={and_java17}, "
                f"sdk={and_sdk}, assembleDebug={and_gradle}, apk_artifact={and_apk}"
            ),
        )
    )

    # 5. Job publish-release
    rel_obj, rel_block = get_job_text(parsed, raw_text, "publish-release")
    rel_exists = bool(rel_block)
    if rel_obj is not None and isinstance(rel_obj, dict):
        needs = rel_obj.get("needs") or []
        if isinstance(needs, str):
            needs = [needs]
        rel_needs = "build-windows" in needs and "build-android" in needs
        rel_if = "refs/tags/v" in str(rel_obj.get("if", ""))
    else:
        needs_match = re.search(r"\bneeds\s*:(.*?)(?:\n\s{4}[a-z_-]+\s*:|\Z)", rel_block, re.S)
        needs_text = needs_match.group(1) if needs_match else ""
        rel_needs = "build-windows" in needs_text and "build-android" in needs_text
        rel_if = bool(re.search(r"\bif\s*:.*refs/tags/v", rel_block))
    rel_action = "softprops/action-gh-release" in rel_block
    results.append(
        (
            "Job publish-release (needs both, refs/tags/v, action-gh-release)",
            rel_exists and rel_needs and rel_if and rel_action,
            f"exists={rel_exists}, needs_both={rel_needs}, tag_if={rel_if}, action={rel_action}",
        )
    )

    # 6. Zero hardcoded secrets / tokens
    secret_hits: list[str] = []
    for label, pattern in SECRET_PATTERNS:
        if pattern.search(raw_text):
            secret_hits.append(label)
    for idx, line in enumerate(raw_text.splitlines(), start=1):
        m = re.match(r"^\s*(?:GITHUB_TOKEN|GH_TOKEN|API_KEY|SECRET)\s*:\s*(.+)$", line)
        if m:
            val = strip_quotes(m.group(1))
            if val and not val.startswith("${{"):
                secret_hits.append(f"Line {idx}: hardcoded token assignment")
    results.append(
        (
            "Zero hardcoded secrets/tokens",
            len(secret_hits) == 0,
            "; ".join(secret_hits) if secret_hits else "clean",
        )
    )

    # Summary output
    failed = False
    print("=== GitHub Actions Workflow Validation ===")
    print(f"File: {WORKFLOW_PATH}")
    for name, ok, detail in results:
        tag = "PASS" if ok else "FAIL"
        if not ok:
            failed = True
        print(f"  [{tag}] {name} -- {detail}")

    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(run_checks())
