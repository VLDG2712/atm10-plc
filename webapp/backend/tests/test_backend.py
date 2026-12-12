"""End-to-end tests of the webapp backend through its HTTP and websocket interfaces."""
import time

import pytest

from fastapi.testclient import TestClient

from app.main import create_app
from conftest import ADMIN_PW, login

HELLO = {
    "type": "hello", "v": 2, "role": "fusion-plc", "name": "Fusion reactor", "label": "FUSION_PLC", "cid": 14,
    "iid": "0123456789abcdef0123456789abcdef", "period": 1, "remote": True,
    "fw": {"lib": "2.0.0", "ref": "main", "sha": "a" * 40},
    "caps": ["identify", "reboot", "update", "remote"],
    "schema": {
        "title": "Fusion reactor", "view": "fusion-plc",
        "metrics": {"rate": {"label": "Injection rate", "unit": "mB/t"},
                    "storage": {"label": "Power stored", "unit": "%", "scale": 100}},
        "commands": [
            {"id": "start", "label": "Start", "role": "operator"},
            {"id": "set_hand_rate", "label": "HAND rate", "role": "operator",
             "args": {"rate": {"t": "int", "min": 2, "max": 98, "step": 2}}},
            {"id": "sys.reboot", "label": "Reboot", "role": "admin", "danger": True},
            {"id": "sys.update", "label": "Update", "role": "admin", "args": {"ref": {"t": "enum", "values": ["main"]}}},
        ],
        "alarms": [
            {"id": "fault", "path": "fault", "op": "truthy", "sev": "critical", "text": "Fusion fault: {fault_text}"},
            {"id": "fuel_low", "each": "fuel", "key": "tag", "path": "level", "op": "lt", "value": 0.1, "hyst": 0.02,
             "sev": "warning", "text": "{name} fuel low"},
        ],
    },
}


def state(**kw):
    s = {"type": "state", "v": 2, "seq": 1, "state": "RUNNING", "fault": False, "fault_text": "", "remote": True,
         "fuel": [{"tag": "D2", "name": "Deuterium", "level": 0.5, "status": "OK"},
                  {"tag": "T2", "name": "Tritium", "level": 0.6, "status": "OK"}],
         "metrics": {"rate": 24, "storage": 0.5}, "log": ["   10.0  started", "    5.0  booting"]}
    s.update(kw)
    return s


def join_key(client):
    return client.get("/api/adoption").json()["join_key"]


def test_login_and_roles(client):
    r = client.post("/api/auth/login", json={"username": "admin", "password": "wrong"})
    assert r.status_code == 401
    assert client.get("/api/me").status_code == 401
    login(client)
    me = client.get("/api/me").json()
    assert me["user"]["role"] == "admin"
    assert me["server"]["ws_url"] == "ws://testserver/ws/plc"
    r = client.post("/api/users", json={"username": "viewer1", "password": "short", "role": "viewer"})
    assert r.status_code == 400
    r = client.post("/api/users", json={"username": "viewer1", "password": "a fine long password", "role": "viewer"})
    assert r.status_code == 200
    client.post("/api/auth/logout")
    login(client, "viewer1", "a fine long password")
    assert client.get("/api/users").status_code == 403
    assert client.get("/api/devices").status_code == 200


def test_cross_site_post_refused(client):
    login(client)
    r = client.post("/api/adoption/rotate", headers={"origin": "https://evil.example"})
    assert r.status_code == 403


def test_last_admin_is_protected(client):
    login(client)
    me = client.get("/api/me").json()["user"]
    r = client.patch(f"/api/users/{me['id']}", json={"role": "viewer"})
    assert r.status_code == 400


