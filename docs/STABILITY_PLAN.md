# Gemini stability controls: implementation plan

Date: 2026-12-07. Baseline: `02fbdf732a21e584c719def8f611bdf4155d89ac` (2.1.1).

## Source audit

The requested inputs are the uploaded `断流盾服务器.zip` (SHA-256 `b1878a40897307b11c1060345a90119e6d5b50ca87348f6de1dfaa2f75565560`), `通用Gemini防路由护盾 (10).json` (SHA-256 `695e217a4c0b3060c60c2cb4286e1f29e7414a2b42b4d264da821fbcb5630380`) and this repository. Implement the useful concepts afresh, not by copying the uploaded programs into the bundle.

* V1 is a short-output continuation proxy. Its punctuation heuristic can mistake a complete word for truncation; its terminal-frame buffer can discard content in a frame that also carries finish_reason. It neither aggregates usage nor separates candidates, and treats content_filter like stop. A continuation is another billed generation, not restoration of hidden model state.
* V2 forces `emit_answer(text)` and converts a complete non-streaming response into SSE. It rejects business tools and n>1. This repository already has a stronger FC path: incremental JSON string decoding, Unicode surrogate handling, parallel tool handling, business-tool coexistence and cache breakpoint preservation. Keep it.
* The browser shield mutates historical text, adds repeated random prefixes, perturbs sampling, changes existing fallback fields and guesses missing thought boundaries. It has no provider identity verification. WeakMap deduplication does not survive JSON serialization, and model filtering is absent. Replace broad mutation with narrowly scoped, opt-in experiments; do not claim cache invalidation prevents model substitution.
* FC may empirically alter response behaviour, including refusal frequency on legitimate tasks; neither the source nor API documentation establishes the effect. Measure it rather than asserting a guarantee.

## Host contract

Use the existing native type-61 Provider plugin, without a daemon, port, secret store or global fetch. References checked on the implementation date:

* https://github.com/QuantumNous/new-api-plugins/blob/main/docs/plugin-api/v1.md — Provider converters, Chained requests and Streams.
* https://github.com/QuantumNous/new-api-plugins/blob/main/docs/plugin-api/v1.d.ts — UpstreamRequest, convertResponse and StreamResult.
* https://ai.google.dev/gemini-api/docs/function-calling — function calling modes; no promise about refusal rates.

`convertResponse` can return `{next,state}`; `convertStreamEvent` cannot. Therefore genuine streaming retains FC decoding and integrity checking but cannot transparently start another HTTP request. An explicit buffered transport requests upstream JSON, can perform bounded continuation through next, then returns JSON or a complete SSE body according to the original client protocol. Never return an invented stream retry field or call utils.fetch from a converter. Buffered SSE is not real-time token streaming. Fail invalid stream/recovery combinations before sending upstream.

## Configuration and pipeline

Keep existing alias selection, raw-group isolation, cache behaviour and with_tools strategy. New configuration is per channel, so channels with different alias suffixes can serve different profiles. Defaults preserve 2.1.1 behaviour. Controls are independent except for explicit protocol prerequisites:

* Master enable and FC enable, both default on. Master off still maps the selected alias but changes no prompt or sampling values.
* Transport: preserve (default) or buffered. Buffered can be used with FC off as the non-streaming control group.
* Continuation: off (default), explicit truncation, or opt-in short-stop heuristic. Bound additional requests; short length threshold applies only to the heuristic. Optional empty retry shares the same attempt budget. Optional Unicode-aware overlap removal defaults to zero because repeats can be meaningful.
* Nonce: off (default), prefix or last-user position. One short nonce only; do not rewrite user/history content, tools, signatures or cachedContent references. Make repeated preprocessing idempotent.
* Optional system-only whitespace jitter; no built-in jailbreak synonym dictionary or arbitrary historical text rewrite. Skip structured content.
* Optional sampling jitter, default zero; preserve exact boundary values including temperature=0 and top_p=0. No artificial 0.1 floor.
* Optional supported provider fallback control, default off. It cannot stop New API channel retry or verify model identity.
* Optional thought-tag repair only at an operator-configured explicit body marker, never at the first blank line. Whole-response mode only; no speculative repair of an empty API response.
* Optional metadata-only diagnostics. Never log prompts, answers, keys or hidden reasoning.

Order: validate configuration and compatibility -> resolve alias -> optional FC preparation -> scoped request experiments once -> upstream -> FC decode -> classify/continue if explicitly enabled -> optional marker-based repair -> restore alias/protocol. Reuse the already prepared request on continuation; do not reinject tools, instructions or random salt.

## Continuation invariants

Only one candidate, ordinary text, and no business tools, tool history, structured-output contract or VCP textual tool block. Refusal and filtering are terminal; do not retry HTTP/auth/quota errors, malformed JSON, explicit stop sequences or unsupported output types. Empty retry repeats the original request, not an empty assistant continuation. A stalled continuation stops; each additional request consumes the shared budget. Preserve real finish reasons, refusals and response metadata. Aggregate reported usage including numeric details; do not invent zero usage for a missing report. Keep one outward response identity. The next request is handled and authenticated by the host; never leak credentials into state.

## Implementation scope

Small pure modules for configuration/request experiments and whole-response recovery; reuse existing transform/parser. Keep the native adapter thin. No dependency, generic middleware framework, unbounded recursion, semantic refusal detector or duplicated FC parser. Rebuild `dist/newapi-fc.plugin.js`. Document source differences, combinations, costs, host requirements, profiles and rollback. Keep the optional gateway's existing deployment compatible; document which new controls are native-plugin-only.

## Validation and release gates

1. Run uploaded baseline tests and repository tests before changing production code.
2. Add tests for disabled/no-op parity; option validation; explicit caller constraints; cache fields; idempotence after JSON roundtrip; Unicode; refusal/filter termination; terminal frames containing text; real tools and multi-candidate results; empty retry; no-progress and bounded attempts; usage aggregation; state serialization; buffered SSE; unknown/malformed responses; exact-boundary sampling.
3. Execute the built single-file plugin in a VM without Node/browser globals. Freeze hook input to catch mutation assumptions. Simulate the documented next-chain over local HTTP and assert supplier call counts, error behaviour and no recursive alias selection.
4. Build reproducibly and review the complete diff after tests. Record actual results and residual limitations, not fabricated live-Gemini or live-host validation.
5. Open a PR, inspect its exact head and checks, and merge only that reviewed head. No main force-push and no deployment/configuration changes to the user's running New API instance.

## Separate pre-implementation review

This is a separate review pass by the same assistant, not a second person/model approval.

Initial plan issues: (1) streaming hooks cannot issue next requests; (2) stitching tools can replay side effects; (3) random history mutation breaks cache/semantics; (4) guessing thought boundaries changes meaning; (5) continuation usage can be undercounted; (6) client stream and upstream stream must be stored separately; (7) runtime inputs must not be mutated; (8) missing usage must not be silently presented as complete billing data.

Disposition: addressed by explicit buffered transport, text-only recovery, minimal default-off experiments, explicit marker repair, usage accounting, distinct transport state, immutable adapter boundaries and documented incomplete-usage handling. The plan is approved for implementation subject to tests of the actual hook contract. Further implementation findings must be recorded in STABILITY_REVIEW.md before merge.
