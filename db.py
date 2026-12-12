"""MongoDB storage layer, schema helpers, migration, and genealogy graph utilities."""

from __future__ import annotations

import os
import re
import sqlite3
from collections import deque
from datetime import datetime, timezone
from typing import Any

from dotenv import load_dotenv
from pymongo import ASCENDING, TEXT, MongoClient, ReturnDocument
from pymongo.database import Database
from pymongo.errors import PyMongoError

load_dotenv()

MONGO_URI = os.getenv("MONGO_URI", "mongodb://127.0.0.1:27017/")
MONGO_DB_NAME = os.getenv("MONGO_DB_NAME", "family_tree_db")
SQLITE_DB_PATH = os.path.join(os.path.dirname(__file__), "family_tree.db")

SPOUSE_RELATIONS = {
    "wife",
    "husband",
    "spouse",
    "son-in-law",
    "son in law",
    "daughter-in-law",
    "daughter in law",
}

VALID_GENDERS = {"Male", "Female", "Other"}

SAMPLE_MEMBERS: list[dict[str, Any]] = [
    {
        "id": 1,
        "name": "John Doe",
        "gender": "Male",
        "relation": "Husband",
        "dob": "1950-05-12",
        "dod": "",
        "alive": 1,
        "related_id": None,
        "photo_url": "",
        "occupation": "Retired Civil Engineer",
        "location": "Boston, MA",
        "bio": "Grandfather and head of the family.",
    },
    {
        "id": 2,
        "name": "Mary Doe",
        "gender": "Female",
        "relation": "Wife",
        "dob": "1953-08-22",
        "dod": "",
        "alive": 1,
        "related_id": 1,
        "photo_url": "",
        "occupation": "Botanist & Author",
        "location": "Boston, MA",
        "bio": "Grandmother and matriarch.",
    },
    {
        "id": 3,
        "name": "David Doe",
        "gender": "Male",
        "relation": "Son",
        "dob": "1976-03-15",
        "dod": "",
        "alive": 1,
        "related_id": 1,
        "photo_url": "",
        "occupation": "Software Engineer",
        "location": "Seattle, WA",
        "bio": "Eldest son, engineer.",
    },
    {
        "id": 4,
        "name": "Emma Doe",
        "gender": "Female",
        "relation": "Daughter-in-law",
        "dob": "1979-11-04",
        "dod": "",
        "alive": 1,
        "related_id": 3,
        "photo_url": "",
        "occupation": "Architect",
        "location": "Seattle, WA",
        "bio": "Wife of David, architect.",
    },
    {
        "id": 5,
        "name": "Sarah Doe",
        "gender": "Female",
        "relation": "Daughter",
        "dob": "1980-07-19",
        "dod": "",
        "alive": 1,
        "related_id": 1,
        "photo_url": "",
        "occupation": "Cardiologist",
        "location": "Chicago, IL",
        "bio": "Daughter, doctor.",
    },
    {
        "id": 6,
        "name": "Michael Smith",
        "gender": "Male",
        "relation": "Son-in-law",
        "dob": "1978-01-25",
        "dod": "",
        "alive": 1,
        "related_id": 5,
        "photo_url": "",
        "occupation": "University Professor",
        "location": "Chicago, IL",
        "bio": "Husband of Sarah, university professor.",
    },
    {
        "id": 7,
        "name": "Leo Doe",
        "gender": "Male",
        "relation": "Son",
        "dob": "2005-09-10",
        "dod": "",
        "alive": 1,
        "related_id": 3,
        "photo_url": "",
        "occupation": "Computer Science Student",
        "location": "Seattle, WA",
        "bio": "Grandson, college student and robotics enthusiast.",
    },
    {
        "id": 8,
        "name": "Lily Smith",
        "gender": "Female",
        "relation": "Daughter",
        "dob": "2008-12-03",
        "dod": "",
        "alive": 1,
        "related_id": 5,
        "photo_url": "",
        "occupation": "High School Student",
        "location": "Chicago, IL",
        "bio": "Granddaughter, artist and pianist.",
    },
]

_client: MongoClient | None = None
_indexes_ready = False


