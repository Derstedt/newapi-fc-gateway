# Dependent channel settings — plan and pre-implementation review

Date: 2026-12-08. Baseline: main `8e5f25dc9b8e2aa22101c078912c388c34297207` (2.3.0), tree `8db386d69cb3e18e856f1258bd1d5be152faa9ad`. The uploaded source archive reproduces this exact tree. Baseline: 273 JavaScript tests and 9 Python installer tests pass.

## Problem and source contract

The user encountered `Continuation, empty retry and thought repair require transport=buffered` after retaining recovery settings in real-time mode. All 31 fields were unconditionally visible. They request mutually exclusive forms, including ordinary parameter fields versus complete parameter JSON.

Use the existing native channel form, not a replacement UI. Pinned host: QuantumNous/new-api `6e40d9a639ff048ac4e0ac6634b724a8c16215cb`. Its `pluginkit/config_schema.go`, `web/src/features/task-plugins/lib/request-plugins.ts`, and `channel-plugin-config-fields.tsx` support `visibleWhen` with AND across sibling fields and OR within each allowed-value array. Hidden values remain saved; the hint does not change runtime behaviour or backend validation. Therefore hiding alone cannot fix this bug. Runtime must normalize inactive settings before validating/using them, without mutating saved configuration.

## Design

1. Declare full ancestor conditions in native `visibleWhen`. Processing off hides all processing controls, but not independent alias publication. FC off hides tool declaration, parameter mode, guidance and business-tool strategy. Guidance off hides its text/role/position. Disabled alias publication hides alias rules/affixes; suffix off hides suffix text.
2. Preserve transport hides all recovery/repair controls. Buffered transport first exposes an additional-request budget; budget 0 hides continuation and empty retry. Only a non-off continuation exposes overlap and continuation prompt; only `short` exposes its threshold. The shared budget remains available in buffered mode even when both recovery policies are off, avoiding unsupported cross-field OR logic or redundant master switches. Repair is independent of retry budget.
3. Add `fc_parameters_mode`: `fields` (ordinary parameter name/description, ignore stored JSON), `json` (complete function.parameters JSON, hide ordinary description, no fallback to hidden fields), and default `legacy` (keep the existing parameter contract until the operator chooses an editing mode). Legacy shows neither competing editor and is explicitly labeled as upgrade compatibility. This is necessary because host defaults are static and the plugin cannot rewrite channel database records or derive a UI default from an object. It preserves existing custom schemas on upload without silently resetting them.
4. Tool name/description and the top-level answer extraction key are shared controls: a parameters JSON does not define the outer function name and the decoder still needs the selected key. Clearly distinguish these from the ordinary parameter description. JSON mode requires a nonempty valid extraction contract; switching back to fields ignores an invalid/old JSON contract. Legacy intentionally uses the previously saved contract, not a new editing mode.
5. Share a small pure effective-settings helper with the same visibility conditions for stability and tool fields. Apply inactive defaults before validation. Resolve legacy parameter mode before projecting effective tool settings. Do not delete persisted values, execute templates, change sampling, or silently switch preserve into buffered.
6. Keep existing FC parser, stream conversion, recovery state machine and business-tool protections unchanged. Handle inactive alias and with_tools values before alias normalization. New version 2.3.1; rebuild the single-file plugin. No new dependency, service or host patch for visibility; the separate existing decimal-input caveat remains.

## Validation

- Exact screenshot configuration: preserve + saved short/empty/repair must succeed, stream upstream, issue one call, and not repair or recover. Re-enable buffered to restore saved values.
- Full dependency matrix, ancestor conditions, metadata references, default visibility, inactive invalid values, active invalid values, immutable config, alias publication/suffix and master/FC/guidance toggles.
- Parameter modes with conflicting saved editors, renamed answer keys, custom JSON response projection, cache/no-op compatibility, legacy config/default parity and request-state serialization.
- Real pinned host React form: actually switch dropdowns/toggles, assert controls are absent, save with its serializer, reload, confirm retained values and execute the saved config with the built plugin. Do not replace host renderer or mock visibleWhen.
- Existing core/installer tests, both unpatched/patched host panel stages, reproducible build and full diff review. Record discovered failures and limitations rather than claiming production validation.

## Separate pre-implementation review

Same assistant, separate review pass; not an independent person/model approval.

Issues considered: hiding without runtime masking leaves the 500; hidden parent rules are not transitive in the host; empty JSON must not silently revive hidden fields; a new static `fields` default would break existing custom schemas; shared retry budget needs OR but host supports only AND predicates; models/affixes remain relevant when processing is off; hidden malformed saved values can still be rejected by the host before plugin code. Decisions above address plugin-controlled cases. Backend schema validation of malformed persisted types is a host boundary, not something visibleWhen overrides. Actual component and runtime tests are release gates. Plan approved for implementation, with post-implementation findings recorded before PR merge.
