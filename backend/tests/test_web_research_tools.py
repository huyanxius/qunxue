import socket
import ssl
import sys
from collections import deque
from types import SimpleNamespace
from unittest.mock import Mock
from urllib.parse import parse_qs, urlparse

import httpcore
import pytest

from qunxue_api.adapters.research_agent import web_research
from qunxue_api.adapters.research_agent.catalog_tools import KnowledgeToolRegistry
from qunxue_api.adapters.research_agent.web_research import (
    OpenWebResearchClient,
    plan_web_queries,
)


class _Catalog:
    def current_release(self, *, purpose):
        del purpose
        return SimpleNamespace(knowledge_release_id="release-web", content_hash="hash-web")


class _WebResearch:
    def __init__(self) -> None:
        self.read_urls: list[str] = []

    def search(self, query: str, *, limit: int = 5) -> list[dict[str, str]]:
        assert query == "青年就业 政策"
        assert limit == 3
        return [
            {
                "title": "促进高校毕业生就业政策",
                "url": "https://www.gov.cn/zhengce/example.html",
                "snippet": "国务院有关部门发布的就业政策摘要。",
            }
        ]

    def read(self, url: str) -> dict[str, str]:
        self.read_urls.append(url)
        return {
            "title": "促进高校毕业生就业政策",
            "url": url,
            "content": "政策正文说明了高校毕业生就业支持措施。",
        }


def test_web_tools_are_opt_in_and_keep_results_inside_the_evidence_set() -> None:
    client = _WebResearch()
    tools = KnowledgeToolRegistry(_Catalog(), web_research=client)

    with pytest.raises(ValueError, match="联网搜索未开启"):
        tools.search_web("青年就业 政策", limit=3)

    tools.enable_web_search()
    results = tools.search_web("青年就业 政策", limit=3)

    assert results == [
        {
            "citation_id": "web:https://www.gov.cn/zhengce/example.html",
            "title": "促进高校毕业生就业政策",
            "url": "https://www.gov.cn/zhengce/example.html",
            "excerpt": "国务院有关部门发布的就业政策摘要。",
            "source_kind": "web",
            "evidence_status": "retrieved",
        }
    ]
    evidence = tools.evidence[results[0]["citation_id"]]
    assert evidence.label == "促进高校毕业生就业政策"
    assert evidence.source_id == "https://www.gov.cn/zhengce/example.html"
    assert evidence.source_kind == "web"

    page = tools.read_web_page("https://www.gov.cn/zhengce/example.html")

    assert page["content"] == "政策正文说明了高校毕业生就业支持措施。"
    assert client.read_urls == ["https://www.gov.cn/zhengce/example.html"]
    assert tools.evidence[results[0]["citation_id"]].excerpt == page["content"]


def test_web_page_reader_preserves_private_network_boundary() -> None:
    tools = KnowledgeToolRegistry(_Catalog(), web_research=_WebResearch())
    tools.enable_web_search()

    with pytest.raises(ValueError, match="不能读取本机或内网地址"):
        tools.read_web_page("http://127.0.0.1/private")


