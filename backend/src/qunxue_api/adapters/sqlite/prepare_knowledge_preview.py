"""Prepare the packaged browse preview explicitly; never install a MATCH release."""

import argparse
import json
import re
from collections.abc import Sequence
from pathlib import Path

from alembic.script import ScriptDirectory
from alembic.util import CommandError
from sqlalchemy.exc import SQLAlchemyError

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.knowledge_catalog import (
    SqliteKnowledgeCatalog,
    knowledge_preview_content_hash,
)

# The operator runs this from the selected release's backend/src, not a wheel
# installed elsewhere. No environment or working-directory source override.
BACKEND_ROOT = Path(__file__).resolve().parents[4]
KNOWLEDGE_ROOT = BACKEND_ROOT.parent / "knowledge"


def _database_path(value: str) -> Path:
    path = Path(value)
    try:
        if path.is_absolute() and path.is_file() and path == path.resolve(strict=True):
            return path
    except OSError:
        pass
    raise argparse.ArgumentTypeError("expected a canonical, existing absolute SQLite file")


def _content_hash(value: str) -> str:
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", value):
        raise argparse.ArgumentTypeError("expected a sha256: content digest")
    return value


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Fingerprint or explicitly prepare the packaged browse-only knowledge preview.",
    )
    commands = parser.add_subparsers(dest="operation", required=True)
    commands.add_parser("fingerprint", help="Print the packaged preview content hash; open no DB.")
    prepare = commands.add_parser("prepare", help="Prepare in an explicitly named migrated DB.")
    prepare.add_argument("--database", required=True, type=_database_path)
    prepare.add_argument("--expected-content-hash", required=True, type=_content_hash)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = _parser()
    args = parser.parse_args(argv)
    try:
        if args.operation == "fingerprint":
            receipt = {"content_hash": knowledge_preview_content_hash(KNOWLEDGE_ROOT)}
        else:
            heads = frozenset(ScriptDirectory(str(BACKEND_ROOT / "migrations")).get_heads())
            # Do not create a DB even if the file disappears after argument validation.
            # The explicit driver form also avoids Database's create-parent convenience.
            database = Database(f"sqlite+pysqlite:///{args.database.as_uri()}?mode=rw&uri=true")
            try:
                catalog = SqliteKnowledgeCatalog(database, knowledge_root=KNOWLEDGE_ROOT)
                release = catalog.prepare_preview(
                    expected_content_hash=args.expected_content_hash,
                    expected_migration_heads=heads,
                )
            finally:
                database.engine.dispose()
            receipt = {
                "knowledge_release_id": release.knowledge_release_id,
                "level": release.level.value,
                "content_hash": release.content_hash,
                "migration_heads": sorted(heads),
            }
    except (OSError, ValueError, CommandError) as error:
        parser.error(str(error))
    except SQLAlchemyError:
        parser.error("target SQLite database is not usable or preview preparation rolled back")
    print(json.dumps(receipt, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
