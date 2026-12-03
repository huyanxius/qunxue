from datetime import UTC, datetime, timedelta

from sqlalchemy import text

from qunxue_api.adapters.sqlite.account_management_repository import SqliteAccountRepository
from qunxue_api.modules.account_management import AccountManagementService


def test_submission_budget_is_durable_and_recovers_after_window(plain_client):
    app = plain_client.app
    now = datetime(2026, 12, 3, tzinfo=UTC)

    def reserve(at):
        with app.state.database.session() as session:
            service = AccountManagementService(SqliteAccountRepository(session), None)
            service._clock = lambda: at
            return service.reserve_public_request(email="synthetic@example.invalid",
                client_key="synthetic-client", scope="registration-submit")

    assert all(reserve(now) for _ in range(10))
    assert not reserve(now)
    assert reserve(now + timedelta(hours=1))
    with app.state.database.engine.connect() as connection:
        keys = connection.execute(text("SELECT scope_key FROM password_reset_rate_limits")).all()
    assert "synthetic@example.invalid" not in str(keys)
