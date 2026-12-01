import json
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from pathlib import Path
from uuid import uuid4

import pytest
from test_agent_memory import register
from test_research_material_parsing import _docx_bytes, _one_page_pdf_bytes
from test_shared_knowledge_api import create_library, mutation
from test_shared_knowledge_pptx import pptx_fixture

from qunxue_api.adapters.research_materials import bounded_parser
from qunxue_api.adapters.research_materials.bounded_parser import BoundedCourseParser
from qunxue_api.modules.research_materials import MaterialParseError


def parse(parser, *, filename="notes.txt", content=b"hello"):
    return parser(
        filename=filename, media_type=None, content=content,
        material_id=uuid4(), parse_id=uuid4(),
    )


@pytest.mark.parametrize("filename,content", [
    ("notes.txt", "社会学研究".encode()),
    ("notes.md", "# 社会学\n\n研究方法".encode()),
    ("notes.docx", _docx_bytes()),
    ("notes.pptx", pptx_fixture()),
    ("notes.pdf", _one_page_pdf_bytes()),
])
def test_real_worker_preserves_parser_output(filename, content):
    from qunxue_api.adapters.research_materials.parser import parse_material

    material_id, parse_id = uuid4(), uuid4()
    values = dict(filename=filename, media_type=None, content=content,
                  material_id=material_id, parse_id=parse_id)
    assert BoundedCourseParser()(**values) == parse_material(**values)


def worker_script(tmp_path, monkeypatch, code):
    path = tmp_path / "controlled_worker.py"
    path.write_text(code, encoding="utf-8")
    monkeypatch.setattr(bounded_parser, "_WORKER_PATH", path)


def test_timeout_kills_worker_cleans_temp_and_releases_slot(tmp_path, monkeypatch):
    processes, directories = [], []
    popen = subprocess.Popen

    def record(*args, **kwargs):
        directories.append(Path(kwargs["cwd"]))
        process = popen(*args, **kwargs)
        processes.append(process)
        return process

    worker_script(tmp_path, monkeypatch, "import time\ntime.sleep(60)\n")
    monkeypatch.setattr(bounded_parser.subprocess, "Popen", record)
    parser = BoundedCourseParser(timeout_seconds=0.15, max_concurrency=1)
    with pytest.raises(MaterialParseError, match="parser_timeout"):
        parse(parser)
    assert processes[0].poll() is not None
    assert not directories[0].exists()
    worker_script(tmp_path, monkeypatch, "raise SystemExit(3)\n")
    with pytest.raises(MaterialParseError, match="parser_failed"):
        parse(parser)
    assert len(processes) == 2 and not directories[1].exists()


@pytest.mark.parametrize("code", [
    "raise SystemExit(2)",
    "from pathlib import Path; Path('result.json').write_text('not json')",
    "from pathlib import Path; Path('result.json').write_text('{\"content_hash\":\"forged\"}')",
])
def test_crash_and_invalid_result_are_controlled_failures(tmp_path, monkeypatch, code):
    worker_script(tmp_path, monkeypatch, code)
    with pytest.raises(MaterialParseError, match="parser_failed"):
        parse(BoundedCourseParser())


def test_real_worker_rejects_broken_file_without_returning_document_text():
    with pytest.raises(MaterialParseError, match="parser_rejected") as error:
        parse(BoundedCourseParser(), filename="broken.docx", content=b"synthetic-private-text")
    assert "synthetic-private-text" not in str(error.value)


def test_child_does_not_inherit_credentials_or_working_directory(tmp_path, monkeypatch):
    marker = tmp_path / "environment.json"
    worker_script(tmp_path, monkeypatch,
                  "import os,json\nfrom pathlib import Path\n"
                  f"Path({str(marker)!r}).write_text(json.dumps(dict(os.environ)))\n"
                  "raise SystemExit(2)\n")
    monkeypatch.setenv("QUNXUE_MODEL_API_KEY", "synthetic-do-not-inherit")
    monkeypatch.setenv("PYTHONPATH", "synthetic-do-not-inherit")
    with pytest.raises(MaterialParseError):
        parse(BoundedCourseParser())
    environment = json.loads(marker.read_text())
    assert "QUNXUE_MODEL_API_KEY" not in environment and "PYTHONPATH" not in environment
    assert Path(environment["TEMP"]) != Path.cwd()
    assert not Path(environment["TEMP"]).exists()


def test_concurrent_parse_is_rejected_without_extra_worker(tmp_path, monkeypatch):
    started = tmp_path / "started"
    worker_script(tmp_path, monkeypatch,
                  f"from pathlib import Path\nPath({str(started)!r}).touch()\n"
                  "import time\ntime.sleep(60)\n")
    parser = BoundedCourseParser(timeout_seconds=2, max_concurrency=1)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(parse, parser)
        deadline = time.monotonic() + 1.5
        while not started.exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        assert started.exists()
        with pytest.raises(MaterialParseError, match="parser_busy"):
            parse(parser)
        with pytest.raises(MaterialParseError, match="parser_timeout"):
            pending.result(timeout=5)


