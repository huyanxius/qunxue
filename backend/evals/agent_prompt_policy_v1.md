# Agent prompt/tool-policy gate v1 (offline)

The existing `retrieval_v1–v3.json` suite evaluates release-bound retrieval and its
`evaluate_retrieval.py` entry point needs actual providers. Neither is modified or run.
This separate gate exercises the existing Pydantic runner and prepare hooks
with only a **synthetic FunctionModel and fixture tool registry**. It does not
change R47a run receipts, prompts, tools, or API routes.

## Frozen inputs and rules

- `agent_prompt_policy_v1.json` pins one R47a tree and its two authored-recipe
  digests. Case IDs and groups are unique: three calibration cases, five
  held-out cases; no group is shared. The CLI selects exactly one split, test by
  default. A canonical fixture hash rejects changes to cases, expectations,
  budgets or ordering; object-key reformatting does not affect the pin.
- Each case must pass **all nine binary invariants**. They check that the real
  runner completes, required/forbidden tools are appropriately exposed, order
  is stable where declared, tool-free flows stay tool-free, authored instruction
  markers are present, recorded fixture tool calls and citations match the
  closed set, and the result shape/events match. No average can hide a failed case.
- Per-case ceilings are explicit in the pinned suite: one model callback unless
  using the public-read path (two), zero tool dispatches except that same path
  (one), up to 4,096–32,768 input-envelope bytes depending on the case. Envelope
  bytes sum the canonical synthetic observation of instructions and tool schemas
  in each callback; they are **not** provider wire bytes or token estimates.
  Each synthetic response supplies 31 input and 7 output tokens; the
  fixture-usage limit is 38 units per allowed call. There is no measured money,
  latency, or production token accounting in this gate.
- The golden stdout hashes describe the exact reference revision with the locked
  runtime. They verify replay reproducibility, not behavioral equivalence for
  future prompt candidates. Keep the test cases and thresholds fixed for this
  version; a future split revision needs separate review. The reports contain
  only case and group slugs, hashes, rule names, and counts, not prompt, evidence,
  user content, tool arguments, provider identifiers or raw exception messages.

## Offline invocation

From `backend`, use the **already installed locked** environment (no dependency
resolution) and isolated HOME. No production settings, provider secrets or
`.env` are needed. The CLI denies IPv4/IPv6 sockets and DNS. Local Unix
socketpairs used by asyncio are allowed.

```bash
scratch="$(mktemp -d)"
env -i PATH=/usr/bin:/bin HOME="$scratch" TMPDIR="$scratch" CI=true TZ=UTC \
  LANG=C.UTF-8 PYTHONDONTWRITEBYTECODE=1 PYTHONHASHSEED=17 PYTHONPATH="$PWD/src" \
  .venv/bin/python scripts/evaluate_agent_prompt_policy.py --split calibration
# Repeat separately with --split test.
```

## Change-triggered checks

The existing delivery workflow classifies the actual base-to-tested-commit diff
for pull requests and pushes. Any Agent source, backend dependency lock,
evaluator script, fixture or backend test change selects the backend job.
`make check-backend` runs the pytest module that invokes this CLI on both
frozen splits and enforces the thresholds. This uses the existing required
checks rather than a second workflow or a separate conditional skip in pytest.
Backend changes outside this policy can also run the gate.

For a standalone diff-driven invocation, run unconditionally unless a trusted
caller can provide the **complete** base-to-candidate changed-path inventory:
`--when-changed --paths-complete` with each repo-relative path passed as a
separate `--changed-file` argument. It runs on an authored marker change, any
watched backend source/lock/harness change (including unchanged hook names), or
when the caller cannot attest a complete inventory. An unavailable marker
blocks. An unchanged marker and complete irrelevant path list produce
`skipped_unchanged`, `passed: null`, not a quality pass. A known manifest change
must go through evaluation even if no watched path is present. The standalone
CLI emits a trigger reason; CI itself uses the broader backend classifier above.

The controls are opt-in. `--control known-bad` suppresses the read-only synthetic
public search via a prepare hook; `reordered` reverses the registered order;
`over-budget` drives one extra synthetic lookup. Each returns exit 1 from the
measured gate. Plain default replay returns 0, as does an explicit irrelevant
skip (inspect `status`). Fixture tampering/invalid arguments return 2. The
pytest cases also verify deterministic stdout under different hash seeds and
cosmetic JSON object-key order, unknown manifest blocking, and the socket fence.

The script does **not** test whether a deployed model follows the instructions,
choose real tool calls, or meet live price/latency/quality targets. The model
outputs are prescribed; an end-to-end live evaluation and its budgets remain
separate work.
