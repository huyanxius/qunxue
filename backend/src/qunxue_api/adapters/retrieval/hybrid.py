"""Release-bound lexical, dense, and reranked retrieval orchestration."""

import logging
import math
import sqlite3
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from functools import partial
from typing import Protocol, runtime_checkable
from urllib.error import HTTPError

from qunxue_api.adapters.research_agent.embedding import EmbeddingProviderError
from qunxue_api.adapters.research_agent.reranker import (
    RerankerProviderError,
    RerankScore,
)
from qunxue_api.adapters.research_agent.retrieval import (
    RetrievalCandidate,
    lexical_relevance_score,
    rrf_fuse,
)

from .errors import RetrievalPipelineUnavailable
from .sqlite_index import (
    RetrievalChunk,
    RetrievalIndexManifest,
    RetrievalIndexUnavailable,
    SqliteRetrievalIndex,
)

_GENERIC_RETRIEVAL_TERMS = (
    "请检索知识库",
    "请解释",
    "为什么",
    "什么是",
    "如何",
    "理论",
    "概念",
    "观点",
)
_LOGGER = logging.getLogger("qunxue_api.retrieval")


class QueryEmbedder(Protocol):
    def embed_query(self, text: str) -> list[float]: ...


class CandidateReranker(Protocol):
    def rerank(
        self,
        *,
        query: str,
        documents: Sequence[str],
        top_n: int,
    ) -> tuple[RerankScore, ...]: ...


@dataclass(frozen=True, slots=True)
class HybridRetrievalHit:
    chunk: RetrievalChunk
    fused_score: float
    retrieval_sources: tuple[str, ...]
    rerank_score: float | None


@dataclass(frozen=True, slots=True)
class HybridRetrievalResult:
    retrieval_index_id: str
    mode: str
    embedding_model: str
    reranker_model: str | None
    degraded_reason: str | None
    hits: tuple[HybridRetrievalHit, ...]


@dataclass(frozen=True, slots=True)
class RetrievalStageHit:
    chunk_id: str
    score: float


@dataclass(frozen=True, slots=True)
class HybridRetrievalTrace:
    """Same-query rankings used by the frozen retrieval evaluation."""

    lexical: tuple[RetrievalStageHit, ...]
    semantic: tuple[RetrievalStageHit, ...]
    fused: tuple[RetrievalStageHit, ...]
    reranked: tuple[RetrievalStageHit, ...]
    rerank_query: str
    result: HybridRetrievalResult


class DocumentVectorCache(Protocol):
    def get_many(
        self, chunks: Sequence[RetrievalChunk], model: str
    ) -> list[list[float] | None]: ...
    def put_many(
        self, chunks: Sequence[RetrievalChunk], model: str, vectors: Sequence[list[float]]
    ) -> None: ...