class DatabaseUnavailableError(RuntimeError):
    """Raised when MongoDB cannot be reached."""


def get_client() -> MongoClient:
    """Return a shared MongoClient configured from environment variables."""
    global _client
    if _client is None:
        uri = os.getenv("MONGO_URI", MONGO_URI)
        _client = MongoClient(
            uri,
            serverSelectionTimeoutMS=3000,
            connectTimeoutMS=3000,
            tz_aware=True,
        )
    return _client


def get_db() -> Database:
    """Return the configured MongoDB database instance."""
    db_name = os.getenv("MONGO_DB_NAME", MONGO_DB_NAME)
    return get_client()[db_name]


def reset_client() -> None:
    """Close and reset the cached MongoClient (primarily for testing)."""
    global _client, _indexes_ready
    if _client is not None:
        _client.close()
    _client = None
    _indexes_ready = False


def check_health() -> dict[str, Any]:
    """Ping MongoDB and return status metadata."""
    db_name = os.getenv("MONGO_DB_NAME", MONGO_DB_NAME)
    uri = os.getenv("MONGO_URI", MONGO_URI)
    masked_uri = re.sub(r"://([^:]+):([^@]+)@", r"://\1:***@", uri)
    try:
        client = get_client()
        client.admin.command("ping")
        db = client[db_name]
        count = db.members.count_documents({})
        server_info = client.server_info()
        return {
            "connected": True,
            "database": db_name,
            "uri": masked_uri,
            "members_count": count,
            "mongodb_version": server_info.get("version", "unknown"),
        }
    except PyMongoError as exc:
        return {
            "connected": False,
            "database": db_name,
            "uri": masked_uri,
            "error": str(exc),
        }


def parse_flexible_date(value: Any) -> tuple[str, datetime | None]:
    """Parse flexible date input into (normalized_str, UTC datetime | None).

    Supports YYYY-MM-DD, YYYY-MM, YYYY, DD/MM/YYYY, and DD-MM-YYYY.
    Unrecognized non-empty text (e.g. 'c. 1920') is preserved as string with None date.
    """
    if value is None:
        return "", None
    if isinstance(value, datetime):
        dt = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        return dt.strftime("%Y-%m-%d"), dt

    raw = str(value).strip()
    if not raw:
        return "", None

    for fmt in ("%Y-%m-%d", "%Y/%m/%d"):
        try:
            dt = datetime.strptime(raw, fmt).replace(tzinfo=timezone.utc)
            return dt.strftime("%Y-%m-%d"), dt
        except ValueError:
            pass

    for fmt in ("%d-%m-%Y", "%d/%m/%Y"):
        try:
            dt = datetime.strptime(raw, fmt).replace(tzinfo=timezone.utc)
            return dt.strftime("%Y-%m-%d"), dt
        except ValueError:
            pass

    if re.fullmatch(r"\d{4}-\d{2}", raw):
        try:
            dt = datetime.strptime(raw, "%Y-%m").replace(tzinfo=timezone.utc)
            return raw, dt
        except ValueError:
            pass

    if re.fullmatch(r"\d{4}", raw):
        year = int(raw)
        if 1 <= year <= 9999:
            return raw, datetime(year, 1, 1, tzinfo=timezone.utc)

    return raw, None


def _ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def compute_age(
    dob_date: datetime | None,
    dod_date: datetime | None,
    alive: int,
    reference_now: datetime | None = None,
) -> int | None:
    """Compute age in whole years from parsed birth/death dates."""
    dob_utc = _ensure_utc(dob_date)
    if not dob_utc:
        return None
    dod_utc = _ensure_utc(dod_date)
    now_utc = _ensure_utc(reference_now) or datetime.now(timezone.utc)
    end_dt = dod_utc if (alive == 0 and dod_utc) else now_utc
    if end_dt < dob_utc:
        return None
    years = end_dt.year - dob_utc.year
    if (end_dt.month, end_dt.day) < (dob_utc.month, dob_utc.day):
        years -= 1
    return max(0, years)


