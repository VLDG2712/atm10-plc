"""Settings from the environment (see webapp/.env.example)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


def _list(name: str, default: str) -> list[str]:
    return [x.strip() for x in os.environ.get(name, default).split(",") if x.strip()]


def _float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


@dataclass
class Settings:
    data_dir: Path = field(default_factory=lambda: Path(os.environ.get("DATA_DIR", "./data")))
    static_dir: Path = field(default_factory=lambda: Path(
        os.environ.get("STATIC_DIR", str(Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"))))

    # first admin account (only used while there are no users). HMI_PASSWORD from the classic web-hmi works too.
    admin_user: str = field(default_factory=lambda: os.environ.get("ADMIN_USER", "admin"))
    admin_password: str | None = field(default_factory=lambda: os.environ.get("ADMIN_PASSWORD")
                                       or os.environ.get("HMI_PASSWORD") or None)
    # PLC_TOKEN from the classic web-hmi: a PLC still configured with it connects as "Legacy PLC"
    legacy_token: str | None = field(default_factory=lambda: os.environ.get("PLC_TOKEN") or None)

    session_hours: float = field(default_factory=lambda: _float("SESSION_HOURS", 12))
    remember_days: float = field(default_factory=lambda: _float("REMEMBER_DAYS", 30))
    offline_s: float = field(default_factory=lambda: _float("OFFLINE_S", 10))
    public_url: str | None = field(default_factory=lambda: (os.environ.get("PUBLIC_URL") or "").rstrip("/") or None)
    allowed_origins: list[str] = field(default_factory=lambda: _list("ALLOWED_ORIGINS", ""))

    # remote software updates: refs an admin may install from, and the repo they live in
    update_refs: list[str] = field(default_factory=lambda: _list("UPDATE_REFS", "main"))
    github_repo: str = field(default_factory=lambda: os.environ.get("GITHUB_REPO", "VLDG2712/atm10-plc"))
    update_check: bool = field(default_factory=lambda: os.environ.get("UPDATE_CHECK", "1") not in ("0", "false", "no"))

    # history: raw samples every HISTORY_RAW_S seconds, kept this many hours/days
    history_raw_s: int = field(default_factory=lambda: max(1, int(_float("HISTORY_RAW_S", 5))))
    keep_raw_h: float = field(default_factory=lambda: _float("KEEP_RAW_HOURS", 48))
    keep_1m_d: float = field(default_factory=lambda: _float("KEEP_1M_DAYS", 30))
    keep_1h_d: float = field(default_factory=lambda: _float("KEEP_1H_DAYS", 730))
    keep_events_d: float = field(default_factory=lambda: _float("KEEP_EVENTS_DAYS", 30))
    keep_audit_d: float = field(default_factory=lambda: _float("KEEP_AUDIT_DAYS", 365))

    vapid_subject: str = field(default_factory=lambda: os.environ.get("VAPID_SUBJECT", "mailto:admin@example.com"))
    # seed for the notification settings (editable in the webapp afterwards)
    ntfy_url: str | None = field(default_factory=lambda: os.environ.get("NTFY_URL") or None)
    ntfy_token: str | None = field(default_factory=lambda: os.environ.get("NTFY_TOKEN") or None)

    # scrypt cost (2^17 = OWASP minimum; lower it only for tests)
    scrypt_n: int = field(default_factory=lambda: int(_float("SCRYPT_N", 2 ** 17)))

    @property
    def db_path(self) -> Path:
        return self.data_dir / "atm10-plc.db"
