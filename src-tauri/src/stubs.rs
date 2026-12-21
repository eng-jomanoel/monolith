use crate::models::{StubResponse, StubStatus};

pub fn phase2_run_feynman_gate(date: &str) -> StubResponse {
    StubResponse {
        phase: 2,
        feature: "ai_feynman_gate".to_string(),
        status: StubStatus::NotImplemented,
        message: format!(
            "Phase 2 AI Feynman Gate for {date} is not implemented in Phase 1."
        ),
    }
}

pub fn phase3_check_deadline_blocker() -> StubResponse {
    StubResponse {
        phase: 3,
        feature: "deadline_blocker".to_string(),
        status: StubStatus::NotImplemented,
        message: "Phase 3 Windows 20:00 deadline blocker is not implemented in Phase 1."
            .to_string(),
    }
}

pub fn phase3_lan_sync_status() -> StubResponse {
    StubResponse {
        phase: 3,
        feature: "lan_sync".to_string(),
        status: StubStatus::NotImplemented,
        message: "Phase 3 LAN sync is not implemented in Phase 1.".to_string(),
    }
}
