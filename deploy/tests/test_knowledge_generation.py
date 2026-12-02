"""Public CLI contract checks for a detached knowledge snapshot."""

from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
import unittest
from contextlib import closing
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

CLI = Path(__file__).resolve().parents[1] / "check_knowledge_generation.py"


class KnowledgeGenerationTests(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.snapshot = self.root / "offline"
        self.snapshot.mkdir()
        self.addCleanup(self._unfreeze)
        self.primary = self.snapshot / "primary.sqlite3"
        self.plan = {
            "schema": "qx-r37-offline-inventory/v1",
            "heads": ["20261129_0464"],
            "primary": self.primary.name,
            "active": self.generation("b"),
            "retained": self.generation("a"),
        }
        with closing(sqlite3.connect(self.primary)) as primary, primary:
            primary.executescript("""
                CREATE TABLE alembic_version(version_num TEXT PRIMARY KEY);
                INSERT INTO alembic_version VALUES('20261129_0464');
                CREATE TABLE knowledge_releases(
                    knowledge_release_id TEXT PRIMARY KEY,
                    level TEXT NOT NULL, content_hash TEXT NOT NULL,
                    build_config_version TEXT NOT NULL, manifest TEXT NOT NULL,
                    is_current INTEGER NOT NULL
                );
                CREATE TABLE business(id INTEGER PRIMARY KEY, value INTEGER);
                INSERT INTO business VALUES(1,0);
            """)
            for label in ("active", "retained"):
                gen = self.plan[label]
                for level in ("preview", "final"):
                    pin = gen[level]
                    ancestry = {
                        "final": [
                            ["base_release", gen["preview"]["digest"]],
                            ["review_bundle", gen["final"]["digest"]],
                            ["review_schema", gen["review_schema"]],
                        ],
                        "preview": [],
                    }
                    primary.execute(
                        "INSERT INTO knowledge_releases VALUES(?,?,?,?,?,?)",
                        (
                            pin["id"],
                            level,
                            pin["digest"],
                            pin["config"],
                            json.dumps({"artifact_hashes": ancestry[level]}),
                            label == "active",
                        ),
                    )

    def generation(self, mark):
        final = f"knowledge-final-{mark}"
        preview = f"knowledge-preview-{mark}"
        ident = f"index-{mark}"
        digest = lambda text: "sha256:" + sha256(text.encode()).hexdigest()
        model, schema = "fixture/embedding", "fixture-v2"
        path = self.snapshot / f"index-{mark}.sqlite3"
        with closing(sqlite3.connect(path)) as index, index:
            index.executescript("""
                CREATE TABLE retrieval_indexes(
                    retrieval_index_id TEXT PRIMARY KEY, knowledge_release_id TEXT,
                    release_content_hash TEXT, embedding_model TEXT, chunk_schema_version TEXT,
                    vector_dimension INTEGER, point_count INTEGER, manifest_content_hash TEXT,
                    status TEXT
                );
                CREATE TABLE retrieval_points(retrieval_index_id TEXT, chunk_id TEXT);
            """)
            index.execute(
                "INSERT INTO retrieval_indexes VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    ident,
                    final,
                    digest(final),
                    model,
                    schema,
                    2,
                    1,
                    digest(ident),
                    "ready",
                ),
            )
            index.execute("INSERT INTO retrieval_points VALUES(?,?)", (ident, "chunk"))
        review = "pre-reviewed-theory-release/v1"
        return {
            "revision": mark * 40,
            "mode": "base",
            "preview": {
                "id": preview,
                "digest": digest(preview),
                "config": "fixture-preview-v1",
            },
            "final": {"id": final, "digest": digest(final), "config": review},
            "review_schema": review,
            "index": {
                "file": path.name,
                "sha256": sha256(path.read_bytes()).hexdigest(),
                "size": path.stat().st_size,
                "id": ident,
                "model": model,
                "chunk_schema": schema,
                "dimension": 2,
                "points": 1,
                "manifest_digest": digest(ident),
            },
        }

    def _unfreeze(self):
        self.snapshot.chmod(0o755)
        for item in self.snapshot.iterdir():
            item.chmod(0o644)

    def edit(self, sql, values=()):
        with closing(sqlite3.connect(self.primary)) as connection, connection:
            connection.execute(sql, values)

    def invoke(self, reason=None, *, wrong_authority=False):
        self._unfreeze()
        for item in self.snapshot.iterdir():
            item.chmod(0o444)
        self.snapshot.chmod(0o555)
        plan_file = self.root / "expected.json"
        plan_file.write_text(json.dumps(self.plan), encoding="utf-8")
        trusted = (
            ("0" * 64)
            if wrong_authority
            else sha256(plan_file.read_bytes()).hexdigest()
        )

        def file_bytes():
            return {p.name: p.read_bytes() for p in self.snapshot.iterdir()}

        before = file_bytes()
        completed = subprocess.run(
            [
                sys.executable,
                str(CLI),
                "--snapshot",
                str(self.snapshot),
                "--expected",
                str(plan_file),
                "--expected-sha256",
                trusted,
            ],
            capture_output=True,
            check=False,
            timeout=10,
        )
        self.assertEqual(before, file_bytes())
        self.assertEqual(completed.stderr, b"")
        self.assertEqual(completed.returncode, 0 if reason is None else 2)
        report = json.loads(completed.stdout)
        self.assertEqual(report["scope"], "offline-evidence-only")
        self.assertIs(report["runtime_identity_verified"], False)
        self.assertIs(report["authorizes_release"], False)
        self.assertEqual(
            report["status"], "snapshot-matches" if reason is None else "refused"
        )
        self.assertEqual(report.get("reason"), reason)
        self._unfreeze()
        return completed.stdout

    def test_same_receipt_after_business_commit(self):
        accepted = self.invoke()
        self.edit("UPDATE business SET value=value+1 WHERE id=1")
        self.assertEqual(self.invoke(), accepted)

    def test_inactive_or_wrong_ancestry_is_not_a_rollback_target(self):
        self.edit(
            "UPDATE knowledge_releases SET manifest='{}' WHERE knowledge_release_id='knowledge-final-a'"
        )
        self.invoke("retained-final-ancestry")
        self.edit(
            "DELETE FROM knowledge_releases WHERE knowledge_release_id='knowledge-final-a'"
        )
        self.invoke("retained-final-missing")

    def test_stock_like_preview_final_mix_is_rejected(self):
        self.edit(
            "UPDATE knowledge_releases SET is_current=(knowledge_release_id='knowledge-preview-a') WHERE level='preview'"
        )
        self.invoke("current-pair-not-active")

    def test_cold_database_is_not_created(self):
        self.primary.unlink()
        self.invoke("primary-missing")
        self.assertFalse(self.primary.exists())

    def test_checks_file_digest_and_actual_ready_index_choice(self):
        saved = self.plan["retained"]["index"]["sha256"]
        self.plan["retained"]["index"]["sha256"] = "0" * 64
        self.invoke("retained-index-digest")
        self.plan["retained"]["index"]["sha256"] = saved
        self.plan["retained"]["index"]["id"] += "-not-selected"
        self.invoke("retained-index-selection")

    def test_expectation_is_independently_pinned(self):
        self.invoke("plan-hash", wrong_authority=True)

    def test_never_uses_snapshots_with_sidecars_or_wal_headers(self):
        sidecar = self.snapshot / "index-a.sqlite3-wal"
        sidecar.touch()
        self.invoke("retained-index-sidecar")
        sidecar.unlink()
        with closing(sqlite3.connect(self.primary)) as connection:
            self.assertEqual(
                connection.execute("PRAGMA journal_mode=WAL").fetchone(), ("wal",)
            )
        self.assertFalse((self.snapshot / "primary.sqlite3-wal").exists())
        self.invoke("primary-wal-format")


if __name__ == "__main__":
    unittest.main()
