# Native channel panel audit and implementation plan

Baseline: `f8117d9308243e8b3b233a91d5d1ae5c97333170` (2.2.0).
Target: 2.2.1. Scope: the existing type-61 provider channel's native create/edit panel, not an extra web application, a JSON-only configuration file, or a change to the user's running server.

## Source inspection before implementation

All 19 existing options are already exposed through `meta.channelConfig.properties`; the previous release did not omit the schema mapping. However, declaration alone is not a test of the rendered editor and saved values. Enum captions, defaults, dependencies and risk descriptions need to be readable in the panel itself.

Host reference pinned for reproducible tests: QuantumNous/new-api `6e40d9a639ff048ac4e0ac6634b724a8c16215cb`:

- `web/src/features/channels/components/drawers/channel-plugin-config-fields.tsx`: the channel editor reads `plugin_config`, derives a typed draft and renders RequestPluginConfigForm; absent boolean values display their defaults.
- `web/src/features/task-plugins/components/request-plugin-config-form.tsx` and `request-plugin-config-field.tsx`: booleans become switches, enums select controls, numbers numeric inputs (small integer ranges also sliders), string arrays line editors and strings text fields. Localized descriptions, enumTitles and examples are supported.
- `web/src/features/task-plugins/lib/request-plugins.ts`: an empty text/line/number field is omitted on submission, so the server restores its default. A hidden field retains its value, rather than disabling its behaviour.
- `controller/channel.go`, `pluginkit/config_schema.go` and `relaykit/dto/channel_settings.go`: validate/store channel `plugin_config` and supply it, with defaults, as hook `ctx.config`.

Two concrete editor gaps follow from the empty-field rule: clearing a suffix restores `-fc` rather than expressing an empty suffix, and clearing the model list restores `['*']` rather than expressing no published aliases. Address these with explicit channel-only boolean controls, not magic sentinel strings or a replacement form.

## Changes

1. Keep all existing keys, types and effective defaults. Add localized descriptions, enum captions and useful examples to every editable field. Explain extra request cost, buffered-vs-real-time output, default-on FC, experimental cache loss and exact marker matching in the form itself.
2. Add `publish_aliases` (default true) and `suffix_enabled` (default true). The former disables alias publication/acceptance on this channel; the latter makes prefix-only aliases configurable despite the host's blank-field convention. Normalize these only at the native plugin adapter boundary, leaving the standalone gateway unchanged.
3. Keep controls visible and flat. Do not use display-only visibility to pretend an incompatible runtime option has been switched off. Existing buffered-mode prerequisites remain explicit and are validated by the runtime; cross-field checks are not falsely described as channel-save validation.
4. Preserve the FC decoder, recovery implementation, credentials, raw-group isolation and stream protocol. Rebuild the single JS artifact; bump package/plugin version together.
5. Document the exact create/edit navigation and setting persistence. State that installing a plugin does not itself create a channel, that re-opening the drawer after activation refreshes its metadata, and that alias rules require a model-list refresh whereas processing flags do not.

## Validation

- Baseline already rerun locally: 189 JavaScript tests and 9 installer tests pass.
- Add dependency-free schema-to-runtime checks for complete field coverage, defaults, localized labels/captions, false/zero/decimal values, alias toggles and legacy configuration.
- Add a separate CI integration job against the pinned host's **actual** ChannelPluginConfigFields and draft serializer. Use the host's existing React/Vitest toolchain in a separate checkout, not runtime dependencies in this project. Interact with all control types; save, re-open and edit again; feed saved config to the built plugin and assert request/model-list behaviour. Cover explicit false/0, fractional jitter, invalid bounds, clearing back to defaults and the two empty-value fixes.
- Review the real channel save/load path and do not call a component harness a live production UI deployment. No access to the user's New API admin session is assumed.
- Run the full core suite, installer tests, repeat build, whitespace check and exact-head CI. Record review findings and remaining limitations in CHANNEL_PANEL_REVIEW.md.
- Open a PR, review its precise diff/head and merge only after the checks pass. Do not force-push main or deploy the artifact automatically.

## Separate pre-implementation review

A separate review pass by the same assistant, not independent-person/model approval.

Checked risks: duplicate config sources; changing existing defaults; clearing a field unexpectedly re-enabling aliases; hidden stale options; mixing panel helpers into FC logic; claiming an isolated React test is a deployed server test; modifying public API fields just to satisfy frontend widgets.

Disposition: keep the schema as the panel definition, preserve old configuration defaults, add only two explicit boolean controls, avoid conditional hiding, isolate channel normalization, exercise the host component and serializer, and document test boundaries. Approved for implementation subject to the actual host integration tests. Any additional host incompatibility discovered during testing must be recorded before merge.
