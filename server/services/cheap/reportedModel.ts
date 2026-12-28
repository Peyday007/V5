/** A concrete model ID reported by an adapter. Router aliases and malformed metadata are unknown. */
export function concreteReportedModel(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(value) || /^auto(?:\/|$)/i.test(value)) {
    return undefined;
  }
  return value;
}
