"""Is a computer running the newest code? Asks GitHub which commit each allowed ref points at and
how far behind a device's installed commit is. Optional (UPDATE_CHECK=0 turns it off)."""
from __future__ import annotations

import logging
import os
import time

import httpx

from .config import Settings

log = logging.getLogger("atm10.updates")


class UpdateChecker:
    def __init__(self, settings: Settings):
        self.s = settings
        self.latest: dict[str, dict] = {}
        self.behind_cache: dict[tuple[str, str], int | None] = {}
        self.checked = 0.0
        self.error: str | None = None
        headers = {"Accept": "application/vnd.github+json", "User-Agent": "atm10-plc-webapp"}
        if os.environ.get("GITHUB_TOKEN"):
            headers["Authorization"] = f"Bearer {os.environ['GITHUB_TOKEN']}"
        self.client = httpx.AsyncClient(base_url="https://api.github.com", timeout=10, headers=headers)

    async def close(self) -> None:
        await self.client.aclose()

    async def refresh(self) -> None:
        if not self.s.update_check:
            return
        try:
            for ref in self.s.update_refs:
                r = await self.client.get(f"/repos/{self.s.github_repo}/commits/{ref}",
                                          headers={"Accept": "application/vnd.github.sha"})
                if r.status_code == 200 and len(r.text.strip()) == 40:
                    self.latest[ref] = {"sha": r.text.strip(), "checked": time.time()}
                else:
                    raise RuntimeError(f"GitHub answered {r.status_code} for {ref}")
            self.error = None
        except Exception as e:  # offline Pi, rate limit: just try again later
            self.error = str(e)[:200]
            log.info("update check failed: %s", self.error)
        self.checked = time.time()

    async def behind(self, sha: str, ref: str) -> int | None:
        head = (self.latest.get(ref) or {}).get("sha")
        if not head or not sha:
            return None
        if sha == head:
            return 0
        k = (sha, head)
        if k not in self.behind_cache:
            try:
                r = await self.client.get(f"/repos/{self.s.github_repo}/compare/{sha}...{head}")
                self.behind_cache[k] = int(r.json().get("ahead_by")) if r.status_code == 200 else None
            except Exception:
                return None
        return self.behind_cache[k]

    async def info(self, fw: dict) -> dict | None:
        ref = (fw or {}).get("ref") or (self.s.update_refs[0] if self.s.update_refs else None)
        if not ref or ref not in self.latest:
            return None
        sha = (fw or {}).get("sha")
        return {"ref": ref, "latest": self.latest[ref]["sha"], "behind": await self.behind(sha, ref) if sha else None}
