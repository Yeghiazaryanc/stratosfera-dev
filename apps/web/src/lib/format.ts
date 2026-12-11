/** "$0.000450" — USD micros with enough precision for single-message costs. */
export function formatUsdMicros(micros: number): string {
  const whole = Math.trunc(micros / 1_000_000);
  const frac = String(micros % 1_000_000).padStart(6, '0');
  return `$${String(whole)}.${frac}`;
}

export function formatInteger(n: number): string {
  return new Intl.NumberFormat('en-US').format(n);
}

export function formatTime(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(
    new Date(iso),
  );
}
