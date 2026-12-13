"""Own JSON fields in hash-bound research exchange values."""

import json


class _Snapshot:
    """Capture once, deserialize a detached view for each consumer."""

    def __init__(self, name: str) -> None:
        self._key = f"_{name}_json"

    def __get__(self, instance: object | None, owner: type | None = None) -> object:
        if instance is None:
            raise AttributeError(self._key)
        encoded, as_tuple = getattr(instance, self._key)
        value = json.loads(encoded)
        return tuple(value) if as_tuple else value

    def __set__(self, instance: object, value: object) -> None:
        encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        object.__setattr__(instance, self._key, (encoded, isinstance(value, tuple)))


class JsonSnapshots:
    """Install descriptors after dataclass generates its typed constructor.

    Dataclass fields, including default factories, replace() and asdict() keep
    their public names and types. The backing store needs an instance dict.
    """

    def __init__(self, *names: str) -> None:
        self._names = names

    def __call__[T](self, cls: type[T]) -> type[T]:
        fields = getattr(cls, "__dataclass_fields__", {})
        if "__slots__" in vars(cls) or not set(self._names).issubset(fields):
            raise TypeError("JSON snapshots require declared fields on a non-slotted dataclass")
        for name in self._names:
            setattr(cls, name, _Snapshot(name))
        return cls
