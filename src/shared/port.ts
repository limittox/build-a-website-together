const MAX_PORT = 65_535;

export function parsePort(
  name: string,
  raw: string | undefined,
  fallback: number,
): number {
  if (raw === undefined || raw.trim() === "") return fallback;

  const normalized = raw.trim();
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`${name} must be an integer between 1 and ${MAX_PORT}.`);
  }

  const value = Number(normalized);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_PORT) {
    throw new Error(`${name} must be an integer between 1 and ${MAX_PORT}.`);
  }
  return value;
}
