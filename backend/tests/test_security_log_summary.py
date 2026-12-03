import importlib.util
import json
from pathlib import Path
from uuid import uuid4


def test_summary_drops_unrecognized_private_fields_and_bounds_output(tmp_path):
    path = Path(__file__).parents[1] / "scripts/security_log_summary.py"
    spec = importlib.util.spec_from_file_location("security_log_summary", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    sample = tmp_path / "synthetic.jsonl"
    row = {"event": "http_rejection", "status": 429, "request_id": str(uuid4()),
           "body": "private-canary", "route": "private-canary", "key": "private-canary"}
    sample.write_text("\n".join([json.dumps(row)] * 20 + ["bad-json"]), encoding="utf-8")
    result = module.summarize(sample)
    assert result["counts"] == {"capacity": 20}
    assert len(result["request_ids"]) == 5 and result["malformed_lines"] == 1
    assert "private-canary" not in str(result) and not result["notification_sent"]
