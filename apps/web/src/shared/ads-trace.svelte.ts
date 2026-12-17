/**
 * ADS interface trace (FTDI + ADS breadboard, concept 2 / KWP1281).
 *
 * The SerialInterface records every TX / ECHO / RX / DTR / BREAK event with a
 * timestamp. The last ADS interface stays referenced after a disconnect or a
 * failed wake so the trace can still be saved: that is exactly when it is
 * needed. Lines also go to the logger under category "PROBE.ads" (debug).
 */
import { getLogger } from "@emdzej/probe-logger";

const log = getLogger("PROBE.ads");

type TraceSource = { getAdsTrace(): string; clearAdsTrace(): void };

let source: TraceSource | null = null;
export const adsTrace = $state<{ available: boolean; lines: number }>({ available: false, lines: 0 });

/** Sink handed to `SerialInterface({ ads: { traceSink } })`. */
export function adsTraceSink(line: string): void {
  adsTrace.lines += 1;
  log.debug(line);
}

export function setAdsTraceSource(next: TraceSource): void {
  source = next;
  adsTrace.available = true;
  adsTrace.lines = 0;
}

export function downloadAdsTrace(): void {
  if (!source) return;
  const text = source.getAdsTrace();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const blob = new Blob([text + "\n"], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `probe-ads-trace-${stamp}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