def test_web_reader_blocks_a_restricted_address_from_the_fake_resolver(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    resolve = Mock(return_value=[
        (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("127.0.0.1", 443)),
    ])
    transport = Mock(side_effect=OSError("test transport has no network"))
    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    monkeypatch.setattr(web_research, "_download_page", transport)

    with pytest.raises(ValueError, match="不能读取本机或内网地址"):
        OpenWebResearchClient().read("https://research.example.invalid/")

    resolve.assert_called_once()
    transport.assert_not_called()


@pytest.mark.parametrize(
    ("family", "address"),
    [
        (socket.AF_INET, ("224.0.0.1", 443)),
        (socket.AF_INET6, ("fd00::1", 443, 0, 0)),
        (socket.AF_INET6, ("ff02::1", 443, 0, 0)),
    ],
)
def test_web_reader_rejects_mixed_dns_results(monkeypatch, family, address) -> None:
    resolve = Mock(return_value=[
        (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("93.184.216.34", 443)),
        (family, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", address),
    ])
    transport = Mock(side_effect=OSError("test transport has no network"))
    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    monkeypatch.setattr(web_research, "_download_page", transport)

    with pytest.raises(ValueError, match="不能读取本机或内网地址"):
        OpenWebResearchClient().read("https://research.example.invalid/")

    resolve.assert_called_once()
    transport.assert_not_called()


@pytest.fixture
def fake_page_transport(monkeypatch):
    responses = deque()
    dials = []
    requests = []
    tls_names = []

    def connect_tcp(_backend, *, host, port, **_kwargs):
        dials.append((host, port))
        stream = Mock(spec=httpcore.NetworkStream)
        stream.get_extra_info.return_value = None
        stream.read.side_effect = [responses.popleft(), b""]
        stream.write.side_effect = lambda buffer, **_kwargs: requests.append(buffer)

        def start_tls(*, ssl_context, server_hostname, **_kwargs):
            assert ssl_context.check_hostname
            assert ssl_context.verify_mode == ssl.CERT_REQUIRED
            tls_names.append(server_hostname)
            return stream

        stream.start_tls.side_effect = start_tls
        return stream

    monkeypatch.setattr(httpcore.SyncBackend, "connect_tcp", connect_tcp)
    monkeypatch.setenv("https_proxy", "http://proxy.example.invalid:8080")
    monkeypatch.setenv("no_proxy", "")
    monkeypatch.setattr(
        web_research, "urlopen", Mock(side_effect=OSError("test transport has no network"))
    )
    return SimpleNamespace(responses=responses, dials=dials, requests=requests, tls_names=tls_names)


def test_web_reader_dials_approved_ips_and_rechecks_a_relative_redirect(
    monkeypatch, fake_page_transport,
) -> None:
    resolve = Mock(side_effect=[
        [(socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (
            "2606:4700::1111", 8443, 0, 0,
        ))],
        [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("93.184.216.34", 8443))],
    ])
    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    html = '<html><meta charset="gbk">政策正文</html>'
    fake_page_transport.responses.extend([
        b"HTTP/1.1 302 Found\r\nLocation: /article\r\nContent-Length: 0\r\n\r\n",
        b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n"
        + html.encode("gbk"),
    ])
    client = OpenWebResearchClient(extract=lambda text: text, extract_title=lambda _: "政策原文")
    url = "https://Research.Example.Invalid.:8443/start"

    assert client.read(url) == {"title": "政策原文", "url": url, "content": html}
    assert [call.args[:2] for call in resolve.call_args_list] == [
        ("research.example.invalid", 8443),
        ("research.example.invalid", 8443),
    ]
    assert fake_page_transport.dials == [("2606:4700::1111", 8443), ("93.184.216.34", 8443)]
    assert fake_page_transport.tls_names == ["research.example.invalid", "research.example.invalid"]
    requests = [request for request in fake_page_transport.requests if request.startswith(b"GET ")]
    assert [request.split(b" ")[1] for request in requests] == [b"/start", b"/article"]
    assert all(b"\r\nhost: research.example.invalid:8443\r\n" in req.lower() for req in requests)


def test_web_reader_rejects_a_restricted_redirect_before_connecting(
    monkeypatch, fake_page_transport,
) -> None:
    resolve = Mock(side_effect=[
        [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("93.184.216.34", 443))],
        [(socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("fd00::1", 443, 0, 0))],
    ])
    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    fake_page_transport.responses.append(
        b"HTTP/1.1 302 Found\r\nLocation: https://archive.example.invalid/article\r\n"
        b"Content-Length: 0\r\n\r\n",
    )

    with pytest.raises(ValueError, match="不能读取本机或内网地址"):
        OpenWebResearchClient().read("https://research.example.invalid/")

    assert [call.args[:2] for call in resolve.call_args_list] == [
        ("research.example.invalid", 443),
        ("archive.example.invalid", 443),
    ]
    assert fake_page_transport.dials == [("93.184.216.34", 443)]


