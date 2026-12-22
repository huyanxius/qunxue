# Frozen deep sent-request gate (offline)

The [v1 general policy gate](agent_prompt_policy_v1.md) remains unchanged. Its
frozen splits do not send a deep investigation, review, or continuation. The
existing phase tests cover request ceilings, interruption, and authored receipt
binding separately. This small additive suite evaluates one joined path through
the real runner and OpenAI SDK, without an outbound model or database.

Calibration: one successful synthetic catalogue lookup and a short reviewed
answer. Held-out: a different scenario with a successful lookup, a missing
entry during review, a truncated report and a continuation. The latter must
carry the original investigation and its closed citation, the failed read
and the already visible report. No investigation text may be streamed, no
unrelated tool is allowed to run, and tool calls and requests have hard gates.
Opt-in controls change the sent review instruction after capturing its
manifest, drop the previous report from continuation serialization, or induce
an extra read. A fourth adds synthetic request padding without extra requests.
All fail even though the recorded manifest is unchanged.

The fixture was authored for this repository, with no provider result, real
user content, copied dataset, or externally licensed text. Its canonical hash
covers both disjoint groups, the current reviewed recipe and individual stage
digests, all exact scripted responses, and per-case ceilings. Keep these old
cases fixed. An unrelated authored-recipe change still runs this gate; only
missing recipe metadata blocks before replay. Changing an actual deep-stage
fragment requires a reviewed revision of this deep contract without tuning
the existing held-out case.

From `backend` with the locked interpreter already installed:

```sh
PYTHONPATH=src .venv/bin/python scripts/evaluate_agent_deep_sent_request.py --split calibration
PYTHONPATH=src .venv/bin/python scripts/evaluate_agent_deep_sent_request.py --split test
```

The existing delivery classifier selects the full backend checks for changes
under `backend/evals/`, `backend/scripts/`, `backend/tests/`, and application
code or dependency locks. The collected pytest runs the gate on both splits
inside that existing job; there is no workflow edit or conditional pytest skip.

Only synthetic case slugs, counts, recipe/checksum and rule statuses are printed.
Byte counts are actual synthetic SDK HTTP request lengths; fixture tokens
are scripted usage, not measured model cost. The byte ceilings use 17,000
bytes per permitted callback, rounded up from 13,700 in calibration with
about 24% headroom. This makes the split ceilings 51,000 and 85,000. The SDK is pinned to a local
mock transport and the CLI blocks IP sockets/DNS. Neither model quality nor
provider price, latency, or live deployment is inferred.
