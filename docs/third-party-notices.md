# Third-party notices

群学致知的网页搜索适配器复用了以下 MIT 许可证项目中的实现片段，记忆提取提示词复用了 Apache-2.0 片段，并保留其版权归属。项目自身其余代码继续遵守仓库根目录许可证与贡献规范。

## OpenAI Codex

- Source: <https://github.com/openai/codex/tree/2bd71f96d41809b95ea881429a1b68eb48d089b6>
- License: Apache-2.0; LICENSE and NOTICE retained in [`third_party/openai-codex`](../third_party/openai-codex/).
- Adapted area: memory extraction hygiene and minimum-signal prompt sections. Output schema and research-specific rules are adapted; [modification notice](../third_party/openai-codex/README.md).

## Stanford STORM

- Source: <https://github.com/stanford-oval/storm>
- License: <https://github.com/stanford-oval/storm/blob/main/LICENSE>
- Copyright: Copyright (c) 2024 Stanford Open Virtual Assistant Lab
- Adapted areas: Tavily provider result mapping and bounded search-box query cleaning.

## LangChain Open Deep Research

- Source: <https://github.com/langchain-ai/open_deep_research>
- License: <https://github.com/langchain-ai/open_deep_research/blob/main/LICENSE>
- Copyright: Copyright (c) 2025 LangChain
- Adapted areas: Tavily SDK request shape with raw content enabled and URL-deduplicated result handling.

## MIT license text

The adapted portions above are distributed under the MIT License:

```text
MIT License

Copyright (c) the copyright holders identified above

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Packaged dependency: logfire-api 4.40.0

- Artifact: [logfire-api 4.40.0 on PyPI](https://pypi.org/project/logfire-api/4.40.0/). The verified wheel declares MIT but does not embed a license file.
- Locked wheel SHA-256: `f8b7309235a942368b927f00e0a1869ff0820833f264a30e77a35f1da829c130`.
- Upstream notice: [LICENSE at the PyPI-attested publishing commit](https://github.com/pydantic/logfire/blob/0c98a61973bdeddab182d3c37eef20a6888caab4/LICENSE); SHA-256 `035507b8a1e787a16c7f138f092557a30a8ee9cc9cef6e84d11546ee3b9a45cd`.

```text
The MIT License (MIT)

Copyright (c) 2023 - present Pydantic Services inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Packaged dependency: react-remove-scroll-bar 2.3.8

- Artifact: [react-remove-scroll-bar 2.3.8 on npm](https://registry.npmjs.org/react-remove-scroll-bar/2.3.8). The locked tarball declares MIT but does not include the license file.
- Locked tarball SHA-256: `ccc872d7a2dc007cbf9d755f30d56b8d80eabdbe22c44c95a709129bfdc46f01`.
- Supplemental upstream notice: [maintainer-added LICENSE](https://github.com/theKashey/react-remove-scroll-bar/blob/8ca9ba5ea52de03308fe8ced94f7b159a44d28ff/LICENSE), SHA-256 `a79aae0c0f21990d9d963bb3c5a79cdcea9a46f8523ba55c58d7fe776b6ebc84`. All 26 non-root-manifest files in the 2.3.7 and 2.3.8 npm tarballs are byte-identical; the [upstream comparison from 2.3.7's publishing source](https://github.com/theKashey/react-remove-scroll-bar/compare/29e9fcd1eecf7d3b77a767941c4a57fe461fc1e4...8ca9ba5ea52de03308fe8ced94f7b159a44d28ff) records only this license addition. The notice below supplements distribution; it was not embedded in the original npm tarball.

```text
MIT License

Copyright (c) 2025 Anton Korzunov <thekashey@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