def test_join_adopt_command_and_revoke(client):
    login(client)
    key = join_key(client)
    with client.websocket_connect("/ws/plc", headers={"authorization": f"Bearer {key}"}) as dev:
        dev.send_json(HELLO)
        assert dev.receive_json()["type"] == "pending"
        pending = [d for d in client.get("/api/devices").json() if d["status"] == "pending"]
        assert len(pending) == 1 and pending[0]["role"] == "fusion-plc" and pending[0]["cid"] == 14
        r = client.post(f"/api/devices/{pending[0]['id']}/adopt", json={"name": "Reactor 1"})
        assert r.status_code == 200
        adopted = dev.receive_json()
        assert adopted["type"] == "adopted" and adopted["token"].startswith("atd_") and adopted["name"] == "Reactor 1"
        dev.send_json(state())
        time.sleep(0.2)
        d = client.get(f"/api/devices/{adopted['id']}").json()
        assert d["online"] and d["state"]["state"] == "RUNNING"
        events = client.get(f"/api/devices/{adopted['id']}/events").json()
        assert [e["text"] for e in events] == ["started", "booting"]

        # command round trip with ack
        import threading
        result = {}

        def run():
            result["r"] = client.post(f"/api/devices/{adopted['id']}/command",
                                      json={"cmd": "set_hand_rate", "args": {"rate": 30}}).json()
        t = threading.Thread(target=run)
        t.start()
        cmd = dev.receive_json()
        assert cmd["cmd"] == "set_hand_rate" and cmd["args"] == {"rate": 30} and cmd["rate"] == 30
        dev.send_json({"type": "ack", "id": cmd["id"], "ok": True, "msg": "HAND rate 30"})
        t.join(5)
        assert result["r"] == {"ok": True, "msg": "HAND rate 30"}

        # refused by the server before it reaches the device
        bad = client.post(f"/api/devices/{adopted['id']}/command", json={"cmd": "set_hand_rate", "args": {"rate": 31}})
        assert bad.json()["ok"] is False and "steps" in bad.json()["msg"]
        bad = client.post(f"/api/devices/{adopted['id']}/command", json={"cmd": "sys.update", "args": {"ref": "evil"}})
        assert bad.json()["ok"] is False

        token = adopted["token"]
        client.delete(f"/api/devices/{adopted['id']}")
        assert dev.receive_json()["type"] == "revoked"

    # the old token no longer works
    with client.websocket_connect("/ws/plc", headers={"authorization": f"Bearer {token}"}) as dev:
        with pytest.raises(Exception):
            dev.send_json(HELLO)
            dev.receive_json()


def test_reconnect_with_token_gets_welcome(client):
    login(client)
    r = client.post("/api/devices", json={"name": "Pump station", "role": "pump-station"})
    token = r.json()["token"]
    with client.websocket_connect("/ws/plc", headers={"authorization": f"Bearer {token}"}) as dev:
        dev.send_json({**HELLO, "role": "pump-station", "iid": "f" * 32})
        w = dev.receive_json()
        assert w["type"] == "welcome" and w["name"] == "Pump station"


def test_legacy_v1_plc(client):
    login(client)
    v1 = {"type": "state", "v": 1,
          "plc": {"fault": False, "fault_text": "", "estop_ok": True, "remote": True, "scan_ms": 0.4},
          "tanks": [{"tag": "H2", "name": "Hydrogen", "status": "OK", "level": 0.42}],
          "machines": [{"name": "Separator water", "mode": "AUTO", "state": "RUN", "why": "filling", "out": True,
                        "low": 0.3, "high": 0.9, "tags": ["H2"]}],
          "log": ["  1.0  PLC started"]}
    with client.websocket_connect("/ws/plc", headers={"authorization": "Bearer legacy-plc-token-123456"}) as dev:
        dev.send_json(v1)
        time.sleep(0.2)
        devs = client.get("/api/devices").json()
        legacy = next(d for d in devs if d["legacy"])
        assert legacy["online"] and legacy["proto"] == 1
        assert legacy["schema"]["view"] == "chem-plc"
        assert any(c["id"] == "set_mode" for c in legacy["schema"]["commands"])
        import threading
        out = {}
        t = threading.Thread(target=lambda: out.setdefault("r", client.post(
            f"/api/devices/{legacy['id']}/command", json={"cmd": "set_mode", "args": {"machine": 1, "mode": "OFF"}}).json()))
        t.start()
        cmd = dev.receive_json()
        assert cmd["machine"] == 1 and cmd["mode"] == "OFF"          # v1 fields next to cmd
        dev.send_json({"type": "ack", "id": cmd["id"], "ok": True, "msg": "Separator water: AUTO -> OFF"})
        t.join(5)
        assert out["r"]["ok"] is True


def test_alarm_raise_ack_clear(client):
    login(client)
    r = client.post("/api/devices", json={"name": "Reactor", "role": "fusion-plc"})
    token, dev_id = r.json()["token"], r.json()["device"]["id"]
    with client.websocket_connect("/ws/plc", headers={"authorization": f"Bearer {token}"}) as dev:
        dev.send_json(HELLO)
        dev.receive_json()
        dev.send_json(state(fault=True, fault_text="E-STOP"))
        time.sleep(0.2)
        alarms = client.get("/api/alarms").json()
        crit = [a for a in alarms["alarms"] if a["rule"] == "fault"]
        assert crit and crit[0]["text"] == "Fusion fault: E-STOP" and crit[0]["active"]
        assert alarms["counts"]["critical"] == 1
        # fuel low with hysteresis
        dev.send_json(state(fuel=[{"tag": "D2", "name": "Deuterium", "level": 0.05}]))
        time.sleep(0.2)
        assert any(a["rule"] == "fuel_low" for a in client.get("/api/alarms").json()["alarms"])
        dev.send_json(state(fuel=[{"tag": "D2", "name": "Deuterium", "level": 0.11}]))   # inside hysteresis
        time.sleep(0.2)
        assert any(a["rule"] == "fuel_low" and a["active"] for a in client.get("/api/alarms").json()["alarms"])
        dev.send_json(state(fault=False, fuel=[{"tag": "D2", "name": "Deuterium", "level": 0.5}]))
        time.sleep(0.2)
        listing = client.get("/api/alarms").json()["alarms"]
        assert all(not a["active"] for a in listing if a["device_id"] == dev_id)       # cleared, waiting for ack
        client.post("/api/alarms/ack", json={"all": True})
        assert [a for a in client.get("/api/alarms").json()["alarms"] if a["device_id"] == dev_id] == []
        hist = client.get("/api/alarms/history").json()
        assert {"raised", "cleared", "acknowledged"} <= {h["event"] for h in hist}


