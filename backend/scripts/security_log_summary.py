"""Summarize content-free security JSON for an existing monitor; never send notifications."""

import argparse
import json
from collections import Counter
from pathlib import Path


def summarize(path):
    path = Path(path)
    if path.stat().st_size > 16 * 1024 * 1024:
        raise ValueError("security log sample exceeds budget")
    counts = Counter()
    samples = []
    malformed = 0
    with path.open(encoding="utf-8") as stream:
        for number, line in enumerate(stream):
            if number >= 100000 or len(line) > 4096:
                raise ValueError("security log sample exceeds budget")
            try:
                event = json.loads(line)
                status = event.get("status")
                if (event.get("event") != "http_rejection" or type(status) is not int
                        or not 400 <= status <= 599):
                    malformed += 1
                    continue
                category = ("server_error" if status >= 500 else
                            "capacity" if status in {408, 413, 429} else
                            "authorization" if status in {401, 403} else "client_error")
                counts[category] += 1
                if len(samples) < 5:
                    from uuid import UUID

                    value = str(UUID(event.get("request_id", "")))
                    samples.append(value)
            except (ValueError, TypeError, AttributeError):
                malformed += 1
    return {"counts": dict(counts), "request_ids": samples, "malformed_lines": malformed,
            "notification_sent": False}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("sample", type=Path, help="Private, bounded JSON-lines sample")
    args = parser.parse_args()
    try:
        result = summarize(args.sample)
    except (OSError, ValueError):
        print(json.dumps({"status": "sample_unavailable", "notification_sent": False}))
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
