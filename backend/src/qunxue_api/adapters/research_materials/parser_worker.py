"""Private subprocess entry point: fixed local input/output, JSON only."""

import json
import sys
from dataclasses import asdict
from pathlib import Path
from uuid import UUID


def main():
    if sys.platform == "linux":
        import resource

        resource.setrlimit(resource.RLIMIT_CPU, (10, 10))
        resource.setrlimit(resource.RLIMIT_AS, (768 * 1024 * 1024, 768 * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_FSIZE, (64 * 1024 * 1024, 64 * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    # -I ignores PYTHONPATH; use only this trusted installed source tree. No
    # bootstrap, Settings, .env, database or model client is loaded here.
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
    from qunxue_api.adapters.research_materials.parser import parse_material

    request = json.loads(sys.stdin.buffer.read(8193))
    try:
        with Path("input.bin").open("rb") as source:
            content = source.read(25 * 1024 * 1024 + 1)
        if len(content) > 25 * 1024 * 1024:
            raise ValueError("input too large")
        parsed = parse_material(
            filename=request["filename"], media_type=request["media_type"], content=content,
            material_id=UUID(request["material_id"]), parse_id=UUID(request["parse_id"]),
        )
        payload = asdict(parsed)
    except Exception:
        payload = {"error": "parse_failed"}
    output = json.dumps(payload, ensure_ascii=False, default=str).encode("utf-8")
    if len(output) > 64 * 1024 * 1024:
        output = b'{"error":"result_too_large"}'
    Path("result.json").write_bytes(output)


if __name__ == "__main__":
    main()