def _format_ts(val: Any) -> str:
    """Format a datetime or string timestamp as ISO-8601 UTC string."""
    if isinstance(val, datetime):
        dt = val if val.tzinfo else val.replace(tzinfo=timezone.utc)
        return dt.isoformat()
    return str(val or "")


def serialize_member(doc: dict[str, Any]) -> dict[str, Any]:
    """Convert a MongoDB member document into a JSON-safe API dictionary."""
    dob_str = doc.get("dob") or ""
    dod_str = doc.get("dod") or ""
    dob_date = doc.get("dob_date")
    dod_date = doc.get("dod_date")

    if not dob_date and dob_str:
        _, dob_date = parse_flexible_date(dob_str)
    if not dod_date and dod_str:
        _, dod_date = parse_flexible_date(dod_str)

    alive = int(doc.get("alive", 1))
    age = compute_age(dob_date, dod_date, alive)

    return {
        "id": int(doc["id"]),
        "mongo_id": str(doc["_id"]) if "_id" in doc else None,
        "name": doc.get("name", ""),
        "gender": doc.get("gender", "Male"),
        "relation": doc.get("relation", "Member"),
        "dob": dob_str,
        "dod": dod_str,
        "alive": alive,
        "age": age,
        "related_id": int(doc["related_id"]) if doc.get("related_id") is not None else None,
        "photo_url": doc.get("photo_url", ""),
        "occupation": doc.get("occupation", ""),
        "location": doc.get("location", ""),
        "bio": doc.get("bio", ""),
        "created_at": _format_ts(doc.get("created_at")),
        "updated_at": _format_ts(doc.get("updated_at")),
    }


def ensure_indexes(db: Database) -> None:
    """Create MongoDB indexes for fast lookups and text search."""
    global _indexes_ready
    if _indexes_ready:
        return
    db.members.create_index([("id", ASCENDING)], unique=True)
    db.members.create_index([("related_id", ASCENDING)])
    db.members.create_index([("relation", ASCENDING)])
    db.members.create_index([("gender", ASCENDING)])
    db.members.create_index([("dob_date", ASCENDING)])
    db.members.create_index(
        [
            ("name", TEXT),
            ("relation", TEXT),
            ("bio", TEXT),
            ("occupation", TEXT),
            ("location", TEXT),
        ],
        name="member_text_search",
    )
    _indexes_ready = True


def get_next_member_id(db: Database) -> int:
    """Atomically increment and return the next integer member id."""
    doc = db.counters.find_one_and_update(
        {"_id": "member_id"},
        {"$inc": {"seq": 1}},
        upsert=True,
        return_document=ReturnDocument.AFTER,
    )
    return int(doc["seq"])


def sync_member_sequence(db: Database, min_seq: int | None = None) -> int:
    """Synchronize the counter sequence to at least max(members.id) or min_seq."""
    highest = db.members.find_one(sort=[("id", -1)], projection={"id": 1})
    max_id = int(highest["id"]) if highest and "id" in highest else 0
    target = max(max_id, min_seq or 0)
    db.counters.update_one(
        {"_id": "member_id"},
        {"$set": {"seq": target}},
        upsert=True,
    )
    return target


def build_member_document(
    data: dict[str, Any],
    member_id: int,
    related_id: int | None,
    existing_created_at: datetime | None = None,
) -> dict[str, Any]:
    """Normalize and validate member fields into a MongoDB document."""
    now = datetime.now(timezone.utc)
    dob_str, dob_date = parse_flexible_date(data.get("dob"))
    dod_str, dod_date = parse_flexible_date(data.get("dod"))

    alive_raw = data.get("alive", 1)
    try:
        alive = 1 if int(alive_raw) != 0 else 0
    except (TypeError, ValueError):
        alive = 1
    if dod_str:
        alive = 0
    if alive == 1:
        dod_str = ""
        dod_date = None

    gender = (data.get("gender") or "Male").strip().title()
    if gender not in VALID_GENDERS:
        gender = "Other"

    return {
        "id": int(member_id),
        "name": (data.get("name") or "").strip(),
        "gender": gender,
        "relation": (data.get("relation") or "Member").strip(),
        "dob": dob_str,
        "dob_date": dob_date,
        "dod": dod_str,
        "dod_date": dod_date,
        "alive": alive,
        "related_id": related_id,
        "photo_url": (data.get("photo_url") or "").strip(),
        "occupation": (data.get("occupation") or "").strip(),
        "location": (data.get("location") or "").strip(),
        "bio": (data.get("bio") or "").strip(),
        "created_at": existing_created_at or now,
        "updated_at": now,
    }


