"""Real public read regressions for corpus projection and Overview memberships."""

from datetime import date

from frontier_reading_fixtures import import_real_corpus
from sqlalchemy import event

from qunxue_api.modules.frontier_knowledge import analysis
from qunxue_api.modules.frontier_knowledge.overview_stats import (
    corpus_statistics,
    visible_corpus_records,
)
from qunxue_api.modules.frontier_knowledge.periods import available_as_of, browse_visible

_AS_OF = date(2026, 10, 1)


def test_calendar_loads_only_the_returned_current_corpus_field(unstarted_client):
    client = unstarted_client
    import_real_corpus(client)
    engine = client.app.state.database.engine
    queries = []

    def trace(_conn, _cursor, sql, *_args):
        queries.append(" ".join(sql.split()))

    event.listen(engine, "before_cursor_execute", trace)
    try:
        response = client.get(
            "/api/frontier/calendar", params={"year": 2026, "as_of": _AS_OF.isoformat()}
        )
    finally:
        event.remove(engine, "before_cursor_execute", trace)

    assert response.status_code == 200
    assert response.json()["year"] == 2026 and response.json()["as_of"] == "2026-10-01"
    assert all(sql.startswith("SELECT ") for sql in queries)
    (corpus,) = [sql for sql in queries if "FROM frontier_records " in sql]
    assert corpus.split("FROM", 1)[0].strip() == "SELECT frontier_records.structured_json"
    assert "frontier_records.is_current IS 1" in corpus


def test_overview_keeps_legacy_counts_without_building_discarded_topic_reports(
    unstarted_client, monkeypatch
):
    client = unstarted_client
    import_real_corpus(client)
    store = client.app.state.frontier_store
    records = [
        record
        for record in visible_corpus_records(store.list_records())
        if browse_visible(record) and available_as_of(record, _AS_OF)
    ]
    expected = corpus_statistics(records, analysis.aggregate_topics(records, _AS_OF))

    reports = []
    summary = analysis._summary

    def observe(studies, title, matched_tags):
        reports.append(title)
        return summary(studies, title, matched_tags)

    monkeypatch.setattr(analysis, "_summary", observe)
    first = client.get("/api/frontier/overview", params={"as_of": _AS_OF.isoformat()})
    assert first.status_code == 200
    assert first.json()["statistics"] == expected
    conditional = client.get(
        "/api/frontier/overview",
        params={"as_of": _AS_OF.isoformat()},
        headers={"If-None-Match": first.headers["etag"]},
    )
    assert conditional.status_code == 304 and conditional.headers["etag"] == first.headers["etag"]
    assert reports == [], "Overview distribution only needs record memberships"

    topics = client.get(
        "/api/frontier/topics", params={"as_of": _AS_OF.isoformat(), "detail": "false"}
    )
    assert topics.status_code == 200 and reports
    assert all(topic["summary"] for topic in topics.json()["items"])
