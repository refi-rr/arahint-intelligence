#!/usr/bin/env python3
"""
Idempotent SQLite -> PostgreSQL migrator for Arahint Intelligence.
Copies all 24 application tables from /app/data/opendeck.db into PostgreSQL
with ON CONFLICT DO NOTHING so production data can be migrated safely without downtime.

Usage:
  DATABASE_URL="postgres://arahint:secret@127.0.0.1:5432/arahint" \
  python3 backend-rs/scripts/migrate_sqlite_to_postgres.py --sqlite /app/data/opendeck.db
"""

import argparse
import os
import sqlite3
import subprocess
import sys

# Ordered to satisfy foreign key constraints
TABLES = [
    ("tenants", set()),
    ("users", set()),
    ("personal_access_tokens", set()),
    ("app_settings", set()),
    ("providers", {"enabled", "is_system"}),
    ("model_profiles", {"enabled"}),
    ("knowledge_collections", set()),
    ("knowledge_documents", set()),
    ("document_chunks", set()),
    ("tools", {"enabled"}),
    ("skills", {"enabled", "is_builtin"}),
    ("functions", {"is_global", "enabled"}),
    ("chats", {"pinned"}),
    ("chat_messages", set()),
    ("chat_jobs", set()),
    ("guardrail_rules", {"enabled", "is_builtin"}),
    ("pii_rules", {"enabled", "is_builtin"}),
    ("token_limits", {"enabled"}),
    ("usage_logs", set()),
    ("data_sources", {"enabled"}),
    ("workflows", set()),
    ("workflow_executions", set()),
    ("audit_logs", set()),
]


def sql_literal(val, is_bool: bool) -> str:
    if val is None:
        return "NULL"
    if is_bool:
        return "TRUE" if bool(val) else "FALSE"
    if isinstance(val, (int, float)):
        return str(val)
    text = str(val).replace("'", "''")
    return f"'{text}'"


def export_table_sql(conn: sqlite3.Connection, table: str, bool_cols: set) -> tuple[int, list[str]]:
    cur = conn.cursor()
    cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name=?", (table,))
    if not cur.fetchone():
        return 0, []

    cur.execute(f'PRAGMA table_info("{table}")')
    cols = [row[1] for row in cur.fetchall()]
    if not cols:
        return 0, []

    cur.execute(f'SELECT * FROM "{table}"')
    rows = cur.fetchall()
    if not rows:
        return 0, []

    col_list = ", ".join(f'"{c}"' for c in cols)
    stmts = []
    for row in rows:
        vals = ", ".join(sql_literal(v, cols[i] in bool_cols) for i, v in enumerate(row))
        stmts.append(f'INSERT INTO "{table}" ({col_list}) VALUES ({vals}) ON CONFLICT DO NOTHING;')
    return len(rows), stmts


def main() -> int:
    parser = argparse.ArgumentParser(description="Migrate Arahint SQLite DB to PostgreSQL")
    parser.add_argument("--sqlite", required=True, help="Path to source SQLite database file")
    parser.add_argument("--pg-url", default=os.environ.get("DATABASE_URL", ""), help="PostgreSQL connection URI")
    parser.add_argument("--dry-run", action="store_true", help="Print SQL to stdout instead of executing via psql")
    args = parser.parse_args()

    if not os.path.exists(args.sqlite):
        print(f"[ERROR] SQLite file not found: {args.sqlite}", file=sys.stderr)
        return 1

    conn = sqlite3.connect(f"file:{args.sqlite}?mode=ro", uri=True)
    all_sql = ["BEGIN;"]
    total_rows = 0

    try:
        for table, bool_cols in TABLES:
            count, stmts = export_table_sql(conn, table, bool_cols)
            if count > 0:
                all_sql.append(f"-- Table: {table} ({count} rows)")
                all_sql.extend(stmts)
                total_rows += count
                print(f"[INFO] Prepared {count:>6} rows from {table}", file=sys.stderr)
    finally:
        conn.close()

    all_sql.append("COMMIT;")
    payload = "\n".join(all_sql) + "\n"

    if args.dry_run:
        sys.stdout.write(payload)
        return 0

    if not args.pg_url:
        print("[ERROR] Provide --pg-url or set DATABASE_URL environment variable.", file=sys.stderr)
        return 1

    print(f"[INFO] Executing migration ({total_rows} total rows) into PostgreSQL...", file=sys.stderr)
    proc = subprocess.run(
        ["psql", args.pg_url, "-v", "ON_ERROR_STOP=1", "-q"],
        input=payload,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        print("[ERROR] psql migration failed.", file=sys.stderr)
        return proc.returncode

    print(f"[OK] Migrated {total_rows} rows cleanly to PostgreSQL.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
