"""Killable course-upload parsing, not an OS security sandbox."""

import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore
from uuid import UUID

from qunxue_api.modules.research_materials import (
    MaterialBlock,
    MaterialLocator,
    MaterialParseError,
    ParsedMaterial,
)

_WORKER_PATH = Path(__file__).with_name("parser_worker.py")
_MAX_INPUT_BYTES = 25 * 1024 * 1024
_MAX_RESULT_BYTES = 64 * 1024 * 1024


class BoundedCourseParser:
    """One process per document; shared across requests in one API process."""

    def __init__(self, *, timeout_seconds: float = 20, max_concurrency: int = 2):
        if timeout_seconds <= 0 or max_concurrency < 1:
            raise ValueError("invalid parser limits")
        self.timeout_seconds = timeout_seconds
        self._slots = BoundedSemaphore(max_concurrency)

    def __call__(self, *, filename, media_type, content, material_id, parse_id):
        if len(content) > _MAX_INPUT_BYTES:
            raise MaterialParseError("document_too_large", "文件超过解析大小上限。")
        if not self._slots.acquire(blocking=False):
            raise MaterialParseError("parser_busy", "文档处理繁忙，请稍后重新上传。")
        try:
            return self._parse(
                filename=filename, media_type=media_type, content=content,
                material_id=material_id, parse_id=parse_id,
            )
        finally:
            self._slots.release()

    def _parse(self, *, filename, media_type, content, material_id, parse_id):
        # No user-controlled paths; private per-request storage is removed after
        # the child exits, including timeout and malformed-result failures.
        with TemporaryDirectory(prefix="qunxue-course-parse-") as directory:
            root = Path(directory).resolve()
            (root / "input.bin").write_bytes(content)
            request = {
                "filename": filename, "media_type": media_type,
                "material_id": str(material_id), "parse_id": str(parse_id),
            }
            # Do not inherit provider keys, application settings or Python hooks.
            environment = {
                key: os.environ[key] for key in ("SYSTEMROOT", "WINDIR") if key in os.environ
            }
            environment.update({"TEMP": str(root), "TMP": str(root), "HOME": str(root)})
            try:
                with subprocess.Popen(
                    [sys.executable, "-I", str(_WORKER_PATH)],
                    cwd=root, env=environment, stdin=subprocess.PIPE,
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                ) as process:
                    try:
                        process.communicate(
                            json.dumps(request).encode("utf-8"), timeout=self.timeout_seconds
                        )
                    except subprocess.TimeoutExpired as error:
                        process.kill()
                        process.communicate()
                        raise MaterialParseError(
                            "parser_timeout", "文档解析超时，请缩小文件后重新上传。"
                        ) from error
                    if process.returncode != 0:
                        raise MaterialParseError("parser_failed", "文档解析进程未正常完成。")
                path = root / "result.json"
                with path.open("rb") as result:
                    data = result.read(_MAX_RESULT_BYTES + 1)
                if len(data) > _MAX_RESULT_BYTES:
                    raise ValueError("oversized parser result")
                value = json.loads(data)
                if value.get("error"):
                    # Never relay child exception text or arbitrary file contents.
                    raise MaterialParseError(
                        "parser_rejected", "文件无法安全解析或没有可提取文字。"
                    )
                return _decode_result(value, material_id, parse_id, content)
            except MaterialParseError:
                raise
            except (OSError, ValueError, TypeError, KeyError, AttributeError) as error:
                raise MaterialParseError(
                    "parser_failed", "文档解析结果无效或处理服务不可用。"
                ) from error


def _decode_result(value, material_id, parse_id, content):
    if value["content_hash"] != hashlib.sha256(content).hexdigest():
        raise ValueError("source hash mismatch")
    raw_blocks = value["blocks"]
    if not isinstance(raw_blocks, list) or not 0 < len(raw_blocks) <= 10_000:
        raise ValueError("invalid block count")
    blocks = []
    for ordinal, item in enumerate(raw_blocks):
        if (
            UUID(item["material_id"]) != material_id
            or UUID(item["parse_id"]) != parse_id
            or item["ordinal"] != ordinal
        ):
            raise ValueError("block identity mismatch")
        block = MaterialBlock.create(
            material_id=material_id, parse_id=parse_id, ordinal=ordinal,
            kind=item["kind"], text=item["text"],
            locator=MaterialLocator.from_dict(item["locator"]),
        )
        if block.segment_id != item["segment_id"] or block.content_hash != item["content_hash"]:
            raise ValueError("block hash mismatch")
        blocks.append(block)
    full_text = value["full_text"]
    if not isinstance(full_text, str) or full_text != "\n\n".join(b.text for b in blocks):
        raise ValueError("invalid full text")
    if len(full_text) > 8 * 1024 * 1024 or not isinstance(value["structured_document"], dict):
        raise ValueError("invalid document size or structure")
    return ParsedMaterial(
        full_text=full_text, structured_document=value["structured_document"], blocks=tuple(blocks),
        content_hash=value["content_hash"], parser_name=value["parser_name"],
        parser_version=value["parser_version"], schema_version=value["schema_version"],
    )
