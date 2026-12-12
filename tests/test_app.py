"""Unit and MongoDB integration tests for Family Tree Explorer."""

from __future__ import annotations

import os
import sys
from datetime import datetime, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

import db  # noqa: E402
from app import app  # noqa: E402


def test_parse_flexible_date():
    assert db.parse_flexible_date("") == ("", None)
    assert db.parse_flexible_date(None) == ("", None)

    s, dt = db.parse_flexible_date("1985-04-12")
    assert s == "1985-04-12"
    assert dt == datetime(1985, 4, 12, tzinfo=timezone.utc)

    s2, dt2 = db.parse_flexible_date("12/04/1985")
    assert s2 == "1985-04-12"
    assert dt2 == datetime(1985, 4, 12, tzinfo=timezone.utc)

    s3, dt3 = db.parse_flexible_date("1950")
    assert s3 == "1950"
    assert dt3 == datetime(1950, 1, 1, tzinfo=timezone.utc)

    s4, dt4 = db.parse_flexible_date("c. 1920")
    assert s4 == "c. 1920"
    assert dt4 is None


def test_compute_age():
    dob = datetime(1980, 5, 10, tzinfo=timezone.utc)
    ref = datetime(2026, 5, 10, tzinfo=timezone.utc)
    assert db.compute_age(dob, None, 1, reference_now=ref) == 46

    dod = datetime(2020, 5, 9, tzinfo=timezone.utc)
    assert db.compute_age(dob, dod, 0, reference_now=ref) == 39


def test_find_relationship_path():
    members = [
        {"id": 1, "name": "John", "relation": "Husband", "related_id": None},
        {"id": 2, "name": "Mary", "relation": "Wife", "related_id": 1},
        {"id": 3, "name": "David", "relation": "Son", "related_id": 1},
        {"id": 4, "name": "Sarah", "relation": "Daughter", "related_id": 1},
        {"id": 5, "name": "Leo", "relation": "Son", "related_id": 3},
        {"id": 6, "name": "Lily", "relation": "Daughter", "related_id": 4},
    ]

    r_grand = db.find_relationship_path(members, 1, 5)
    assert r_grand["found"] is True
    assert r_grand["summary"] == "Grandchild"

    r_sib = db.find_relationship_path(members, 3, 4)
    assert r_sib["found"] is True
    assert r_sib["summary"] == "Sibling"

    r_cousin = db.find_relationship_path(members, 5, 6)
    assert r_cousin["found"] is True
    assert r_cousin["summary"] == "First Cousin"


def _mongodb_reachable() -> bool:
    status = db.check_health()
    return bool(status.get("connected"))


@pytest.mark.skipif(not _mongodb_reachable(), reason="Local MongoDB server not reachable in this environment")
def test_mongodb_crud_and_api_endpoints(monkeypatch):
    test_db_name = "family_tree_pytest_db"
    monkeypatch.setenv("MONGO_DB_NAME", test_db_name)
    db.reset_client()

    client = app.test_client()
    test_database = db.get_db()
    test_database.members.drop()
    test_database.counters.drop()

    try:
        # 1. Health check
        res = client.get("/api/health")
        assert res.status_code == 200
        assert res.get_json()["connected"] is True

        # 2. Reset sample data into MongoDB
        res = client.post("/api/reset-sample")
        assert res.status_code == 200
        res = client.get("/api/members")
        members = res.get_json()["members"]
        assert len(members) == 8

        # Verify actual BSON Date objects are stored in MongoDB
        raw_doc = test_database.members.find_one({"id": 1})
        assert isinstance(raw_doc["dob_date"], datetime)
        assert isinstance(raw_doc["created_at"], datetime)

        # 3. Add a new member with dob and dod validation
        bad_dates = client.post(
            "/api/members",
            json={
                "name": "Invalid Dates",
                "gender": "Male",
                "relation": "Son",
                "dob": "2000-01-01",
                "dod": "1990-01-01",
                "alive": 0,
                "related_id": 1,
            },
        )
        assert bad_dates.status_code == 400

        add_res = client.post(
            "/api/members",
            json={
                "name": "Oliver Doe",
                "gender": "Male",
                "relation": "Son",
                "dob": "2012-06-15",
                "occupation": "Student",
                "location": "Seattle, WA",
                "related_id": 3,
            },
        )
        assert add_res.status_code == 201
        created = add_res.get_json()["member"]
        assert created["id"] == 9
        assert created["occupation"] == "Student"

        # 4. Prevent circular reference on update
        loop_res = client.put(
            "/api/members/1",
            json={
                "name": "John Doe",
                "gender": "Male",
                "relation": "Husband",
                "related_id": 9,
            },
        )
        assert loop_res.status_code == 400

        # 5. Relationship endpoint
        rel_res = client.get("/api/relationship?from=1&to=9")
        assert rel_res.status_code == 200
        assert rel_res.get_json()["summary"] == "Grandchild"

        # 6. Stats endpoint
        stats_res = client.get("/api/stats")
        assert stats_res.status_code == 200
        stats = stats_res.get_json()["stats"]
        assert stats["total"] == 9
        assert stats["generations"] == 3

        # 7. Export & Import
        exp_res = client.get("/api/export")
        assert exp_res.status_code == 200
        exported = exp_res.get_json()
        assert len(exported) == 9

        clear_res = client.post("/api/clear")
        assert clear_res.status_code == 200
        assert client.get("/api/members").get_json()["members"] == []

        imp_res = client.post("/api/import", json=exported)
        assert imp_res.status_code == 200
        assert len(client.get("/api/members").get_json()["members"]) == 9

        # 8. Delete member with spouse preserves child links
        del_res = client.delete("/api/members/1")
        assert del_res.status_code == 200
        assert del_res.get_json()["relinked_count"] >= 1
    finally:
        db.get_client().drop_database(test_db_name)
        db.reset_client()

