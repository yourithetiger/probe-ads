/**
 * Timestamped wire trace for the ADS (K/L-line) driver.
 *
 * Every event that touches the line is recorded with a monotonic timestamp
 * (ms since the trace was created or last cleared) so a capture taken on the
 * car can be compared with the timing windows of the KWP1281 / ISO 9141
 * slow init (W1..W4, P1/P2, the 55 ms byte-ack window).
 *
 * Kinds:
 *   TX    byte(s) written to the UART
 *   ECHO  a local echo, when the interface has one (the classic ADS does
 *         not: RXD is clamped while DTR is high)
 *   RX    byte(s) received from the ECU
 *   DTR   DTR level change (logical level, before any inversion):
 *         HIGH = send on K, LOW = listen on K / TXD on L
 *   BREAK TXD held low (break) for the given duration — 5-baud wake bits
 *   BAUD  UART reconfiguration
 *   INFO  free text (state machine steps)
 *   ERR   failure reason
 */

export type AdsTraceKind = "TX" | "ECHO" | "RX" | "DTR" | "BREAK" | "BAUD" | "INFO" | "ERR";

export type AdsTraceEntry = {
  /** Milliseconds since the trace origin (fractional when the clock allows it). */
  readonly t: number;
  readonly kind: AdsTraceKind;
  readonly data?: readonly number[];
  readonly note?: string;
};

export type AdsTraceOptions = {
  /** Clock in ms. Defaults to `performance.now()` when available, else `Date.now()`. */
  readonly now?: () => number;
  /** Ring-buffer size. Oldest entries are dropped past this. Default 20000. */
  readonly maxEntries?: number;
  /** Called with every formatted line as it is recorded (console, logger, UI…). */
  readonly sink?: (line: string, entry: AdsTraceEntry) => void;
};

function defaultNow(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() : Date.now();
}

export function hex(bytes: readonly number[]): string {
  return bytes.map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, "0")).join(" ");
}

export function formatAdsTraceEntry(entry: AdsTraceEntry): string {
  const t = entry.t.toFixed(3).padStart(11, " ");
  const kind = entry.kind.padEnd(5, " ");
  const parts = [t, kind];
  if (entry.data && entry.data.length > 0) parts.push(hex(entry.data));
  if (entry.note) parts.push(entry.note);
  return parts.join("  ");
}

export class AdsTrace {
  private readonly now: () => number;
  private readonly maxEntries: number;
  private sink?: (line: string, entry: AdsTraceEntry) => void;
  private origin: number;
  private entries: AdsTraceEntry[] = [];

  constructor(options: AdsTraceOptions = {}) {
    this.now = options.now ?? defaultNow;
    this.maxEntries = options.maxEntries ?? 20000;
    this.sink = options.sink;
    this.origin = this.now();
  }

  setSink(sink: ((line: string, entry: AdsTraceEntry) => void) | undefined): void {
    this.sink = sink;
  }

  record(kind: AdsTraceKind, data?: readonly number[] | Uint8Array, note?: string): AdsTraceEntry {
    const entry: AdsTraceEntry = {
      t: this.now() - this.origin,
      kind,
      data: data ? Array.from(data, (b) => b & 0xff) : undefined,
      note
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
    this.sink?.(formatAdsTraceEntry(entry), entry);
    return entry;
  }

  tx(data: readonly number[] | Uint8Array, note?: string): void {
    this.record("TX", data, note);
  }

  echo(data: readonly number[] | Uint8Array, ok: boolean, note?: string): void {
    this.record("ECHO", data, note ? `${ok ? "OK" : "MISMATCH"} ${note}` : ok ? "OK" : "MISMATCH");
  }

  rx(data: readonly number[] | Uint8Array, note?: string): void {
    this.record("RX", data, note);
  }

  dtr(level: boolean, note?: string): void {
    this.record("DTR", undefined, `${level ? "HIGH" : "LOW"}${note ? " " + note : ""}`);
  }

  breakLow(durationMs: number, note?: string): void {
    this.record("BREAK", undefined, `${durationMs} ms${note ? " " + note : ""}`);
  }

  baud(baudRate: number, note?: string): void {
    this.record("BAUD", undefined, `${baudRate}${note ? " " + note : ""}`);
  }

  info(note: string, data?: readonly number[] | Uint8Array): void {
    this.record("INFO", data, note);
  }

  error(note: string, data?: readonly number[] | Uint8Array): void {
    this.record("ERR", data, note);
  }

  getEntries(): readonly AdsTraceEntry[] {
    return this.entries.slice();
  }

  /** Whole trace as text, one line per event, ready to save as a .txt file. */
  format(): string {
    return this.entries.map(formatAdsTraceEntry).join("\n");
  }

  clear(): void {
    this.entries = [];
    this.origin = this.now();
  }
}
