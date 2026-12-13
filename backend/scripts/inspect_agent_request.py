"""Reconcile one server-assigned Agent X-Request-ID in an offline SQLite snapshot.

From backend: python -m scripts.inspect_agent_request --snapshot COPY --request-id UUID
Only use a complete, private, quiescent SQLite backup, never an application path.
The single revision must be present in this checkout, 0464 or newer.
Exit 0 reconciles recorded attempts and posted credits, not procurement invoices.
Exit 2 means the snapshot could not prove the link. A replay or a pre-dispatch
rejection can legitimately have no attempts: look up the original request ID.

"requested" marks only the chosen HTTP request within a retried/resumed run.
Amounts are run-wide, not per-request. Account-wide rounding can make refunds
differ from historical debits. Account net includes durable metered operations
only, not top-ups, other spend or exempt runs. Unknown usage is never priced at 0.
"""

import argparse
import json
import re
import sqlite3
from collections import defaultdict
from contextlib import closing
from datetime import datetime
from fractions import Fraction
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid5

from qunxue_api.modules.billing import PICO_USD, PriceBook, Tariff


class Unresolved(Exception):
    """Only constant reason codes cross the CLI boundary."""


def _check(ok: object, reason: str) -> None:
    if not ok:
        raise Unresolved(reason)


def _one(rows: sqlite3.Cursor, reason: str) -> sqlite3.Row:
    values = rows.fetchmany(2)
    _check(len(values) == 1, reason)
    return values[0]


def _exact(value: str) -> Fraction:
    _check(
        isinstance(value, str) and len(value) < 100
        and re.fullmatch(r"[0-9]+(?:/[1-9][0-9]*)?", value),
        "invalid_credit",
    )
    return Fraction(value)


# No raw_usage_json, prompts, fingerprints or embedded lease tokens.
_PRICE_FIELDS = (
    "version", "credits_per_usd", "points_per_cny", "retail_rate_ppm",
    "fx_cny_per_usd_micro", "fx_snapshot_id", "fx_as_of", "fx_source",
    "deepseek_time_basis", "calendar_version", "reference_band", "dispatch_at",
)
_PRICES = ", ".join(
    f"json_extract(price_json, '$.{name}') AS {name}"
    for name in (*_PRICE_FIELDS, "aliases", "tariffs")
)


def _book(row: sqlite3.Row) -> PriceBook:
    tariffs = json.loads(row["tariffs"])
    for rates in tariffs.values():
        if rates.get("reservation_rates") is not None:
            rates["reservation_rates"] = tuple(rates["reservation_rates"])
    return PriceBook(
        **{name: row[name] for name in _PRICE_FIELDS},
        aliases=json.loads(row["aliases"]),
        tariffs={k: Tariff(**v) for k, v in tariffs.items()},
    )


def _reference_cost(model: sqlite3.Row, charge: sqlite3.Row, policy: PriceBook) -> int | None:
    ok = model["success"]
    name = model["model"]
    _check(
        ok in (0, 1) and model["selected"] == ok and model["failed"] != ok
        and model["fallback"] in (0, 1) and charge["requested_model"] == name
        and all(
            model[k] is None or model[k] == charge[k] for k in ("input_tokens", "output_tokens")
        )
        and charge["billable"] in (0, 1) and charge["billable"] <= ok
        and charge["outcome"] == ("success" if ok else "error"),
        "attempt_mismatch",
    )
    book = _book(charge)
    if book.dispatch_at:
        dispatched = datetime.fromisoformat(book.dispatch_at)
        _check(dispatched.utcoffset() is not None, "invalid_dispatch")
        policy = policy.lock_dispatch(name, dispatched)
    _check(book == policy, "policy_mismatch")
    _check(
        book.maximum_cost(name, charge["input_limit"], charge["output_limit"])
        == charge["reserved_cost_pico"], "reservation_mismatch",
    )
    cost = charge["reference_cost_pico"]
    if charge["usage_state"] == "unknown":
        _check(not ok and cost is None and charge["reserved_cost_pico"] > 0, "unknown_usage")
        return None
    _check(charge["usage_state"] == "known" and type(cost) is int, "unpriced_attempt")
    returned = charge["returned_model"]
    _check(
        bool(returned) and charge["returned_service_tier"] in (None, "default", "standard")
        and book.aliases.get(returned, returned) == book.aliases.get(name, name),
        "tariff_mismatch",
    )
    _check(
        charge["input_tokens"] <= charge["input_limit"]
        and charge["output_tokens"] <= charge["output_limit"], "overrun",
    )
    expected = book.cost_pico_usd(
        returned, charge["input_tokens"], charge["output_tokens"],
        charge["cache_read_tokens"] or 0, charge["cache_write_tokens"] or 0,
    )
    _check(cost == expected and cost <= charge["reserved_cost_pico"], "price_mismatch")
    return cost