def test_api_worker_failure_cannot_create_readable_segments(plain_client, tmp_path, monkeypatch):
    client = plain_client
    register(client)
    kb = create_library(client)
    worker_script(tmp_path, monkeypatch, "raise SystemExit(2)\n")
    response = mutation(
        client, "post", f"/api/shared-knowledge-bases/{kb['id']}/documents",
        files={"file": ("notes.txt", b"hello", "text/plain")},
    )
    assert response.status_code == 201
    doc = response.json()
    assert doc["status"] == "failed" and "parser_failed" in doc["error_message"]
    assert client.get(
        f"/api/shared-knowledge-bases/{kb['id']}/documents/{doc['id']}/source"
    ).status_code == 404


def test_api_timeout_has_no_readable_document_or_stuck_slot(plain_client, tmp_path, monkeypatch):
    client = plain_client
    register(client)
    kb = create_library(client)
    original_worker = bounded_parser._WORKER_PATH
    worker_script(tmp_path, monkeypatch, "import time\ntime.sleep(60)\n")
    with client.app.state.shared_knowledge_scope() as application:
        application._parser.timeout_seconds = 0.2
    path = f"/api/shared-knowledge-bases/{kb['id']}"
    response = mutation(
        client, "post", f"{path}/documents",
        files={"file": ("notes.txt", b"hello", "text/plain")},
    )
    assert response.status_code == 201 and response.json()["status"] == "failed"
    assert "parser_timeout" in response.json()["error_message"]
    assert client.get(path).json()["ready_document_count"] == 0
    monkeypatch.setattr(bounded_parser, "_WORKER_PATH", original_worker)
    with client.app.state.shared_knowledge_scope() as application:
        application._parser.timeout_seconds = 20
    response = mutation(
        client, "post", f"{path}/documents",
        files={"file": ("notes.txt", b"hello", "text/plain")},
    )
    assert response.status_code == 201 and response.json()["status"] == "ready"


def test_api_real_worker_preserves_upload_and_shared_reader_boundary(plain_client):
    client = plain_client
    register(client)
    owner_cookies = dict(client.cookies)
    kb = create_library(client)
    response = mutation(
        client, "post", f"/api/shared-knowledge-bases/{kb['id']}/documents",
        files={"file": ("notes.txt", "私有集合资料".encode(), "text/plain")},
    )
    assert response.status_code == 201 and response.json()["status"] == "ready"
    doc = response.json()
    path = f"/api/shared-knowledge-bases/{kb['id']}"
    source_path = f"{path}/documents/{doc['id']}/source"
    assert client.get(source_path).json()["segments"][0]["text"] == "私有集合资料"
    client.cookies.clear()
    register(client)
    assert client.get(source_path).status_code == 404
    client.cookies.clear()
    client.cookies.update(owner_cookies)
    mutation(client, "patch", path, json={"sharing_enabled": True})
    client.cookies.clear()
    register(client)
    assert mutation(
        client, "post", "/api/shared-knowledge-base-subscriptions",
        json={"share_token": kb["share_token"]},
    ).status_code == 200
    assert client.get(source_path).status_code == 200
    assert mutation(
        client, "post", f"{path}/documents",
        files={"file": ("notes.txt", b"not allowed", "text/plain")},
    ).status_code == 403


def test_invalid_input_and_oversized_output_are_rejected(tmp_path, monkeypatch):
    monkeypatch.setattr(bounded_parser, "_MAX_INPUT_BYTES", 2)
    with pytest.raises(MaterialParseError, match="document_too_large"):
        parse(BoundedCourseParser(), content=b"123")
    monkeypatch.setattr(bounded_parser, "_MAX_INPUT_BYTES", 100)
    monkeypatch.setattr(bounded_parser, "_MAX_RESULT_BYTES", 4)
    worker_script(tmp_path, monkeypatch,
                  "from pathlib import Path\nPath('result.json').write_bytes(b'x'*5)\n")
    with pytest.raises(MaterialParseError, match="parser_failed"):
        parse(BoundedCourseParser())


def test_default_parser_limits_are_positive():
    with pytest.raises(ValueError):
        BoundedCourseParser(timeout_seconds=0)
    with pytest.raises(ValueError):
        BoundedCourseParser(max_concurrency=0)


@pytest.mark.parametrize("field", ["parse_id", "material_id", "segment_id", "content_hash"])
def test_result_block_identity_and_hash_are_validated(field):
    from qunxue_api.adapters.research_materials.parser import parse_material

    material_id, parse_id = uuid4(), uuid4()
    value = asdict(parse_material(
        filename="notes.txt", media_type=None, content=b"hello",
        material_id=material_id, parse_id=parse_id,
    ))
    # JSON is the only cross-process format, never a pickle object.
    value = json.loads(json.dumps(value, default=str))
    value["blocks"][0][field] = str(uuid4())
    with pytest.raises(ValueError):
        bounded_parser._decode_result(value, material_id, parse_id, b"hello")
