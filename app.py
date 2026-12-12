"""Family Tree Heritage Explorer - Flask + MongoDB Backend."""

from __future__ import annotations

import io
import json
import os
import re
from typing import Any

from flask import Flask, jsonify, render_template, request, send_file
from pymongo.errors import PyMongoError

from db import (
    DatabaseUnavailableError,
    build_member_document,
    check_health,
    ensure_indexes,
    find_relationship_path,
    get_db,
    get_next_member_id,
    init_db,
    is_spouse_relation,
    load_sample_data,
    migrate_from_sqlite,
    parse_flexible_date,
    resolve_smart_related_id,
    serialize_member,
    sync_member_sequence,
    would_create_cycle,
)

app = Flask(__name__)


def _require_db():
    """Return an initialized MongoDB database handle or raise DatabaseUnavailableError."""
    try:
        db = get_db()
        ensure_indexes(db)
        return db
    except PyMongoError as exc:
        raise DatabaseUnavailableError(
            "Cannot connect to MongoDB. Ensure MongoDB server is running on MONGO_URI."
        ) from exc


def _parse_related_id(raw_value: Any) -> int | None:
    if raw_value in ("", None, "null"):
        return None
    try:
        return int(raw_value)
    except (ValueError, TypeError):
        return None


def _validate_dates(dob_raw: Any, dod_raw: Any) -> str | None:
    _, dob_dt = parse_flexible_date(dob_raw)
    _, dod_dt = parse_flexible_date(dod_raw)
    if dob_dt and dod_dt and dod_dt < dob_dt:
        return "Date of death cannot be earlier than date of birth."
    return None


def _compute_generations(members: list[dict[str, Any]]) -> int:
    """Compute generation depth across all members."""
    if not members:
        return 0
    by_id = {m["id"]: m for m in members}
    memo: dict[int, int] = {}

    def depth(mid: int, seen: set[int]) -> int:
        if mid in memo:
            return memo[mid]
        if mid in seen:
            return 1
        seen.add(mid)
        m = by_id.get(mid)
        if not m:
            return 1
        rid = m.get("related_id")
        if rid is None or rid not in by_id:
            res = 1
        elif is_spouse_relation(m.get("relation")):
            res = depth(rid, seen)
        else:
            res = 1 + depth(rid, seen)
        memo[mid] = res
        return res

    return max(depth(m["id"], set()) for m in members)


@app.errorhandler(DatabaseUnavailableError)
def handle_db_unavailable(err: DatabaseUnavailableError):
    return jsonify({"success": False, "message": str(err), "db_error": True}), 503


@app.errorhandler(PyMongoError)
def handle_pymongo_error(err: PyMongoError):
    return jsonify({"success": False, "message": f"Database error: {err}", "db_error": True}), 503


# Initialize MongoDB on startup (safe if MongoDB isn't up yet)
init_db(load_sample_if_empty=True)


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/health", methods=["GET"])
def health_check():
    status = check_health()
    code = 200 if status.get("connected") else 503
    return jsonify({"success": bool(status.get("connected")), **status}), code


@app.route("/api/members", methods=["GET"])
def get_members():
    db = _require_db()
    query: dict[str, Any] = {}

    q = (request.args.get("q") or "").strip()
    if q:
        safe_q = re.escape(q)
        query["$or"] = [
            {"name": {"$regex": safe_q, "$options": "i"}},
            {"relation": {"$regex": safe_q, "$options": "i"}},
            {"occupation": {"$regex": safe_q, "$options": "i"}},
            {"location": {"$regex": safe_q, "$options": "i"}},
            {"bio": {"$regex": safe_q, "$options": "i"}},
        ]

    gender = (request.args.get("gender") or "").strip()
    if gender in ("Male", "Female", "Other"):
        query["gender"] = gender

    alive_param = request.args.get("alive")
    if alive_param in ("0", "1"):
        query["alive"] = int(alive_param)

    sort_key = request.args.get("sort", "id")
    sort_spec = [("id", 1)]
    if sort_key == "name":
        sort_spec = [("name", 1), ("id", 1)]
    elif sort_key == "dob":
        sort_spec = [("dob_date", 1), ("id", 1)]
    elif sort_key == "recent":
        sort_spec = [("updated_at", -1), ("id", -1)]

    docs = list(db.members.find(query).sort(sort_spec))
    members = [serialize_member(doc) for doc in docs]
    return jsonify({"success": True, "members": members})


@app.route("/api/members/<int:member_id>", methods=["GET"])
def get_member(member_id: int):
    db = _require_db()
    doc = db.members.find_one({"id": member_id})
    if not doc:
        return jsonify({"success": False, "message": "Member not found"}), 404
    return jsonify({"success": True, "member": serialize_member(doc)})