def _parse_created_at(raw: Any) -> datetime:
    if isinstance(raw, datetime):
        return raw if raw.tzinfo else raw.replace(tzinfo=timezone.utc)
    if isinstance(raw, str) and raw.strip():
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
            try:
                return datetime.strptime(raw.strip()[:19], fmt).replace(tzinfo=timezone.utc)
            except ValueError:
                pass
    return datetime.now(timezone.utc)


def migrate_from_sqlite(db: Database, sqlite_path: str = SQLITE_DB_PATH) -> int:
    """Import rows from an existing SQLite family_tree.db into MongoDB."""
    if not os.path.exists(sqlite_path):
        return 0

    conn = sqlite3.connect(sqlite_path)
    conn.row_factory = sqlite3.Row
    try:
        cursor = conn.cursor()
        cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='members'")
        if not cursor.fetchone():
            return 0
        rows = [dict(r) for r in cursor.execute("SELECT * FROM members ORDER BY id ASC")]
    finally:
        conn.close()

    if not rows:
        return 0

    # Enrich default sample rows with occupation/location if matching sample IDs
    sample_by_id = {m["id"]: m for m in SAMPLE_MEMBERS}
    docs = []
    for row in rows:
        mid = int(row["id"])
        sample_extra = sample_by_id.get(mid, {})
        payload = {
            "name": row.get("name", "Unknown"),
            "gender": row.get("gender", "Male"),
            "relation": row.get("relation", "Member"),
            "dob": row.get("dob") or "",
            "dod": row.get("dod") or "",
            "alive": row.get("alive", 1),
            "photo_url": row.get("photo_url") or "",
            "occupation": row.get("occupation") or sample_extra.get("occupation", ""),
            "location": row.get("location") or sample_extra.get("location", ""),
            "bio": row.get("bio") or "",
        }
        rel_id = int(row["related_id"]) if row.get("related_id") is not None else None
        created_at = _parse_created_at(row.get("created_at"))
        docs.append(build_member_document(payload, mid, rel_id, existing_created_at=created_at))

    db.members.delete_many({})
    db.members.insert_many(docs)
    sync_member_sequence(db)
    return len(docs)


def load_sample_data(db: Database) -> int:
    """Reset the members collection with the built-in 3-generation sample family."""
    db.members.delete_many({})
    docs = [
        build_member_document(item, int(item["id"]), item.get("related_id"))
        for item in SAMPLE_MEMBERS
    ]
    db.members.insert_many(docs)
    sync_member_sequence(db)
    return len(docs)


def init_db(load_sample_if_empty: bool = True) -> bool:
    """Initialize MongoDB indexes and seed/migrate initial data if empty."""
    try:
        db = get_db()
        ensure_indexes(db)
        if db.members.count_documents({}) == 0 and load_sample_if_empty:
            migrated = migrate_from_sqlite(db)
            if migrated == 0:
                load_sample_data(db)
        else:
            sync_member_sequence(db)
        return True
    except PyMongoError:
        return False


def is_spouse_relation(relation: str | None) -> bool:
    return (relation or "").strip().lower() in SPOUSE_RELATIONS


