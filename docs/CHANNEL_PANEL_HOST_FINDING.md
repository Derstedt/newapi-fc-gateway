# Host decimal-input finding and reviewed plan amendment

The native submit regression on pinned New API `6e40d9a639ff048ac4e0ac6634b724a8c16215cb` failed in run 47870631280. The existing 27 widget/serializer tests passed, but `input.checkValidity()` returned false for an edited `sampling_jitter=0.0025`. The host renders a number input with minimum 0 and no step. Native HTML defaults to integer steps; the actual channel form has no `noValidate`. This is a host frontend defect, not a missing plugin field.

A second failure in that run was in our fixture: channel load expects the API's `channel_info`; add that member instead of changing host production code.

## Revised implementation decision

Keep the plugin's numeric field and existing stored values unchanged. Do not convert the setting to a string, silently narrow it to preset values, hide it behind a second override, or try to inject unsupported `step` metadata into the plugin schema. These would break compatibility or create needless configuration machinery.

Include a two-line, source-level host patch under `patches/new-api-decimal-input.patch`. The host's plain and unit-labelled numeric input branches receive `step={field.type === 'integer' ? 1 : 'any'}`. It does not disable bounds/integer validation and does not change backend storage or runtime values. It must be applied to a matching New API source tree and its frontend rebuilt; uploading the plugin alone cannot install a host frontend patch. Do not claim the unpatched panel accepts arbitrary fractional values.

CI first runs the actual unmodified host form and positively demonstrates the known stepMismatch regression, alongside field interactions and channel create/update payload roundtrips. It then applies the explicit patch and runs the full submission suite, including successful decimal input and rejected out-of-range input. Both stages must pass. Keep the exact host revision pinned.

## Separate amendment review

Reviewed the failed assertion, rendered component source, actual channel form submission and the host's permitted schema keywords. There is no supported number-step override in the plugin manifest. A host-layer fix is the smallest correct change and preserves all previous config types and values. Approved subject to passing both unpatched-regression and patched-submit tests. The remaining deployment requirement must be prominently stated in the panel documentation and release report; no user server is modified by this change.
