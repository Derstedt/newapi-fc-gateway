// The native form uses the same sibling conditions. Hidden values remain stored;
// only this request-local view substitutes defaults before validation and use.
export function effectiveSettings(input, properties, parentDefaults = {}) {
  const values = { ...parentDefaults, ...input };
  for (const [key, field] of Object.entries(properties)) {
    values[key] = input[key] === undefined ? field.default : input[key];
  }
  return Object.fromEntries(Object.entries(properties).map(([key, field]) => {
    const active = Object.entries(field.visibleWhen || {}).every(([parent, allowed]) => allowed.includes(values[parent]));
    return [key, active ? values[key] : field.default];
  }));
}