class HybridRetriever:
    def __init__(
        self,
        *,
        index: SqliteRetrievalIndex,
        embedder: QueryEmbedder,
        embedding_model: str,
        chunk_schema_version: str,
        reranker: CandidateReranker,
        reranker_model: str,
        min_rerank_score: float,
        min_lexical_score: float = 0.12,
        recall_limit: int = 30,
    ) -> None:
        self._index = index
        self._embedder = embedder
        self._embedding_model = embedding_model
        self._chunk_schema_version = chunk_schema_version
        self._reranker = reranker
        self._reranker_model = reranker_model
        self._min_rerank_score = min_rerank_score
        self._min_lexical_score = min_lexical_score
        self._recall_limit = max(1, recall_limit)

    def require_ready_manifest(
        self,
        *,
        knowledge_release_id: str,
        release_content_hash: str,
    ) -> RetrievalIndexManifest:
        """Require the exact index identity used by live retrieval."""

        try:
            manifest = self._index.find_ready_manifest(
                knowledge_release_id=knowledge_release_id,
                release_content_hash=release_content_hash,
                embedding_model=self._embedding_model,
                chunk_schema_version=self._chunk_schema_version,
            )
        except (RetrievalIndexUnavailable, sqlite3.Error) as error:
            raise RetrievalPipelineUnavailable(
                "retrieval index is unavailable"
            ) from error
        if type(manifest.vector_dimension) is not int or manifest.vector_dimension < 1:
            raise RetrievalPipelineUnavailable("retrieval index dimension is invalid")
        return manifest

    def search(
        self,
        *,
        query: str,
        knowledge_release_id: str,
        release_content_hash: str,
        document_kind: str | None,
        limit: int,
    ) -> HybridRetrievalResult:
        return self.search_with_trace(
            query=query,
            knowledge_release_id=knowledge_release_id,
            release_content_hash=release_content_hash,
            document_kind=document_kind,
            limit=limit,
        ).result

    def search_chunks(
        self,
        *,
        query: str,
        chunks: Sequence[RetrievalChunk],
        limit: int,
        retrieval_index_id: str = "external-chunks",
        vector_cache: DocumentVectorCache | None = None,
    ) -> HybridRetrievalResult:
        """Run the same lexical/semantic/RRF/reranker pipeline over transient chunks.

        Personal research materials are task-scoped and intentionally are not
        copied into the release-bound public knowledge index.  This entry point
        lets the Agent reuse the already configured embedding and reranking
        providers for that closed, authorization-filtered set without creating
        another vector database.  The caller owns the chunk lifecycle and must
        pass only currently readable source blocks.
        """

        values = tuple(chunks)
        if not values:
            return HybridRetrievalResult(
                retrieval_index_id=retrieval_index_id,
                mode="lexical",
                embedding_model=self._embedding_model,
                reranker_model=self._reranker_model,
                degraded_reason=None,
                hits=(),
            )
        chunks_by_id = {chunk.chunk_id: chunk for chunk in values}
        lexical = self._lexical_candidates(query=query, chunks=values)
        semantic: list[RetrievalCandidate] = []
        degraded: list[str] = []
        embed_documents = getattr(self._embedder, "embed_documents", None)
        if callable(embed_documents):
            try:
                query_vector = self._embedder.embed_query(query)
                vectors = (
                    vector_cache.get_many(values, self._embedding_model)
                    if vector_cache
                    else [None] * len(values)
                )
                missing = [index for index, vector in enumerate(vectors) if vector is None]
                # Bounded batches keep long attachment sets within provider request limits.
                for start in range(0, len(missing), 16):
                    indexes = missing[start : start + 16]
                    batch = tuple(values[index] for index in indexes)
                    generated = embed_documents([chunk.text for chunk in batch])
                    if len(generated) != len(batch):
                        raise EmbeddingProviderError(
                            "embedding response count does not match material chunks"
                        )
                    if vector_cache:
                        vector_cache.put_many(batch, self._embedding_model, generated)
                    for index, vector in zip(indexes, generated, strict=True):
                        vectors[index] = vector
                if len(vectors) != len(values):
                    raise EmbeddingProviderError(
                        "embedding response count does not match material chunks"
                    )
                query_norm = _vector_norm(query_vector)
                if query_norm == 0:
                    raise EmbeddingProviderError("query vector must not be zero")
                scored = []
                for chunk, vector in zip(values, vectors, strict=True):
                    score = _cosine_similarity(query_vector, vector)
                    scored.append(
                        RetrievalCandidate(
                            citation_id=chunk.chunk_id,
                            score=score,
                            source="semantic",
                        )
                    )
                semantic = sorted(
                    scored,
                    key=lambda item: (-item.score, item.citation_id),
                )[: self._recall_limit]
            except (EmbeddingProviderError, TypeError, ValueError) as error:
                degraded.append("embedding_unavailable")
                _log_degradation("embedding", error)

        ranked_lists = tuple(item for item in (lexical, semantic) if item)
        fused = rrf_fuse(ranked_lists, limit=self._recall_limit) if ranked_lists else []
        mode = "hybrid" if lexical and semantic else "semantic" if semantic else "lexical"
        result, _ = self._rerank_or_fuse(
            query=query,
            fused=fused,
            chunks_by_id=chunks_by_id,
            retrieval_index_id=retrieval_index_id,
            mode=mode,
            degraded=degraded,
            limit=limit,
        )
        return result

    def search_with_trace(
        self,
        *,
        query: str,
        knowledge_release_id: str,
        release_content_hash: str,
        document_kind: str | None,
        limit: int,
    ) -> HybridRetrievalTrace:
        manifest = self.require_ready_manifest(
            knowledge_release_id=knowledge_release_id,
            release_content_hash=release_content_hash,
        )
        try:
            chunks = self._index.list_chunks(
                retrieval_index_id=manifest.retrieval_index_id,
                knowledge_release_id=knowledge_release_id,
                document_kind=document_kind,
            )
        except RetrievalIndexUnavailable as error:
            raise RetrievalPipelineUnavailable("retrieval index is unavailable") from error
        chunks_by_id = {chunk.chunk_id: chunk for chunk in chunks}
        lexical = self._lexical_candidates(query=query, chunks=chunks)
        semantic: list[RetrievalCandidate] = []
        degraded: list[str] = []
        try:
            query_vector = self._embedder.embed_query(query)
            if _vector_norm(query_vector) == 0 or len(query_vector) != manifest.vector_dimension:
                raise EmbeddingProviderError("invalid query vector")
        except (EmbeddingProviderError, TypeError, ValueError) as error:
            degraded.append("embedding_unavailable")
            _log_degradation("embedding", error)
        else:
            try:
                semantic_hits = self._index.search(
                    retrieval_index_id=manifest.retrieval_index_id,
                    knowledge_release_id=knowledge_release_id,
                    query_vector=query_vector,
                    document_kind=document_kind,
                    limit=self._recall_limit,
                )
            except RetrievalIndexUnavailable as error:
                raise RetrievalPipelineUnavailable("retrieval index is unavailable") from error
            semantic = [
                RetrievalCandidate(
                    citation_id=hit.chunk.chunk_id,
                    score=hit.score,
                    source="semantic",
                )
                for hit in semantic_hits
            ]

        ranked_lists = tuple(value for value in (lexical, semantic) if value)
        fused = rrf_fuse(ranked_lists, limit=self._recall_limit) if ranked_lists else []
        if lexical and semantic:
            mode = "hybrid"
        elif semantic:
            mode = "semantic"
        else:
            mode = "lexical"

        result, reranked = self._rerank_or_fuse(
            query=query,
            fused=fused,
            chunks_by_id=chunks_by_id,
            retrieval_index_id=manifest.retrieval_index_id,
            mode=mode,
            degraded=degraded,
            limit=limit,
        )
        return HybridRetrievalTrace(
            lexical=_stage_hits(lexical),
            semantic=_stage_hits(semantic),
            fused=_stage_hits(fused),
            reranked=reranked,
            rerank_query=query,
            result=result,
        )

    def _rerank_or_fuse(
        self,
        *,
        query: str,
        fused: list[RetrievalCandidate],
        chunks_by_id: dict[str, RetrievalChunk],
        retrieval_index_id: str,
        mode: str,
        degraded: list[str],
        limit: int,
    ) -> tuple[HybridRetrievalResult, tuple[RetrievalStageHit, ...]]:
        scores = None
        if fused:
            try:
                scores = self._reranker.rerank(
                    query=query,
                    documents=tuple(chunks_by_id[item.citation_id].text for item in fused),
                    top_n=len(fused),
                )
            except RerankerProviderError as error:
                degraded.append("reranker_unavailable")
                _log_degradation("reranker", error)
        reranked = tuple(
            RetrievalStageHit(
                chunk_id=fused[item.index].citation_id,
                score=item.score,
            )
            for item in scores or ()
        )
        hits = tuple(
            HybridRetrievalHit(
                chunk=chunks_by_id[fused[item.index].citation_id],
                fused_score=fused[item.index].score,
                retrieval_sources=fused[item.index].sources,
                rerank_score=item.score,
            )
            for item in scores or ()
            if item.score >= self._min_rerank_score
        )
        if scores is None:
            # RRF scores are ranks, not calibrated relevance probabilities. Never
            # apply the reranker threshold or fabricate rerank scores on fallback.
            hits = tuple(
                HybridRetrievalHit(
                    chunk=chunks_by_id[item.citation_id],
                    fused_score=item.score,
                    retrieval_sources=item.sources,
                    rerank_score=None,
                )
                for item in fused
            )
        result = HybridRetrievalResult(
            retrieval_index_id=retrieval_index_id,
            mode=f"{mode}_reranked" if scores is not None else mode,
            embedding_model=self._embedding_model,
            reranker_model=self._reranker_model if scores is not None else None,
            degraded_reason=",".join(degraded) or None,
            hits=hits[: max(1, limit)],
        )
        return result, reranked

    def _lexical_candidates(
        self,
        *,
        query: str,
        chunks: tuple[RetrievalChunk, ...],
    ) -> list[RetrievalCandidate]:
        candidates = [
            RetrievalCandidate(
                citation_id=chunk.chunk_id,
                score=lexical_relevance_score(
                    _meaningful_lexical_text(query),
                    title=_meaningful_lexical_text(chunk.title),
                    text=_meaningful_lexical_text(chunk.text),
                ),
                source="lexical",
            )
            for chunk in chunks
        ]
        return sorted(
            (item for item in candidates if item.score >= self._min_lexical_score),
            key=lambda item: (-item.score, item.citation_id),
        )[: self._recall_limit]