def resolve_smart_related_id(db: Database, relation: str, related_id: int | None) -> int | None:
    """Normalize related_id for in-laws and siblings when attaching to a family node."""
    if related_id is None:
        return None
    related_doc = db.members.find_one({"id": related_id})
    if not related_doc:
        return None

    rel_lower = relation.lower().strip()
    if rel_lower in ("son-in-law", "son in law"):
        if (related_doc.get("relation") or "").lower() == "daughter" or related_doc.get("gender") == "Female":
            return int(related_doc["id"])
        daughter = db.members.find_one(
            {
                "related_id": related_id,
                "$or": [
                    {"relation": {"$regex": "^daughter$", "$options": "i"}},
                    {"gender": "Female"},
                ],
            }
        )
        if daughter:
            return int(daughter["id"])

    elif rel_lower in ("daughter-in-law", "daughter in law"):
        if (related_doc.get("relation") or "").lower() == "son" or related_doc.get("gender") == "Male":
            return int(related_doc["id"])
        son = db.members.find_one(
            {
                "related_id": related_id,
                "$or": [
                    {"relation": {"$regex": "^son$", "$options": "i"}},
                    {"gender": "Male"},
                ],
            }
        )
        if son:
            return int(son["id"])

    elif rel_lower in ("brother", "sister"):
        if related_doc.get("related_id") is not None:
            return int(related_doc["related_id"])

    return related_id


def would_create_cycle(db: Database, member_id: int, target_related_id: int | None) -> bool:
    """Return True if pointing member_id -> target_related_id forms a cycle."""
    if target_related_id is None:
        return False
    if target_related_id == member_id:
        return True

    visited = {member_id}
    curr = target_related_id
    while curr is not None:
        if curr in visited:
            return True
        visited.add(curr)
        doc = db.members.find_one({"id": curr}, {"related_id": 1})
        if not doc:
            break
        curr = doc.get("related_id")
    return False


def find_relationship_path(members: list[dict[str, Any]], source_id: int, target_id: int) -> dict[str, Any]:
    """Find shortest family connection path between two members using BFS."""
    by_id = {int(m["id"]): m for m in members}
    if source_id not in by_id or target_id not in by_id:
        return {"found": False, "message": "One or both selected members do not exist."}

    if source_id == target_id:
        return {
            "found": True,
            "summary": "Same person",
            "steps": [{"member": by_id[source_id], "edge": "self"}],
        }

    adj: dict[int, list[tuple[int, str]]] = {mid: [] for mid in by_id}
    for m in members:
        mid = int(m["id"])
        rid = m.get("related_id")
        if rid is None or int(rid) not in by_id:
            continue
        rid = int(rid)
        if is_spouse_relation(m.get("relation")):
            adj[mid].append((rid, "spouse"))
            adj[rid].append((mid, "spouse"))
        else:
            adj[mid].append((rid, "parent"))
            adj[rid].append((mid, "child"))

    queue = deque([(source_id, [(source_id, "start")])])
    visited = {source_id}

    while queue:
        curr, path = queue.popleft()
        if curr == target_id:
            edges = [e for _, e in path[1:]]
            summary = _summarize_edges(edges)
            steps = [{"member": by_id[mid], "edge": edge} for mid, edge in path]
            return {
                "found": True,
                "summary": summary,
                "distance": len(edges),
                "steps": steps,
            }
        for nxt, edge in adj.get(curr, []):
            if nxt not in visited:
                visited.add(nxt)
                queue.append((nxt, path + [(nxt, edge)]))

    return {
        "found": False,
        "message": "No direct connection path found between these two members.",
    }


def _summarize_edges(edges: list[str]) -> str:
    """Convert a sequence of graph edges into a human-friendly relationship label."""
    key = tuple(edges)
    exact_map = {
        ("spouse",): "Spouse",
        ("parent",): "Parent",
        ("child",): "Child",
        ("parent", "child"): "Sibling",
        ("parent", "parent"): "Grandparent",
        ("child", "child"): "Grandchild",
        ("parent", "parent", "parent"): "Great-Grandparent",
        ("child", "child", "child"): "Great-Grandchild",
        ("spouse", "parent"): "Parent-in-law",
        ("child", "spouse"): "Child-in-law",
        ("spouse", "parent", "child"): "Sibling-in-law",
        ("parent", "child", "spouse"): "Sibling-in-law",
        ("parent", "parent", "child"): "Aunt / Uncle",
        ("parent", "child", "child"): "Niece / Nephew",
        ("parent", "parent", "child", "child"): "First Cousin",
    }
    if key in exact_map:
        return exact_map[key]
    return f"Connected ({len(edges)} step{'s' if len(edges) != 1 else ''})"
