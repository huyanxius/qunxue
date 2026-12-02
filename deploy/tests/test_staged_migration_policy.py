"""Review declarations against the actual previous release inventory."""
from pathlib import Path
from shutil import copyfile
import sys
from tempfile import TemporaryDirectory
import unittest

DEPLOY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(DEPLOY))
import receiver

PREVIOUS = "versions/20261002_0463_durable_billing.py"
RECEIPT = "versions/20261129_0464_agent_theory_plan_confirmation_receipts.py"
NEXT = "versions/fixture_next_expand.py"
NEXT_SOURCE = '''from alembic import op
import sqlalchemy as sa

revision = "fixture_next_expand"
down_revision = "20261129_0464"

def upgrade():
    op.create_table("fixture_next", sa.Column("id", sa.Integer(), primary_key=True))
'''


def declared(*additions):
    return {
        "version": 1,
        "strategy": "expand-only",
        "rollback_compatible": True,
        "approved_additions": list(additions),
    }


class StagedMigrationPolicyTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        directory = Path(temporary.name)
        self.before = directory / "before"
        self.middle = directory / "middle"
        self.after = directory / "after"
        tracked = DEPLOY.parent / "backend/migrations"
        for stage in (self.before, self.middle, self.after):
            inventory = stage / "backend/migrations"
            (inventory / "versions").mkdir(parents=True)
            # The historical billing revision is unchanged from the previous release.
            copyfile(tracked / PREVIOUS, inventory / PREVIOUS)
            if stage != self.before:
                copyfile(tracked / RECEIPT, inventory / RECEIPT)
            if stage == self.after:
                (inventory / NEXT).write_text(NEXT_SOURCE, encoding="utf-8")

    def test_accepts_staged_or_combined_transition_only_with_the_exact_reviewed_set(self):
        for previous, release, files in (
            (self.before, self.middle, (RECEIPT,)),
            (self.middle, self.after, (NEXT,)),
            (self.before, self.after, (RECEIPT, NEXT)),
            (self.after, self.after, ()),
        ):
            with self.subTest(previous=previous.name, release=release.name):
                self.assertSetEqual(
                    receiver.migration_changes(previous, release, declared(*files)), set(files),
                )

    def test_rejects_a_declaration_reused_from_a_different_previous_release(self):
        for previous, release, files in (
            (self.before, self.after, (NEXT,)),
            (self.before, self.after, (RECEIPT,)),
            (self.before, self.after, ()),
            (self.middle, self.after, (RECEIPT, NEXT)),
            (self.after, self.after, (NEXT,)),
            (self.before, self.middle, (RECEIPT, NEXT)),
        ):
            with self.subTest(previous=previous.name, release=release.name, files=files):
                with self.assertRaisesRegex(RuntimeError, "exact reviewed"):
                    receiver.migration_changes(previous, release, declared(*files))
