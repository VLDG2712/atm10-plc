import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402

ADMIN_PW = "correct horse battery"


@pytest.fixture
def settings(tmp_path):
    os.environ["UPDATE_CHECK"] = "0"
    s = Settings()
    s.data_dir = tmp_path
    s.static_dir = tmp_path / "static"
    s.admin_user, s.admin_password = "admin", ADMIN_PW
    s.legacy_token = "legacy-plc-token-123456"
    s.scrypt_n = 2 ** 10
    s.offline_s = 2
    s.update_check = False
    return s


@pytest.fixture
def client(settings):
    app = create_app(settings)
    with TestClient(app, headers={"origin": "http://testserver"}) as c:
        yield c


def login(client, user="admin", pw=ADMIN_PW):
    r = client.post("/api/auth/login", json={"username": user, "password": pw})
    assert r.status_code == 200, r.text
    return r.json()["user"]
