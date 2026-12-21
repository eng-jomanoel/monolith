use crate::models::{StubResponse, StubStatus};

pub fn deadline_blocker_arm() -> StubResponse {
    StubResponse {
        phase: 3,
        feature: "deadline_blocker".to_string(),
        status: StubStatus::NotImplemented,
        message: "Phase 3 Windows 20:00 deadline blocker is not implemented in Phase 2."
            .to_string(),
    }
}

pub fn lan_sync_start() -> StubResponse {
    StubResponse {
        phase: 3,
        feature: "lan_sync".to_string(),
        status: StubStatus::NotImplemented,
        message: "Phase 3 LAN sync is not implemented in Phase 2.".to_string(),
    }
}