def _attempts(db: sqlite3.Connection, run: str, request: str, policy: PriceBook) -> list[dict]:
    # Attempt UUIDs in the two ledgers are independent. Joining by route alone
    # multiplies fallback rows. Never disambiguate by time, row order or price.
    charges = {}
    for charge in db.execute(
        f"""SELECT route_id, endpoint_id, requested_model, returned_model, returned_service_tier,
            outcome, usage_state, billable, input_tokens, output_tokens, input_limit,
            output_limit, cache_read_tokens,
            cache_write_tokens, reference_cost_pico, reserved_cost_pico, {_PRICES}
            FROM billing_attempts WHERE run_id=?""", (run,)
    ):
        key = charge["route_id"], charge["endpoint_id"]
        _check(key not in charges, "ambiguous_attempt")
        charges[key] = charge

    items = []
    routes = {}
    requests = set()
    traces = set()
    seen = set()
    for model in db.execute(
        """SELECT request_id, trace_id, route_id, endpoint_id, model, attempt_number,
                  success, selected, fallback, input_tokens, output_tokens,
                  failure_code IS NOT NULL AS failed,
                  CASE WHEN failure_code IS NULL THEN NULL
                       WHEN failure_code='model_rate_limited' THEN 'model_rate_limited'
                       WHEN failure_code='model_timeout' THEN 'model_timeout'
                       WHEN failure_code='model_unavailable' THEN 'model_unavailable'
                       ELSE 'other' END AS failure
           FROM model_route_attempts WHERE agent_run_id=? ORDER BY rowid""", (run,)
    ):
        rid, trace, route, endpoint, _, n = model[:6]
        _check(all(str(UUID(v)) == v for v in (rid, trace, route)) and endpoint, "invalid_link")
        key = (route, endpoint)
        _check(key not in seen, "ambiguous_attempt")
        seen.add(key)
        _check(key in charges, "missing_receipt")
        charge = charges.pop(key)
        if route not in routes:
            _check(trace not in traces, "ambiguous_trace")
            requests.add(rid)
            traces.add(trace)
            routes[route] = (rid, trace, len(routes) + 1, 0, False)
        first_id, first_trace, ordinal, previous, closed = routes[route]
        _check((first_id, first_trace) == (rid, trace), "inconsistent_trace")
        # A gap may be a pre-HTTP budget refusal or a lost attempt; don't guess.
        _check(not closed and type(n) is int and n == previous + 1, "invalid_route_order")
        routes[route] = (rid, trace, ordinal, n, bool(model["success"]))
        items.append({
            "requested": rid == request, "route": ordinal, "number": n,
            "fallback": bool(model["fallback"]), "success": bool(model["success"]),
            "failure": model["failure"], "billable": bool(charge["billable"]),
            "reference_pico_usd": _reference_cost(model, charge, policy),
        })
    _check(request in requests and not requests & traces, "invalid_link")
    _check(not charges, "missing_model_attempt")
    return items