def test_disabling_web_read_keeps_web_search_available() -> None:
    client = _WebResearch()
    tools = KnowledgeToolRegistry(_Catalog(), web_research=client, web_read_enabled=False)
    tools.enable_web_search()

    results = tools.search_web("青年就业 政策", limit=3)
    assert isinstance(results, list)
    assert results[0]["evidence_status"] == "retrieved"
    assert not tools.web_read_enabled
    with pytest.raises(ValueError, match="网页读取服务不可用"):
        tools.read_web_page(results[0]["url"])
    assert client.read_urls == []


def test_web_search_does_not_retry_the_same_query_inside_one_tool_scope() -> None:
    tools = KnowledgeToolRegistry(_Catalog(), web_research=_WebResearch())
    tools.enable_web_search()

    first = tools.search_web("青年就业 政策", limit=3)
    second = tools.search_web("青年就业 政策", limit=3)

    assert isinstance(first, list)
    assert second == {
        "error": "duplicate_web_query",
        "message": "本轮已经搜索过相同问题，请直接使用已有网页证据。",
        "retryable": False,
    }


def test_open_web_client_normalizes_search_results_and_extracts_page_text() -> None:
    def search(query: str, max_results: int):
        assert query == "社会工作 政策"
        assert max_results == 8
        return [
            {
                "title": " 社会工作政策文件 ",
                "href": "https://example.gov.cn/policy",
                "body": " 政策摘要 ",
            }
        ]

    client = OpenWebResearchClient(
        search=search,
        profile="sociology",
        fetch=lambda url: f"<html><title>政策原文</title><body>{url} 正文</body></html>",
        extract=lambda html: "政策完整正文" if "example.gov.cn" in html else None,
        extract_title=lambda html: "政策原文" if html else None,
    )

    assert client.search("社会工作 政策", limit=2) == [
        {
            "title": "社会工作政策文件",
            "url": "https://example.gov.cn/policy",
            "snippet": "政策摘要",
        }
    ]
    assert client.read("https://example.gov.cn/policy") == {
        "title": "政策原文",
        "url": "https://example.gov.cn/policy",
        "content": "政策完整正文",
    }


def test_open_web_client_uses_explicit_custom_json_provider() -> None:
    requests: list[tuple[str, float]] = []

    def search_transport(url: str, timeout: float):
        requests.append((url, timeout))
        return {
            "query": "青年就业 政策",
            "number_of_results": 2,
            "results": [
                {
                    "title": "国务院政策文件",
                    "url": "https://www.gov.cn/zhengce/example.html",
                    "content": "高校毕业生就业支持政策。",
                    "engine": "bing",
                    "engines": ["bing", "baidu"],
                    "score": 4.0,
                }
            ],
            "answers": [],
            "corrections": [],
            "infoboxes": [],
            "suggestions": [],
            "unresponsive_engines": [],
        }

    client = OpenWebResearchClient(
        search_base_url="http://127.0.0.1:8093",
        search_engines=("bing", "baidu"),
        search_timeout_seconds=6,
        search_transport=search_transport,
    )

    assert client.search("青年就业 政策", limit=2) == [
        {
            "title": "国务院政策文件",
            "url": "https://www.gov.cn/zhengce/example.html",
            "snippet": "高校毕业生就业支持政策。",
        }
    ]
    assert len(requests) == 1
    request_url, timeout = requests[0]
    assert timeout == 6
    assert urlparse(request_url).path == "/search"
    assert parse_qs(urlparse(request_url).query)["q"] == ["青年就业 政策"]
    assert parse_qs(urlparse(request_url).query)["limit"] == ["8"]


def test_open_web_client_deduplicates_and_reranks_a_recall_pool_before_limiting() -> None:
    calls: list[int] = []

    def search(query: str, max_results: int):
        assert query == "青年就业 政策"
        calls.append(max_results)
        return [
            {
                "title": "泛泛讨论",
                "href": "https://example.com/article?utm_source=search",
                "body": "就业背景",
            },
            {
                "title": "官方政策",
                "href": "https://www.gov.cn/policy#top",
                "body": "高校毕业生就业支持政策原文",
            },
            {
                "title": "官方政策重复",
                "href": "https://www.gov.cn/policy?utm_medium=search",
                "body": "重复结果",
            },
        ]

    class Reranker:
        def search_chunks(self, *, query, chunks, limit):
            assert query == "青年就业 政策"
            assert limit == 2
            by_id = {chunk.chunk_id: chunk for chunk in chunks}
            return SimpleNamespace(
                hits=tuple(
                    SimpleNamespace(chunk=by_id[chunk_id]) for chunk_id in ("web:0", "web:1")
                )
            )

    client = OpenWebResearchClient(search=search, profile="generic", reranker=Reranker())

    assert client.search("青年就业 政策", limit=2) == [
        {
            "title": "官方政策",
            "url": "https://www.gov.cn/policy#top",
            "snippet": "高校毕业生就业支持政策原文",
        },
        {
            "title": "泛泛讨论",
            "url": "https://example.com/article?utm_source=search",
            "snippet": "就业背景",
        },
    ]
    assert calls == [8]