def test_history(client):
    login(client)
    r = client.post("/api/devices", json={"name": "Reactor", "role": "fusion-plc"})
    token = r.json()["token"]
    with client.websocket_connect("/ws/plc", headers={"authorization": f"Bearer {token}"}) as dev:
        dev.send_json(HELLO)
        dev.receive_json()
        for i in range(3):
            dev.send_json(state(metrics={"rate": 10 + i, "storage": 0.5}))
        time.sleep(0.3)
    series = client.get("/api/history/series").json()
    rate = next(s for s in series if s["key"] == "rate")
    assert rate["label"] == "Injection rate"
    data = client.get(f"/api/history?ids={rate['id']}&from={time.time() - 600}").json()
    assert data["tier"] == "raw" and data["series"][str(rate["id"])]["v"][-1] == 12
    csv = client.get(f"/api/history.csv?ids={rate['id']}&from={time.time() - 600}")
    assert csv.status_code == 200 and "rate" in csv.text.splitlines()[0]


def test_ui_socket_snapshot_and_live_state(client):
    login(client)
    r = client.post("/api/devices", json={"name": "Reactor", "role": "fusion-plc"})
    token = r.json()["token"]
    with client.websocket_connect("/ws/ui") as ui:
        snap = ui.receive_json()
        assert snap["type"] == "snapshot" and snap["me"]["username"] == "admin" and snap["adoption"]["join_key"]
        with client.websocket_connect("/ws/plc", headers={"authorization": f"Bearer {token}"}) as dev:
            dev.send_json(HELLO)
            dev.receive_json()
            dev.send_json(state())
            types = set()
            for _ in range(12):
                m = ui.receive_json()
                types.add(m["type"])
                if m["type"] == "state":
                    assert m["state"]["state"] == "RUNNING"
                    break
            assert "state" in types


def test_ui_socket_needs_same_origin(client):
    login(client)
    with pytest.raises(Exception):
        with client.websocket_connect("/ws/ui", headers={"origin": "https://evil.example"}) as ui:
            ui.receive_json()


def test_schema_sanitising():
    from app.schema import normalize_schema, validate_command, CommandError
    s = normalize_schema({"commands": [{"id": "x", "args": {"type": {"t": "int"}, "n": {"t": "int", "min": 0, "max": 5}}},
                                       {"id": "bad id!"}],
                          "alarms": [{"id": "a", "path": "p", "op": "nope"}], "widgets": [1, {"w": "stat"}]})
    assert [c["id"] for c in s["commands"]] == ["x"]
    assert list(s["commands"][0]["args"]) == ["n"]                      # reserved arg name dropped
    assert s["alarms"] == [] and s["widgets"] == [{"w": "stat"}]
    with pytest.raises(CommandError):
        validate_command(s, "x", {"n": 9}, "operator", ["main"])
    with pytest.raises(CommandError):
        validate_command(s, "x", {"n": 1}, "viewer", ["main"])
    assert validate_command(s, "x", {"n": 2.0}, "operator", ["main"])[1] == {"n": 2}


def test_last_state_survives_restart(settings):
    """A restarted server shows the last known values, marked offline."""
    app = create_app(settings)
    with TestClient(app, headers={"origin": "http://testserver"}) as c:
        login(c)
        key = join_key(c)
        with c.websocket_connect("/ws/plc", headers={"authorization": f"Bearer {key}"}) as dev:
            dev.send_json(HELLO)
            dev.receive_json()
            pid = [d for d in c.get("/api/devices").json() if d["status"] == "pending"][0]["id"]
            adopted = c.post(f"/api/devices/{pid}/adopt", json={"name": "Reactor 1"}).json()
            dev.receive_json()
            dev.send_json(state())
            time.sleep(0.2)
    app = create_app(settings)                      # shutdown stored the state; start again
    with TestClient(app, headers={"origin": "http://testserver"}) as c:
        login(c)
        d = c.get(f"/api/devices/{adopted['id']}").json()
        assert d["online"] is False and d["state"]["state"] == "RUNNING" and d["state_at"]