class TransientChunkSearch(Protocol):
    def __call__(
        self, *, query: str, chunks: tuple[RetrievalChunk, ...], limit: int
    ) -> HybridRetrievalResult: ...


@runtime_checkable
class _TransientSource(Protocol):
    @property
    def search_chunks(self) -> TransientChunkSearch: ...


def bind_transient_search(
    retriever: object,
    *,
    cache_factory: Callable[[], DocumentVectorCache] | None,
) -> TransientChunkSearch | None:
    """Bind an authorized, per-request cache only to the configured hybrid provider.

    Lexical and custom readers can rank the supplied chunks. Merely naming a
    parameter vector_cache is not permission to access the underlying session.
    """
    if isinstance(retriever, HybridRetriever) and cache_factory is not None:
        return partial(retriever.search_chunks, vector_cache=cache_factory())
    if isinstance(retriever, _TransientSource) and callable(retriever.search_chunks):
        return retriever.search_chunks
    return None


def _log_degradation(stage: str, error: Exception) -> None:
    cause = error.__cause__
    status = cause.code if isinstance(cause, HTTPError) else None
    # Do not log the exception, URL, response body, query, documents or credentials.
    _LOGGER.warning("retrieval_degraded stage=%s http_status=%s", stage, status)


def _meaningful_lexical_text(value: str) -> str:
    result = value
    for term in _GENERIC_RETRIEVAL_TERMS:
        result = result.replace(term, "")
    return result


def _stage_hits(values: Sequence[RetrievalCandidate]) -> tuple[RetrievalStageHit, ...]:
    return tuple(RetrievalStageHit(chunk_id=item.citation_id, score=item.score) for item in values)


def _vector_norm(values: Sequence[float]) -> float:
    try:
        numbers = tuple(float(value) for value in values)
    except (TypeError, ValueError) as error:
        raise EmbeddingProviderError("embedding vector contains a non-numeric value") from error
    if not numbers or any(not math.isfinite(value) for value in numbers):
        raise EmbeddingProviderError("embedding vector is empty or non-finite")
    return math.sqrt(sum(value * value for value in numbers))


def _cosine_similarity(left: Sequence[float], right: Sequence[float]) -> float:
    left_values = tuple(float(value) for value in left)
    right_values = tuple(float(value) for value in right)
    if len(left_values) != len(right_values) or not left_values:
        raise EmbeddingProviderError("embedding vector dimensions do not match")
    left_norm = _vector_norm(left_values)
    right_norm = _vector_norm(right_values)
    if right_norm == 0:
        raise EmbeddingProviderError("embedding vector must not be zero")
    return sum(a * b for a, b in zip(left_values, right_values, strict=True)) / (
        left_norm * right_norm
    )
