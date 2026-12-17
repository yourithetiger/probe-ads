import { SerialTimeoutError } from "../errors.js";
import type { SerialTransport } from "../types.js";
import { AdsError } from "./errors.js";
import type { AdsTrace } from "./trace.js";

export type AdsLineOptions = {
  /** Budget for reading back our own byte on the half-duplex K-line. */
  readonly echoTimeoutMs: number;
  /** Breadboards that drive the L-line enable through an inverting stage. */
  readonly invertDtr?: boolean;
  readonly delay: (ms: number) => Promise<void>;
};

/**
 * Byte-level access to an ADS interface behind a plain FTDI cable.
 *
 * The ADS hardware echoes every byte the PC sends (K-line is half duplex and
 * the receiver is never switched off). Each `writeByte` therefore reads the
 * echo back immediately, checks it and records it in the trace, so callers
 * only ever see bytes that came from the ECU.
 */
export class AdsLine {
  private readonly transport: SerialTransport;
  private readonly trace: AdsTrace;
  private readonly options: AdsLineOptions;

  constructor(transport: SerialTransport, trace: AdsTrace, options: AdsLineOptions) {
    this.transport = transport;
    this.trace = trace;
    this.options = options;
  }

  async configure(baudRate: number, note?: string): Promise<void> {
    await this.transport.configure({ baudRate, dataBits: 8, parity: "none", stopBits: 1 });
    this.trace.baud(baudRate, note ?? "8N1");
  }

  async setDtr(level: boolean, note?: string): Promise<void> {
    await this.transport.setDtr(this.options.invertDtr ? !level : level);
    this.trace.dtr(level, note);
  }

  async purge(): Promise<void> {
    await this.transport.purge();
  }

  /**
   * ISO 9141 5-baud wake-up of `address`, generated with UART break on TXD
   * (the ADS breadboard turns TXD low into K and L low while DTR stays high).
   * Consecutive equal bits are merged so a run of zeros is one continuous
   * break with no glitch between bits. Returns at the start of the stop bit,
   * which is when the ECU starts its W1 timer.
   */
  async wake5Baud(address: number, bitTimeMs: number): Promise<void> {
    const bits = [0];
    for (let i = 0; i < 8; i += 1) bits.push((address >> i) & 1);
    // Stop bit (1) is not played here: the line idles high after the last run.
    const runs: Array<{ level: number; count: number }> = [];
    for (const bit of bits) {
      const last = runs[runs.length - 1];
      if (last && last.level === bit) last.count += 1;
      else runs.push({ level: bit, count: 1 });
    }
    this.trace.info(`5-baud wake 0x${(address & 0xff).toString(16).toUpperCase().padStart(2, "0")}`, [address]);
    for (const run of runs) {
      const ms = run.count * bitTimeMs;
      if (run.level === 0) {
        this.trace.breakLow(ms);
        await this.transport.setBreak(ms);
      } else {
        this.trace.info(`TXD high ${ms} ms`);
        await this.options.delay(ms);
      }
    }
    this.trace.info("stop bit (TXD high), waiting for sync 0x55");
  }

  /** Write one byte and consume its local echo. */
  async writeByte(value: number, note?: string): Promise<void> {
    const byte = value & 0xff;
    await this.transport.write(Uint8Array.of(byte));
    this.trace.tx([byte], note);
    let echo: Uint8Array;
    try {
      echo = await this.transport.read(1, this.options.echoTimeoutMs);
    } catch (error) {
      if (error instanceof SerialTimeoutError) {
        this.trace.error(`no echo within ${this.options.echoTimeoutMs} ms`, [byte]);
        throw new AdsError("IFH-0018", `no local echo for 0x${hexByte(byte)} (ADS powered and wired?)`);
      }
      throw error;
    }
    if (echo.length < 1) {
      this.trace.error(`no echo within ${this.options.echoTimeoutMs} ms`, [byte]);
      throw new AdsError("IFH-0018", `no local echo for 0x${hexByte(byte)} (ADS powered and wired?)`);
    }
    const ok = echo[0] === byte;
    this.trace.echo([echo[0]], ok, ok ? undefined : `expected ${hexByte(byte)}`);
    if (!ok) {
      throw new AdsError("IFH-0003", `echo mismatch: sent 0x${hexByte(byte)}, read 0x${hexByte(echo[0])}`);
    }
  }

  /** Read one byte from the ECU. Throws `AdsError(IFH-0009)` on timeout. */
  async readByte(timeoutMs: number, note?: string): Promise<number> {
    const value = await this.tryReadByte(timeoutMs, note);
    if (value === null) {
      this.trace.error(`no byte within ${timeoutMs} ms${note ? " (" + note + ")" : ""}`);
      throw new AdsError("IFH-0009", `ECU did not answer within ${timeoutMs} ms${note ? " (" + note + ")" : ""}`);
    }
    return value;
  }

  /** Read one byte, or `null` on timeout (no trace error). */
  async tryReadByte(timeoutMs: number, note?: string): Promise<number | null> {
    let data: Uint8Array;
    try {
      data = await this.transport.read(1, timeoutMs);
    } catch (error) {
      if (error instanceof SerialTimeoutError) return null;
      throw error;
    }
    if (data.length < 1) return null;
    this.trace.rx([data[0]], note);
    return data[0];
  }
}

export function hexByte(value: number): string {
  return (value & 0xff).toString(16).toUpperCase().padStart(2, "0");
}