@app.route("/api/members", methods=["POST"])
def add_member():
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    if not name:
        return jsonify({"success": False, "message": "Name is required"}), 400

    date_err = _validate_dates(data.get("dob"), data.get("dod"))
    if date_err:
        return jsonify({"success": False, "message": date_err}), 400

    db = _require_db()
    relation = (data.get("relation") or "Member").strip()
    related_id = _parse_related_id(data.get("related_id"))

    if related_id is not None and not db.members.find_one({"id": related_id}):
        related_id = None

    resolved_related_id = resolve_smart_related_id(db, relation, related_id)
    new_id = get_next_member_id(db)

    doc = build_member_document(data, new_id, resolved_related_id)
    db.members.insert_one(doc)

    # If adding Father or Mother to an existing root member who has no parent yet,
    # attach the new parent above the existing root member.
    if relation in ("Father", "Mother") and resolved_related_id is not None:
        child_doc = db.members.find_one({"id": resolved_related_id})
        if child_doc and child_doc.get("related_id") is None:
            db.members.update_one(
                {"id": resolved_related_id},
                {"$set": {"related_id": new_id}},
            )
            db.members.update_one(
                {"id": new_id},
                {"$set": {"related_id": None}},
            )

    created = db.members.find_one({"id": new_id})
    return (
        jsonify(
            {
                "success": True,
                "member": serialize_member(created),
                "message": "Member added successfully",
            }
        ),
        201,
    )


@app.route("/api/members/<int:member_id>", methods=["PUT"])
def update_member(member_id: int):
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    if not name:
        return jsonify({"success": False, "message": "Name is required"}), 400

    date_err = _validate_dates(data.get("dob"), data.get("dod"))
    if date_err:
        return jsonify({"success": False, "message": date_err}), 400

    db = _require_db()
    existing = db.members.find_one({"id": member_id})
    if not existing:
        return jsonify({"success": False, "message": "Member not found"}), 404

    related_id = _parse_related_id(data.get("related_id"))
    if related_id == member_id:
        related_id = None
    if related_id is not None and not db.members.find_one({"id": related_id}):
        return jsonify({"success": False, "message": "Selected related person does not exist"}), 400

    if would_create_cycle(db, member_id, related_id):
        return (
            jsonify(
                {
                    "success": False,
                    "message": "This relationship would create a circular loop in the family tree.",
                }
            ),
            400,
        )

    doc = build_member_document(
        data,
        member_id,
        related_id,
        existing_created_at=existing.get("created_at"),
    )
    db.members.replace_one({"id": member_id}, doc)
    updated = db.members.find_one({"id": member_id})
    return jsonify(
        {
            "success": True,
            "member": serialize_member(updated),
            "message": "Member updated successfully",
        }
    )


@app.route("/api/members/<int:member_id>", methods=["DELETE"])
def delete_member(member_id: int):
    db = _require_db()
    target = db.members.find_one({"id": member_id})
    if not target:
        return jsonify({"success": False, "message": "Member not found"}), 404

    # Find a surviving spouse so children stay connected to the family branch
    surviving_spouse = None
    if target.get("related_id") is not None and is_spouse_relation(target.get("relation")):
        surviving_spouse = db.members.find_one({"id": target["related_id"]})
    if not surviving_spouse:
        candidates = list(db.members.find({"related_id": member_id}))
        for c in candidates:
            if is_spouse_relation(c.get("relation")):
                surviving_spouse = c
                break

    db.members.delete_one({"id": member_id})

    relinked_count = 0
    if surviving_spouse:
        spouse_id = int(surviving_spouse["id"])
        # Re-link non-spouse dependents (children) to the surviving spouse
        dependents = list(db.members.find({"related_id": member_id}))
        for dep in dependents:
            if is_spouse_relation(dep.get("relation")):
                db.members.update_one({"id": dep["id"]}, {"$set": {"related_id": None}})
            else:
                db.members.update_one({"id": dep["id"]}, {"$set": {"related_id": spouse_id}})
                relinked_count += 1
        if surviving_spouse.get("related_id") == member_id:
            db.members.update_one({"id": spouse_id}, {"$set": {"related_id": None}})
    else:
        db.members.update_many({"related_id": member_id}, {"$set": {"related_id": None}})

    return jsonify(
        {
            "success": True,
            "message": "Member deleted successfully",
            "relinked_count": relinked_count,
        }
    )


@app.route("/api/clear", methods=["POST"])
def clear_tree():
    db = _require_db()
    db.members.delete_many({})
    sync_member_sequence(db, min_seq=0)
    return jsonify({"success": True, "message": "Family tree cleared successfully"})


@app.route("/api/reset-sample", methods=["POST"])
def reset_sample():
    db = _require_db()
    count = load_sample_data(db)
    return jsonify(
        {
            "success": True,
            "message": f"Sample family tree ({count} members) loaded successfully",
        }
    )


