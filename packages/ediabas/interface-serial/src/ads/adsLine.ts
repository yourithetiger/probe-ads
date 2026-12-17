import { SerialTimeoutError } from "../errors.js";
import type { SerialTransport } from "../types.js";
import { AdsError } from "./errors.js";
import type { AdsTrace } from "./trace.js";

/** Which car line a TXD level change reaches (set by DTR on the ADS). */
export type AdsLineSelect = "K" | "L";

export type AdsLineOptions = {
  /** Breadboards that drive DTR through an extra inverting stage. */
  readonly invertDtr?: boolean;
  /**
   * Extra time DTR stays high after the computed end of a byte, before it is
   * dropped to listen (EdiabasLib `ObdDtrTimeCorrCom`, default 0.3 ms).
   */
  readonly dtrHoldMs: number;
  readonly delay: (ms: number) => Promise<void>;
  /**
   * Wait with sub-millisecond intent: used between the end of a write and the
   * DTR drop. Defaults to a short timer plus a busy-wait on the clock.
   */
  readonly waitPrecise: (ms: number) => Promise<void>;
  /**
   * Echo mode: the RXD clamp (Q8 / R14) is removed, so RXD follows K even
   * with DTR high. DTR goes high once after the wake and stays high; every
   * byte sent on K comes back as a local echo, which is read and checked.
   */
  readonly echo?: boolean;
  /** Budget for reading back our own echo (echo mode). Default 250 ms. */
  readonly echoTimeoutMs?: number;
};

/**
 * Byte-level access to a classic BMW ADS interface (FTDI RS232 cable +
 * discrete transistor interface). DTR selects the direction:
 *
 *   DTR high: TXD drives K (pin 20) through Q4/Q5, L is held off (Q7),
 *             RXD is clamped (Q8): nothing is received, not even an echo.
 *   DTR low : K is released and RXD follows K through the comparator
 *             (Q1..Q3); TXD now drives L (pin 15) through Q6.
 *
 * So a byte for the ECU on K is sent with DTR high and DTR is dropped as
 * soon as its stop bit is out, before the ECU starts answering. There is no
 * local echo to read back. A byte on L can be sent with DTR low (the
 * receiver keeps listening to K).
 */
export class AdsLine {
  private readonly transport: SerialTransport;
  private readonly trace: AdsTrace;
  private readonly options: AdsLineOptions;
  private baudRate = 9600;
  private dtr: boolean | null = null;

  constructor(transport: SerialTransport, trace: AdsTrace, options: AdsLineOptions) {
    this.transport = transport;
    this.trace = trace;
    this.options = options;
  }

  async configure(baudRate: number, note?: string): Promise<void> {
    await this.transport.configure({ baudRate, dataBits: 8, parity: "none", stopBits: 1 });
    this.baudRate = baudRate;
    this.trace.baud(baudRate, note ?? "8N1");
  }

  /** Logical DTR (true = transmit on K). Inversion is applied here only. */
  async setDtr(level: boolean, note?: string): Promise<void> {
    if (this.dtr === level) return;
    await this.transport.setDtr(this.options.invertDtr ? !level : level);
    this.dtr = level;
    this.trace.dtr(level, note);
  }

  /** Receive mode: DTR low, RXD follows K. In echo mode RXD always follows K: DTR stays high. */
  async listen(note?: string): Promise<void> {
    if (this.options.echo && this.dtr === true) return;
    await this.setDtr(false, note ?? "listen on K");
  }

  get echoMode(): boolean {
    return this.options.echo ?? false;
  }

  async purge(): Promise<void> {
    await this.transport.purge();
  }

