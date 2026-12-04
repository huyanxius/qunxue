"""File ownership for the account-scoped Roadshow settings HTTP resource."""

import json
import os
import sys
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import cast

if sys.platform == "linux":
    import fcntl

type RoadshowSettingsData = dict[str, object]


@dataclass(frozen=True, slots=True)
class RoadshowSettingsFiles:
    """Bind one configured path at lifespan startup; read its latest data on demand."""

    path: Path

    @property
    def original_path(self) -> Path:
        return self.path.with_name("roadshow.original.json")

    def read_current(self) -> RoadshowSettingsData | None:
        return _read(self.path) if self.path.is_file() else None

    def read_original(self) -> RoadshowSettingsData | None:
        return _read(self.original_path) if self.original_path.exists() else None

    def preserve_original(self, value: RoadshowSettingsData) -> None:
        target = self.original_path
        if target.exists():
            return
        if sys.platform != "linux":
            _publish(target, value, create_once=True)
            return

        # Linux local storage needs directory flock and atomic same-directory
        # replace, not hard links. The stable directory inode avoids publishing
        # a second lock file; closing the fd (also on process exit) releases it.
        directory = os.open(target.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(directory, fcntl.LOCK_EX)
            if not target.exists():
                _publish(target, value)
        finally:
            os.close(directory)

    def save(self, value: RoadshowSettingsData) -> None:
        _publish(self.path, value)


def _read(path: Path) -> RoadshowSettingsData:
    data: object = json.loads(path.read_text())
    if not isinstance(data, dict):
        raise ValueError("Roadshow settings must be a JSON object")
    return cast(RoadshowSettingsData, data)


def _publish(
    target: Path, value: RoadshowSettingsData, *, create_once: bool = False,
) -> None:
    content = json.dumps(value, ensure_ascii=False, indent=2)
    temporary: Path | None = None
    try:
        # Each write owns a separate private staging file on the same filesystem.
        with NamedTemporaryFile(
            mode="w", dir=target.parent, prefix=f".{target.name}-",
            suffix=".tmp", delete=False,
        ) as stream:
            temporary = Path(stream.name)
            stream.write(content)
            temporary.chmod(0o600)
        if create_once:
            # Another reader/saver may already have preserved the original.
            with suppress(FileExistsError):
                target.hardlink_to(temporary)
        else:
            temporary.replace(target)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
