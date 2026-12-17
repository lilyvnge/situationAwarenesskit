"""Apply ordered SQL migrations to the configured PostgreSQL database."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path

import psycopg


MIGRATIONS_DIR = Path(__file__).resolve().parents[2] / "infrastructure" / "db" / "init"
LOCK_ID = 7_214_083_319


def main() -> None:
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise RuntimeError("DATABASE_URL is required to run database migrations")

    migrations = sorted(MIGRATIONS_DIR.glob("*.sql"))
    if not migrations:
        raise RuntimeError(f"No SQL migrations found in {MIGRATIONS_DIR}")

    with psycopg.connect(database_url) as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_ID,))
            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS app_schema_migrations (
                    filename TEXT PRIMARY KEY,
                    checksum TEXT NOT NULL,
                    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """
            )

            for migration in migrations:
                sql = migration.read_text(encoding="utf-8")
                checksum = hashlib.sha256(sql.encode("utf-8")).hexdigest()
                cursor.execute(
                    "SELECT checksum FROM app_schema_migrations WHERE filename = %s",
                    (migration.name,),
                )
                applied = cursor.fetchone()

                if applied:
                    if applied[0] != checksum:
                        raise RuntimeError(
                            f"Applied migration {migration.name} has changed; "
                            "add a new migration instead of editing it"
                        )
                    print(f"Migration already applied: {migration.name}", flush=True)
                    continue

                print(f"Applying migration: {migration.name}", flush=True)
                cursor.execute(sql, prepare=False)
                cursor.execute(
                    "INSERT INTO app_schema_migrations (filename, checksum) VALUES (%s, %s)",
                    (migration.name, checksum),
                )

        connection.commit()

    print("Database migrations are current", flush=True)


if __name__ == "__main__":
    main()