def _account(db: sqlite3.Connection, user: str, run: str) -> dict:
    # Replay exact account-wide carry in posting order. A later failed retry may
    # change 'refunded' to 'error'; only the original ledger proves the refund.
    targets = {}
    expected = {}
    originally_debited = set()
    for op, original, current, charged in db.execute(
        """SELECT run_id, original_credit_pico, credit_pico, charged_points
           FROM billing_operations WHERE user_id=? AND exempt=0""", (user,)
    ):
        first, final = _exact(original), _exact(current)
        _check(type(charged) is int and charged >= 0, "invalid_credit")
        if first:
            originally_debited.add(op)
        targets[op] = (op, first, "priced-attempts")
        targets[str(uuid5(NAMESPACE_URL, f"billing-stage:{op}:{final}"))] = (
            op, final, "priced-attempts"
        )
        targets[str(uuid5(NAMESPACE_URL, "billing-refund:" + op))] = (
            op, Fraction(0), "billing-refund"
        )
        expected[op] = (final, charged)

    running = defaultdict(Fraction)
    posted = defaultdict(int)
    total = Fraction(0)
    balance = debit = refund = 0
    has_entries = False
    for entry, link, kind, points, after, model in db.execute(
        """SELECT entry_id, run_id, kind, points, balance_after, model
           FROM credit_ledger WHERE user_id=? ORDER BY rowid""", (user,)
    ):
        has_entries = True
        _check(type(points) is int and type(after) is int, "invalid_credit")
        balance += points
        _check(balance == after and balance >= 0, "ledger_balance_mismatch")
        if model not in ("priced-attempts", "billing-refund"):
            _check(entry not in targets and link not in targets, "ledger_kind_mismatch")
            continue
        _check(kind == "usage" and link == entry and entry in targets, "unlinked_posting")
        op, value, label = targets.pop(entry)
        _check(model == label, "ledger_kind_mismatch")
        rolled_back = label == "billing-refund"
        _check((entry == op) == (op not in running), "invalid_stage")
        _check(value != running[op] and (value < running[op]) == rolled_back, "invalid_stage")
        updated = total - running[op] + value
        _check(points == total // PICO_USD - updated // PICO_USD, "posting_mismatch")
        running[op], total = value, updated
        posted[op] = 0 if rolled_back else posted[op] - points
        if op == run:
            if rolled_back:
                refund += points
            else:
                debit -= points

    _check(originally_debited <= running.keys(), "missing_posting")
    _check(all((running.get(k, 0), posted.get(k, 0)) == v for k, v in expected.items()),
           "missing_posting")
    accounts = db.execute(
        "SELECT balance FROM credit_accounts WHERE user_id=?", (user,)
    ).fetchmany(2)
    # An exempt-only principal need not have a wallet. Never waive a missing
    # balance if an ordinary operation or any ledger entry exists.
    if accounts or expected or has_entries:
        _check(len(accounts) == 1, "missing_account")
        _check(balance == accounts[0][0], "account_balance_mismatch")
    saved = db.execute("SELECT total_credit_pico FROM billing_precision WHERE user_id=?", (user,))
    values = saved.fetchmany(2)
    _check((not values and not running) or
           (len(values) == 1 and _exact(values[0][0]) == total), "precision_mismatch")
    return {"run_debits": debit, "run_refunds": refund, "run_net_points": debit - refund,
            "account_net_points": total // PICO_USD}


def _inspect(db: sqlite3.Connection, request: str) -> dict:
    # PRAGMA table_list initializes unrelated FTS modules, including user material.
    # Positive roots exclude both views and virtual tables without opening them.
    tables = {r[0] for r in db.execute(
        "SELECT name FROM main.sqlite_schema WHERE type='table' AND rootpage>0"
    )}
    _check({"agent_runs", "agent_conversations", "model_route_attempts",
            "billing_attempts", "billing_operations",
            "credit_accounts", "credit_ledger", "billing_precision", "alembic_version"} <= tables,
           "missing_table")
    versions = db.execute("SELECT version_num FROM alembic_version")
    revision = _one(versions, "unsupported_schema")[0]
    # Unrelated, additive migrations need not change the metering contract.
    # Check the local revision names without importing any migration code.
    catalog = Path(__file__).resolve().parents[1] / "migrations" / "versions"
    _check(
        re.fullmatch(r"[0-9]{8}_[0-9]{4}", revision) and revision >= "20261129_0464"
        and any(catalog.glob(f"{revision}_*.py")), "unsupported_schema",
    )
    matches = db.execute(
        "SELECT DISTINCT agent_run_id FROM model_route_attempts WHERE request_id=?", (request,)
    ).fetchmany(2)
    _check(len(matches) < 2, "ambiguous_request")
    _check(matches and matches[0][0], "request_unlinked")
    run = matches[0][0]
    agent = _one(db.execute(
        """SELECT a.user_id, a.status, c.user_id AS owner FROM agent_runs a
           JOIN agent_conversations c ON c.conversation_id=a.conversation_id
           WHERE a.run_id=?""", (run,)
    ), "missing_run")
    op = _one(db.execute(
        f"""SELECT user_id, status, hold_points, exempt, credit_pico, charged_points, {_PRICES}
            FROM billing_operations WHERE run_id=?""", (run,)
    ), "missing_operation")
    _check(agent["owner"] == agent["user_id"] == op["user_id"], "owner_mismatch")
    allowed = {
        "completed": {"success"}, "awaiting_plan_confirmation": {"paused"},
        "failed": {"error", "refunded"}, "cancelled": {"cancelled", "refunded"},
    }
    _check(op["hold_points"] == 0 and op["status"] in allowed.get(agent["status"], ()),
           "unsettled_operation")
    policy = _book(op)
    attempts = _attempts(db, run, request, policy)
    delivered = op["status"] in ("success", "paused")
    _check(delivered == any(item["billable"] for item in attempts), "billable_mismatch")
    cost = sum(item["reference_pico_usd"] for item in attempts if item["billable"])
    exact = policy.credit_numerator(cost)
    _check(_exact(op["credit_pico"]) == exact, "credit_mismatch")
    _check(
        type(op["charged_points"]) is int and op["exempt"] in (0, 1)
        and (not op["exempt"] or op["charged_points"] == 0), "invalid_exemption",
    )
    return {
        "status": "reconciled", "run_status": agent["status"], "operation": op["status"],
        "request_attempts": sum(item["requested"] for item in attempts),
        "run_attempts": attempts, "unknown_usage": sum(
            item["reference_pico_usd"] is None for item in attempts
        ),
        "operation_credit_pico": str(exact),
        "exempt": bool(op["exempt"]), "operation_charged_points": op["charged_points"],
        "points": _account(db, op["user_id"], run),
    }


def _stamp(path: Path) -> tuple:
    _check(path.is_file() and not path.is_symlink(), "invalid_snapshot")
    for suffix in ("-wal", "-shm", "-journal"):
        _check(not path.with_name(path.name + suffix).exists(), "active_snapshot")
    state = path.stat()
    return state.st_dev, state.st_ino, state.st_size, state.st_mtime_ns


def inspect_snapshot(snapshot: Path, request_id: str) -> dict:
    """No implicit application settings, live database, or externally supplied SQL."""
    try:
        request = str(UUID(request_id))
    except (ValueError, AttributeError, TypeError):
        return {"status": "unresolved", "reason": "invalid_request_id"}
    try:
        stamp = _stamp(snapshot)
        uri = snapshot.absolute().as_uri() + "?mode=ro&immutable=1"
        with closing(sqlite3.connect(uri, uri=True)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA query_only=ON")
            db.execute("PRAGMA trusted_schema=OFF")
            result = _inspect(db, request)
        _check(stamp == _stamp(snapshot), "changed_snapshot")
        return result
    except Unresolved as error:
        return {"status": "unresolved", "reason": str(error)}
    except (sqlite3.Error, OSError, ValueError, KeyError, TypeError, ArithmeticError,
            AttributeError, RecursionError):
        return {"status": "unresolved", "reason": "invalid_snapshot"}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--request-id", required=True)
    args = parser.parse_args(argv)
    result = inspect_snapshot(args.snapshot, args.request_id)
    print(json.dumps(result, sort_keys=True))
    return 0 if result["status"] == "reconciled" else 2


if __name__ == "__main__":
    raise SystemExit(main())
