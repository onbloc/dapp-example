export const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export const label = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= 200;
export const unsigned = (value: unknown): value is string => typeof value === 'string' && /^(?:0|[1-9]\d{0,77})$/.test(value);

/** Unix time in milliseconds. A date without a zone would be read in the browser's own zone, so it is refused. */
export const zonedTime = (value: unknown): number | undefined => {
  const time = typeof value === 'string' && /T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
  return Number.isNaN(time) ? undefined : time;
};

/** The artifact of a successful tool result. Answer text and tool content are never a source. */
export function toolArtifact(message: unknown): Record<string, unknown> | undefined {
  const tool = record(message);
  return tool?.type === 'tool' && tool.status !== 'error' ? record(tool.artifact) : undefined;
}

/** Converts base units without going through a floating point number. */
export function formatUnits(amount: string, decimals: number): string {
  const digits = amount.padStart(decimals + 1, '0');
  const fraction = decimals ? digits.slice(-decimals).replace(/0+$/, '') : '';
  const whole = decimals ? digits.slice(0, -decimals) : digits;
  return fraction ? `${whole}.${fraction}` : whole;
}
