# Dependent UI 2.3.1 — implementation review

Date: 2026-12-08. Scope: the changes from main `8e5f25dc9b8e2aa22101c078912c388c34297207`. Plan was committed first as `6d07e8d`; this is a separate review phase by the same assistant, not a second person/model approval.

## Findings and disposition

1. **The reported 500 had two causes.** The form displayed incompatible controls and the runtime rejected their retained values. `visibleWhen` now controls the native form; a 12-line pure projection helper applies the same conditions before plugin validation and execution. A preserve request with saved short continuation, empty retry and marker repair stays streaming, performs no recovery and leaves the saved values unchanged. No automatic transport change.
2. **Parent visibility is not transitive in the host.** Every descendant repeats the complete ancestor conditions. A test verifies this property for the whole schema, in addition to the actual host component tests. Disabling processing, FC, guidance, alias publication or a retry budget cannot leave its nested controls visible.
3. **JSON/fields must be exclusive in execution too.** Explicit fields mode ignores stored JSON. Explicit JSON mode does not merge ordinary descriptions and requires a complete extraction contract; it cannot silently fall back to hidden fields. Shared function name/description and the answer extraction key remain visible because the JSON is function.parameters, not the outer function. The output parser and recovery state machine were not changed.
4. **A static new default could break existing channels.** Default legacy mode preserves the previous parameters contract. It shows neither competing editor until the operator chooses one. Existing JSON and field descriptions remain saved and can be edited/restored by selecting the corresponding mode. No database mutation or implicit migration is claimed.
5. **Masking must precede validation.** Inactive malformed plugin inputs no longer block an unrelated mode; active malformed fields still fail. During implementation the helper initially applied parent defaults after caller values; regression testing exposed the priority error and it was corrected before the tested commit. The host's own field type/range validation remains a separate boundary.
6. **Tests must interact with the new state, not assume every field is visible.** Earlier panel tests now select the intended parameter mode and enable the required recovery branch. The false/zero test edits threshold/overlap before setting the budget to zero, then checks that the saved values remain. New tests actually switch, save, reload and execute the saved config.
7. **Keep the implementation small.** One pure settings helper and declarative conditions, no dependency, generic expression engine, frontend replacement, hidden request retry, new service or duplicate parser. There is no runtime code that deletes stored settings. The shared retry budget is visible throughout buffered mode instead of introducing another master switch or unsupported OR expression.

## Actual verification

- Baseline: 273/273 JavaScript and 9/9 Python installer tests.
- This implementation: **290/290 JavaScript and 9/9 Python installer tests**, locally and in the core CI.
- Pinned host: QuantumNous/new-api `6e40d9a639ff048ac4e0ac6634b724a8c16215cb`. Real React form, Yace JSON editor, native submission and host serializers were exercised in jsdom.
- Native panel CI on `a9e149c3aca7bd46f3344bf6c0ff76f133da5290`, run `48062041563`: **53 passed / 2 patch-only tests skipped** on the unmodified host; **54 passed / 1 unpatched-regression test skipped** after the existing decimal patch. All nine newly added dependent-UI tests pass in both stages. The differing skips deliberately select the applicable decimal tests; visibility needs no host patch.
- Core/build CI on that commit: run `48062041541`, success. Downloaded its tested-source artifact and compared every file to the local tree. Exact matching tree: `6d9877c02cd80147cfabf1cf111bdb142cd5edbc`.
- Single-file bundle SHA-256: `9ba333efc471d268c012015979d9cb56d3f4a50c3a65fa652d0fc0a452337657`. Rebuilding and whitespace checks pass.
- The source patch was transferred with a checked SHA-256 through a temporary feature-branch-only importer. Import data and that workflow were removed before review/PR; final workflows are read-only. They are not part of the delivered plugin or main tree.

## Remaining boundaries and release gate

Hidden *saved valid values* are retained; an unsaved invalid JSON draft is not guaranteed to survive the host serializer. The host may reject invalid persisted types before the plugin runs. A host without visibleWhen support must be updated. Legacy is an upgrade compatibility state, not an editor; changing the parameters requires choosing fields or JSON. Existing decimal-input limitations and their separate optional host patch are unchanged.

No production New API instance, database, credential or actual Gemini request was changed or tested. Component tests are not a claim of manual testing in the user's browser. Merge is gated on the exact final PR head's core/build and panel checks; no force push to main. No blocking defect was found in the reviewed scope after the fixes and tests above.
