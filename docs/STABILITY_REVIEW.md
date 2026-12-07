# v2.2.0 implementation review

Date: 2026-12-07. Baseline: `02fbdf732a21e584c719def8f611bdf4155d89ac`.

## Review method

The source comparison and plan were committed before implementation in `docs/STABILITY_PLAN.md`. The implementation then underwent separate API/architecture and adversarial regression review passes. These are separate passes by the same assistant, **not approval by another human, agent or model**. Review checks the plan against the code, not merely whether the new tests pass.

## Findings and disposition

1. **Streaming cannot issue a native next request.** Verified the official Provider API declaration and `relay/channel/providerplugin/chain.go`. Recovery requires explicit buffered transport. No fabricated hook fields, network access from converters, auxiliary daemon or internal secret copying.
2. **Buffered SSE must be raw bytes, not a JSON string literal.** Verified `pluginkit/provider.go` `convertedBody`: a string body is sent verbatim. The ABI tests mirror that rule and run the built bundle without Node globals. This remains a simulation, not a live gateway deployment.
3. **Keep the stronger existing FC implementation.** `src/transform.js` and `src/content-json.js` are unchanged. Business tools, parallel calls, truncation, Unicode parsing and existing cache marker placement retain baseline regression coverage. No second JSON parser or duplicate tool stack.
4. **Repeated preparation can amplify randomization.** Nonce detection survives JSON serialization. Whitespace always selects the same eligible system block rather than advancing on replay. Each chained request reuses the original prepared body, so neither FC injection nor sampling jitter runs again.
5. **Do not overwrite explicit client contracts.** Existing FC bypass semantics remain; recovery separately excludes business tools/history, multiple candidates, logprobs, explicit stop sequences, structured output and non-text modalities. Buffered transport alone can still relay those contracts. Refusal/filter termination is retained; no semantic refusal classifier is invented.
6. **Terminal content must not be discarded.** Added regression for one SSE frame carrying both final-tool argument text and finish_reason. The unchanged incremental transform emits both; the new recovery does not buffer and discard SSE terminal frames.
7. **Bounded calls need a single budget and progress check.** Continuation and empty retry share the additional-request counter; maximum is eight. Zero disables extra calls. No-progress stops without changing prior length truncation into success. Optional overlap is Unicode-aware and off by default because intentional repetition is valid.
8. **Accounting must not silently report only the last call.** Numeric usage, including nested cache/reasoning fields, is summed. Missing primary usage reports are flagged even with diagnostics disabled. Buffered SSE includes supplied usage for host accounting. Missing reports stay unknown, not zero. Late HTTP errors retain their error path, and consumed raw-side cost is not refunded by this plugin.
9. **Input/state immutability and state size matter.** Hooks clone JSON state before mutation and tests freeze incoming objects. Only recovery stores a prepared request, bounded below the documented 1 MiB state limit. Growth beyond the budget stops additional calls and preserves the partial outcome. State contains no channel credentials.
10. **Long buffered SSE needs sensible framing.** Ordinary content/reasoning is split at Unicode code point boundaries, 2048 per frame. Reasoning precedes visible content. Logprob-aligned text and business-tool arguments remain whole; normal host limits still apply.
11. **Thought repair must not guess semantics.** Only a leading unclosed block with a unique explicit marker is changed; code examples, nesting, existing closes, refusal/filter and unsupported requests stay untouched. No deletion of analysis, synthetic answer, first-paragraph guess or automatic access to hidden reasoning.
12. **Compatibility claims must match scope.** New controls are native-provider-only, default off except the existing FC path. Provider fallbacks are conditional on downstream support, not a New API channel-retry switch. No claim that a nonce prevents model substitution or FC reduces refusal frequency.

## Implementation size and simplicity

Two focused modules: `stability.js` for option schema, request experiments, marker repair and buffered SSE; `recovery.js` for eligibility, continuation, overlap and accounting. The adapter retains three host hooks and model discovery. No dependency, broad framework, guessed endpoint, cache database, background process, synonym replacement dictionary, arbitrary historical rewriting or extra authentication layer. The optional standalone gateway is not rearchitected.

Necessary checks cover protocol boundaries, explicit caller constraints, billable retry limits and host size limits. There are no catch-and-retry loops around arbitrary upstream errors. Errors surface through the existing converter error path.

## Executed validation

| Suite | Result |
| --- | --- |
| Uploaded V1/V2 baseline | 26/26 passed |
| Repository baseline JavaScript | 125/125 passed |
| Final JavaScript suite | 189/189 passed |
| Python installer suite | 9/9 passed |
| New stability regressions | 60 passed, included above |
| New built-plugin local HTTP/ABI regressions | 4 passed, included above |

The original 125 regressions remain; only two expected release-version strings changed from 2.1.1 to 2.2.0. The new tests cover option validation, off parity, explicit contracts, cache fields, JSON-roundtrip nonce/whitespace behavior, Unicode, refusals/filters, text in terminal frames, empty retry, budgets, no progress, usage, model aliasing, malformed responses, state size, frozen input and SSE framing. The HTTP tests check supplier call counts, host-supplied authorization on every next, original-model routing, no duplicate tool/salt injection and late HTTP errors. CI runs both suites and checks generated bundle drift.

## Limitations and release conditions

No live Gemini calls or efficacy measurements were made; there is no demonstrated refusal-rate or quality improvement. No user New API instance was modified. API behaviour was source-checked and simulated, not exercised in a real New API container, so the minimum supported old release is not asserted. Native mid-stream network continuation is unsupported. Partial billed usage cannot be reconstructed when upstream omits it, and unknown diagnostic fields may be removed by another converter.

Prior to merge: inspect the complete PR diff, verify CI against the exact head, and use the merge endpoint's head SHA guard. Do not force-push main. Deployment remains a separate operator action; activating an older plugin version is the rollback path.
