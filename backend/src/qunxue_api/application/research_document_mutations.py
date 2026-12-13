import json
from hashlib import sha256

from qunxue_api.modules.research_framework import (
    ResearchDocumentMutationReceipt,
    ResearchDocumentMutationRepository,
)

__all__ = [
    "ResearchDocumentMutationReceipt",
    "ResearchDocumentMutationRepository",
    "mutation_request_hash",
]


def mutation_request_hash(payload: dict[str, object]) -> str:
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return f"sha256:{sha256(encoded.encode()).hexdigest()}"
