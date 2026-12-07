# Editable FC tool and guidance — plan and pre-implementation review

Baseline: main `332fb92872c2bdb7a1c1efe9d7efc01608510235`, plugin 2.2.1. Target: 2.3.0. The user requests editing the tool parameters and prompts in the native channel panel, with the existing plan/review/test/PR/merge procedure.

## Source findings

`src/transform.js` currently hardcodes the final tool name, description, single content property and leading system instruction. `src/content-json.js` accepts only the literal {"content":"..."} layout. Changing just the declaration would break response conversion. `plugin.js` and the optional gateway share that transform but must both carry the chosen output contract into JSON and SSE decoding. Recovery has a second hardcoded continuation prompt.

The pinned New API host already renders string/textarea, enum, boolean and object/format:json fields in channelConfig. It stores them as plugin_config, applies defaults and passes them to ctx.config. Channel validation checks the schema, not the plugin's request-instance validateConfig hook. Keep the existing decimal-input patch separate: this feature adds no fractional numeric inputs.

References: New API frontend and pluginkit/config_schema.go at `6e40d9a639ff048ac4e0ac6634b724a8c16215cb`; https://ai.google.dev/gemini-api/docs/function-calling (function descriptions and parameter schemas guide calls; provider support for schema keywords varies).

## User-facing contract

Add native controls for FC tool name, tool description, answer parameter name, answer parameter description, optional complete parameters JSON Schema, prompt enable switch, multiline prompt, prompt role (system/user), prompt position (prepend/append), and continuation prompt. Keep existing field names and defaults. Blank inputs use defaults; an explicit prompt switch permits no injected instruction. All settings are channel-local.

The generated default schema remains a single required string and matches the previous payload. A nonempty custom schema replaces it, not an invisible merge. Require an object schema with a declared, required, top-level string answer property matching the configured name. Allow other parameters and nested metadata. Only the designated answer string becomes user-facing content; other arguments are discarded, not mistaken for business tool calls. No full JSON Schema engine or claim that all vendors accept all keywords.

Prompt templates replace only {{tool_name}} and {{content_key}} literally. No evaluation, filesystem access, macro interpreter or hidden appended behavioural instructions. Disable injection separately from FC. Prepend/append is explicit; append can change prefill/message-order semantics and will be documented. The continuation prompt remains separate from the first-turn guidance.

## Implementation

1. Add a small shared tool-configuration module holding defaults, native field metadata and compilation into a final tool, optional instruction and compact response contract. Validate identifiers, types and the minimum extraction contract before upstream calls. Respect explicit client bypasses and tool-name collisions without swallowing a business tool.
2. Replace the fixed header parser with one incremental JSON projection parser. Emit the configured top-level string as it arrives; parse/skip other values without buffering their contents. Validate JSON structure, escapes, surrogate pairs, duplicate/missing answer keys and non-string answers. Preserve strict default rejection of extra properties. Limit nesting; state is plain JSON and does not retain whole answer/schema/prompt text. No second competing FC parser.
3. Pass the compiled contract through request state to response/stream conversion, including buffered next requests and optional gateway SSE. Never re-read mutable channel settings mid-response. Preserve tool cache markers, business-tool identity/order, finish reasons, refusal/filter behaviour and usage.
4. Parameterize the continuation prompt without changing eligibility/budget logic. Reuse existing aliases, recovery, authentication and transport.
5. Update native channel schema, bundle order, version and documentation. Add examples for narrative style and technical answers without promising a particular refusal rate or model identity.

## Review gates

Baseline was actually run: 219 JavaScript tests and 9 installer tests pass. Add default-payload parity tests, every configurable field, disabled/no-op and caller constraints, immutable inputs, custom name collisions, full-schema replacement, multiple/nested extra arguments before/after the answer, escaped/custom keys, Unicode at every split, truncated and malformed JSON, mixed parallel business tools, candidate isolation, serialized state, stable caches, buffered continuation, and bounded parser-state tests. Seeded generated JSON cases compare extracted strings to JSON.parse.

Run the built single-file plugin without Node/browser globals. Extend the pinned host's real React form tests to edit/save/reopen all new controls and pass saved values to the built plugin. JSON-editor tests must exercise the real editor, not replace it with a fake form. Run existing unpatched/patched decimal regression phases. Add local HTTP gateway coverage for the shared contract.

Commit the plan first. Review the implementation as a separate pass after tests, document actual failures/fixes and residual limits, verify deterministic build and exact Git tree, create a PR, inspect exact-head CI, and merge to main only after checks pass. Do not alter the user's running New API or publish secrets. Reviews are separate passes by the same assistant, not another person's approval.

## Separate pre-implementation review

Risks and dispositions: declaration/decoder mismatch -> immutable per-request contract; arbitrary metadata leaking as text -> top-level projection only; large metadata/state -> streaming skip, bounded key comparison and nesting; custom schema falsely advertised as universally supported -> minimum local validation and documented provider boundary; empty UI value restoring defaults -> explicit prompt switch; tool-name collision -> unchanged bypass; stale config during next requests -> stored compiled contract and controls; gateway drift -> update both adapters with shared tests; cache churn -> stable configuration produces stable bytes; continuation guidance still hardcoded -> its own field. No dependencies or generic middleware framework are necessary. Plan approved for implementation subject to the specified tests and post-implementation review.