def test_open_web_client_falls_back_to_provider_order_without_vector_retriever() -> None:
    def search(_query: str, _max_results: int):
        return [
            {
                "title": "第一条",
                "href": "https://example.com/one",
                "body": "摘要一",
            },
            {
                "title": "第一条重复",
                "href": "https://example.com/one?utm_source=search",
                "body": "摘要一重复",
            },
            {
                "title": "第二条",
                "href": "https://example.com/two",
                "body": "摘要二",
            },
        ]

    client = OpenWebResearchClient(search=search)

    assert client.search("社会政策", limit=2) == [
        {
            "title": "第一条",
            "url": "https://example.com/one",
            "snippet": "摘要一",
        },
        {
            "title": "第二条",
            "url": "https://example.com/two",
            "snippet": "摘要二",
        },
    ]


def test_web_query_planner_preserves_the_agent_query_without_fixed_suffixes() -> None:
    assert plan_web_queries("青年就业 政策", profile="generic") == [
        "青年就业 政策",
    ]
    assert plan_web_queries("青年就业 政策", profile="sociology") == [
        "青年就业 政策",
    ]


def test_default_client_uses_public_search_provider_without_searxng() -> None:
    client = OpenWebResearchClient(
        fetch=lambda url: "<html><title>结果</title><body>正文</body></html>",
        extract=lambda _html: "正文",
        extract_title=lambda _html: "结果",
    )

    assert client.search_provider_name == "tavily"


def test_tavily_provider_uses_sdk_search_and_preserves_raw_content(monkeypatch) -> None:
    calls = []

    class FakeTavilyClient:
        def __init__(self, api_key):
            assert api_key == "test-key"
            self.session = SimpleNamespace(hooks={"response": []})

        def __enter__(self):
            return self

        def __exit__(self, *args):
            assert self.session.hooks["response"] == [web_research._reject_tavily_redirect]

        def search(self, query, **kwargs):
            calls.append((query, kwargs))
            return {
                "results": [
                    {
                        "title": "社会调查报告",
                        "url": "https://example.edu.cn/report",
                        "content": "摘要",
                        "raw_content": "正文",
                    },
                    {
                        "title": "搜索结果页",
                        "url": "https://www.sogou.com/web?query=社会调查",
                        "content": "不应进入证据集",
                    },
                ]
            }

    monkeypatch.setitem(sys.modules, "tavily", SimpleNamespace(TavilyClient=FakeTavilyClient))
    client = OpenWebResearchClient(
        search_provider="tavily",
        search_api_key="test-key",
        profile="sociology",
    )

    assert client.search("社会调查", limit=2) == [
        {
            "title": "社会调查报告",
            "url": "https://example.edu.cn/report",
            "snippet": "正文",
        }
    ]
    assert calls == [
        (
            "社会调查",
            {
                "max_results": 8,
                "include_raw_content": True,
                "topic": "general",
                "language": "zh",
                "timeout": 12,
            },
        )
    ]


def test_user_url_is_readable_and_citable_without_search_or_review():
    client = _WebResearch()
    tools = KnowledgeToolRegistry(_Catalog(), web_research=client)
    url = "https://example.org/user-provided-article"
    page = tools.read_web_page(url)
    assert page["content"]
    assert client.read_urls == [url]
    assert tools.evidence[page["citation_id"]].excerpt == page["content"]
    assert tools.web_read_enabled
    assert not tools.web_search_enabled