@app.route("/api/migrate-sqlite", methods=["POST"])
def migrate_sqlite():
    db = _require_db()
    count = migrate_from_sqlite(db)
    if count == 0:
        return (
            jsonify(
                {
                    "success": False,
                    "message": "No SQLite data found to migrate.",
                }
            ),
            404,
        )
    return jsonify(
        {
            "success": True,
            "message": f"Migrated {count} members from SQLite to MongoDB",
            "count": count,
        }
    )


@app.route("/api/stats", methods=["GET"])
def get_stats():
    db = _require_db()
    docs = list(db.members.find({}).sort("id", 1))
    members = [serialize_member(d) for d in docs]

    total = len(members)
    males = sum(1 for m in members if m["gender"] == "Male")
    females = sum(1 for m in members if m["gender"] == "Female")
    others = sum(1 for m in members if m["gender"] == "Other")
    living = sum(1 for m in members if m["alive"] == 1)
    in_laws = sum(
        1
        for m in members
        if m["relation"].lower().strip()
        in {"son-in-law", "son in law", "daughter-in-law", "daughter in law"}
    )

    living_ages = [m for m in members if m["alive"] == 1 and m["age"] is not None]
    avg_age = (
        round(sum(m["age"] for m in living_ages) / len(living_ages), 1)
        if living_ages
        else None
    )
    oldest = max(living_ages, key=lambda m: m["age"]) if living_ages else None
    youngest = min(living_ages, key=lambda m: m["age"]) if living_ages else None

    return jsonify(
        {
            "success": True,
            "stats": {
                "total": total,
                "males": males,
                "females": females,
                "others": others,
                "living": living,
                "deceased": total - living,
                "in_laws": in_laws,
                "generations": _compute_generations(members),
                "avg_age": avg_age,
                "oldest": {"name": oldest["name"], "age": oldest["age"]} if oldest else None,
                "youngest": {"name": youngest["name"], "age": youngest["age"]} if youngest else None,
            },
        }
    )


@app.route("/api/relationship", methods=["GET"])
def get_relationship():
    source_raw = request.args.get("from")
    target_raw = request.args.get("to")
    try:
        source_id = int(source_raw)
        target_id = int(target_raw)
    except (TypeError, ValueError):
        return jsonify({"success": False, "message": "Select two valid members."}), 400

    db = _require_db()
    members = [serialize_member(d) for d in db.members.find({})]
    result = find_relationship_path(members, source_id, target_id)
    return jsonify({"success": True, **result})


@app.route("/api/export", methods=["GET"])
def export_tree():
    db = _require_db()
    docs = list(db.members.find({}).sort("id", 1))
    export_rows = []
    for doc in docs:
        s = serialize_member(doc)
        s.pop("mongo_id", None)
        s.pop("age", None)
        export_rows.append(s)

    json_str = json.dumps(export_rows, indent=2)
    mem_file = io.BytesIO(json_str.encode("utf-8"))
    mem_file.seek(0)
    return send_file(
        mem_file,
        as_attachment=True,
        download_name="family_tree_mongodb_backup.json",
        mimetype="application/json",
    )


@app.route("/api/import", methods=["POST"])
def import_tree():
    payload = request.get_json(silent=True)
    if isinstance(payload, dict) and isinstance(payload.get("members"), list):
        data = payload["members"]
    elif isinstance(payload, list):
        data = payload
    else:
        return (
            jsonify(
                {
                    "success": False,
                    "message": "Invalid JSON format. Expected a list of members.",
                }
            ),
            400,
        )

    db = _require_db()
    docs = []
    used_ids: set[int] = set()
    next_fallback_id = 1

    for item in data:
        if not isinstance(item, dict):
            continue
        raw_id = item.get("id")
        try:
            mid = int(raw_id) if raw_id is not None else None
        except (TypeError, ValueError):
            mid = None

        if mid is None or mid in used_ids or mid <= 0:
            while next_fallback_id in used_ids:
                next_fallback_id += 1
            mid = next_fallback_id

        used_ids.add(mid)
        next_fallback_id = max(next_fallback_id, mid + 1)

        rel_id = _parse_related_id(item.get("related_id"))
        if rel_id == mid:
            rel_id = None

        if not (item.get("name") or "").strip():
            item = {**item, "name": f"Member {mid}"}

        docs.append(build_member_document(item, mid, rel_id))

    db.members.delete_many({})
    if docs:
        db.members.insert_many(docs)
    sync_member_sequence(db)
    return jsonify(
        {
            "success": True,
            "message": f"Successfully imported {len(docs)} members.",
            "count": len(docs),
        }
    )


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    debug = os.getenv("FLASK_DEBUG", "true").lower() == "true"
    print(f"Starting Family Tree Server (MongoDB) on http://127.0.0.1:{port}")
    app.run(host="0.0.0.0", port=port, debug=debug)
