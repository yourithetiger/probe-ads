/**
 * ADS driver failures, tagged with the EDIABAS IFH code they correspond to so
 * the trace and the INPA error text line up with what a real EDIABAS prints.
 *   IFH-0003  transmission error (echo mismatch in echo mode)
 *   IFH-0018  interface error (no local echo in echo mode)
 *   IFH-0009  ECU not responding (no sync, no key bytes, no block, bad ack)
 *   IFH-0041  configuration error
 */
export type AdsErrorCode = "IFH-0003" | "IFH-0009" | "IFH-0018" | "IFH-0041";

export class AdsError extends Error {
  readonly code: AdsErrorCode;

  constructor(code: AdsErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "AdsError";
    this.code = code;
  }
}