  /**
   * ISO 9141 5-baud wake-up of `address` by UART break on TXD.
   * `line` = "L": DTR low, TXD reaches L only (EdiabasLib concept 2 default).
   * `line` = "K": DTR high, TXD reaches K only; DTR drops at the stop bit so
   * the sync byte can be received.
   * Consecutive equal bits are merged into one continuous break or idle.
   * Returns at the start of the stop bit, with DTR low (listening).
   */
  async wake5Baud(address: number, bitTimeMs: number, line: AdsLineSelect): Promise<void> {
    await this.setDtr(line === "K", `wake on ${line}`);
    const bits = [0];
    for (let i = 0; i < 8; i += 1) bits.push((address >> i) & 1);
    const runs: Array<{ level: number; count: number }> = [];
    for (const bit of bits) {
      const last = runs[runs.length - 1];
      if (last && last.level === bit) last.count += 1;
      else runs.push({ level: bit, count: 1 });
    }
    this.trace.info(`5-baud wake 0x${hexByte(address)} on ${line}`, [address]);
    for (const run of runs) {
      const ms = run.count * bitTimeMs;
      if (run.level === 0) {
        this.trace.breakLow(ms, `${line} low`);
        await this.transport.setBreak(ms);
      } else {
        this.trace.info(`TXD idle ${ms} ms (${line} high)`);
        await this.options.delay(ms);
      }
    }
    if (this.options.echo) {
      // TXD idles high, so raising DTR now drives nothing: K stays released.
      await this.setDtr(true, "stop bit, DTR fixed high (echo mode)");
    } else {
      await this.listen("stop bit, listen for sync");
    }
  }

  /** UART time of `count` bytes at 8N1, in ms. */
  byteTimeMs(count = 1): number {
    return (10 * 1000 * count) / this.baudRate;
  }

  /**
   * Send one byte to the ECU on `line` (default K). For K: DTR high, write,
   * hold for the byte time + `dtrHoldMs`, DTR low. Returns in listen mode.
   */
  async writeByte(value: number, note?: string, line: AdsLineSelect = "K"): Promise<void> {
    const byte = value & 0xff;
    if (this.options.echo) {
      await this.setDtr(true, "send on K");
      await this.transport.write(Uint8Array.of(byte));
      this.trace.tx([byte], note);
      await this.readEcho(byte);
      return;
    }
    if (line === "K") {
      await this.setDtr(true, "send on K");
      await this.transport.write(Uint8Array.of(byte));
      this.trace.tx([byte], note);
      await this.options.waitPrecise(this.byteTimeMs(1) + this.options.dtrHoldMs);
      await this.listen();
    } else {
      await this.listen();
      await this.transport.write(Uint8Array.of(byte));
      this.trace.tx([byte], note ? `${note} (on L)` : "on L");
    }
  }

  private async readEcho(byte: number): Promise<void> {
    const timeout = this.options.echoTimeoutMs ?? 250;
    let echo: Uint8Array;
    try {
      echo = await this.transport.read(1, timeout);
    } catch (error) {
      if (error instanceof SerialTimeoutError) echo = new Uint8Array(0);
      else throw error;
    }
    if (echo.length < 1) {
      this.trace.error(`no echo within ${timeout} ms`, [byte]);
      throw new AdsError("IFH-0018", `no local echo for 0x${hexByte(byte)} (R14 really removed? ADS powered?)`);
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
      this.trace.error(`no byte within ${Math.round(timeoutMs)} ms${note ? " (" + note + ")" : ""}`);
      throw new AdsError(
        "IFH-0009",
        `ECU did not answer within ${Math.round(timeoutMs)} ms${note ? " (" + note + ")" : ""}`
      );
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

/** Short timer then busy-wait: browsers clamp timers to ~1-4 ms. */
export function makeWaitPrecise(now: () => number): (ms: number) => Promise<void> {
  return async (ms: number) => {
    if (ms <= 0) return;
    const end = now() + ms;
    if (ms > 6) {
      await new Promise((resolve) => setTimeout(resolve, ms - 4));
    }
    while (now() < end) {
      /* spin */
    }
  };
}

export function hexByte(value: number): string {
  return (value & 0xff).toString(16).toUpperCase().padStart(2, "0");
}
