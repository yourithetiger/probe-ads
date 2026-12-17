import { SerialTimeoutError } from "../../errors.js";
import type { SerialTransport, SerialTransportConfig } from "../../types.js";

/**
 * Simulated ADS breadboard + KWP1281 ECU for tests.
 *
 * - Every write is echoed (half-duplex K-line), unless `echo` is false.
 * - A setBreak() run marks the start of a 5-baud wake; the next purge()
 *   ends it and queues sync + key bytes (at the ECU baud; read at another
 *   baud the sync comes out as `wrongBaudSync`).
 * - Then the ECU plays KWP1281: sends its ID blocks, acks our bytes with
 *   their complement, answers each tester block through `respond`.
 */
export type FakeEcuOptions = {
  ecuBaud?: 9600 | 10400;
  kw1?: number;
  kw2?: number;
  wakeAddress?: number;
  /** Send ~address after ~KW2 (ISO 9141-2 style). */
  confirmAddress?: boolean;
  /** Identification blocks payloads (title + data), sent before the first ACK. */
  idBlocks?: number[][];
  /** Answer payload (title + data) for a tester block payload. Default: ACK. */
  respond?: (title: number, data: number[]) => number[];
  /** false: TX path dead (no echo, the ECU hears nothing either). */
  echo?: boolean;
  /** Corrupt the echo of the n-th written byte (0-based). */
  corruptEchoAt?: number;
  /** Byte seen when sync 0x55 at 10400 is sampled at 9600. */
  wrongBaudSync?: number;
};

type State = "idle" | "waking" | "keys" | "ecuSending" | "testerSending" | "dead";

export class FakeAdsEcu implements SerialTransport {
  readonly writes: number[] = [];
  readonly breaks: number[] = [];
  readonly dtr: boolean[] = [];
  readonly bauds: number[] = [];
  readonly testerBlocks: number[][] = [];
  wakeCount = 0;

  private rx: number[] = [];
  private state: State = "idle";
  private baud = 9600;
  private readonly opts: Required<Omit<FakeEcuOptions, "respond" | "corruptEchoAt">> &
    Pick<FakeEcuOptions, "respond" | "corruptEchoAt">;
  private counter = 0;
  private outBlock: number[] = [];
  private outPos = 0;
  private pendingId: number[][] = [];
  private inBlock: number[] = [];
  private finished = false;

  constructor(options: FakeEcuOptions = {}) {
    this.opts = {
      ecuBaud: options.ecuBaud ?? 9600,
      kw1: options.kw1 ?? 0x01,
      kw2: options.kw2 ?? 0x8a,
      wakeAddress: options.wakeAddress ?? 0x10,
      confirmAddress: options.confirmAddress ?? false,
      idBlocks: options.idBlocks ?? [[0xf6, 0x32, 0x32, 0x31]],
      respond: options.respond,
      echo: options.echo ?? true,
      corruptEchoAt: options.corruptEchoAt,
      wrongBaudSync: options.wrongBaudSync ?? 0x85
    };
  }

  get ended(): boolean {
    return this.finished;
  }

  async open(): Promise<void> {}
  async close(): Promise<void> {}
  async configure(config: SerialTransportConfig): Promise<void> {
    this.baud = config.baudRate;
    this.bauds.push(config.baudRate);
  }
  async setDtr(value: boolean): Promise<void> {
    this.dtr.push(value);
  }
  async setRts(): Promise<void> {}
  async setBreak(durationMs: number): Promise<void> {
    this.breaks.push(durationMs);
    if (this.state !== "waking") {
      this.state = "waking";
      this.wakeCount += 1;
    }
    // Break residue the driver has to skip.
    this.rx.push(0x00);
  }

  async purge(): Promise<void> {
    this.rx = [];
  }

  /** Called by the driver right after the wake bits: emulate W1 sync. */
  private emitSyncIfWaking(): void {
    if (this.state !== "waking") return;
    this.rx.push(0x00); // residue arriving late (after the purge)
    if (this.baud === this.opts.ecuBaud) {
      this.rx.push(0x55, this.opts.kw1, this.opts.kw2);
      this.state = "keys";
    } else {
      this.rx.push(this.opts.wrongBaudSync, 0xff, 0xff);
      this.state = "dead";
    }
  }

  async write(data: Uint8Array): Promise<void> {
    for (const raw of data) {
      const index = this.writes.length;
      this.writes.push(raw);
      if (this.opts.echo) {
        this.rx.push(index === this.opts.corruptEchoAt ? raw ^ 0x01 : raw);
      }
      this.onTesterByte(raw);
    }
  }

  async read(length: number, _timeoutMs: number): Promise<Uint8Array> {
    if (this.state === "waking") this.emitSyncIfWaking();
    if (this.rx.length === 0) {
      throw new SerialTimeoutError("fake: nothing to read");
    }
    return Uint8Array.from(this.rx.splice(0, length));
  }

  // --- ECU side ---------------------------------------------------------

  private onTesterByte(b: number): void {
    // No echo = our TX never reaches the K-line, so the ECU hears nothing.
    if (!this.opts.echo) return;
    switch (this.state) {
      case "keys":
        if (b === (~this.opts.kw2 & 0xff)) {
          if (this.opts.confirmAddress) this.rx.push(~this.opts.wakeAddress & 0xff);
          this.counter = 0;
          this.pendingId = this.opts.idBlocks.map((p) => p.slice());
          this.startNextEcuBlock();
        }
        return;
      case "ecuSending": {
        // Tester acks the previous ECU byte with its complement.
        const expected = ~this.outBlock[this.outPos - 1] & 0xff;
        if (b !== expected) {
          this.state = "dead";
          return;
        }
        this.emitEcuByte();
        return;
      }
      case "testerSending": {
        this.inBlock.push(b);
        const len = this.inBlock[0];
        if (this.inBlock.length <= len) {
          this.rx.push(~b & 0xff);
          return;
        }
        // Block end 0x03 received.
        const block = this.inBlock.slice(0, len);
        this.inBlock = [];
        this.testerBlocks.push(block);
        this.counter = block[1];
        this.onTesterBlock(block);
        return;
      }
      default:
        return;
    }
  }

  private onTesterBlock(block: number[]): void {
    const title = block[2];
    if (title === 0x06) {
      this.finished = true;
      this.state = "idle";
      return;
    }
    if (this.pendingId.length > 0) {
      this.startNextEcuBlock();
      return;
    }
    const payload = title === 0x09 || !this.opts.respond ? [0x09] : this.opts.respond(title, block.slice(3));
    this.sendEcuBlock(payload);
  }

  private startNextEcuBlock(): void {
    const next = this.pendingId.shift();
    this.sendEcuBlock(next ?? [0x09]);
  }

  private sendEcuBlock(payload: number[]): void {
    this.counter = (this.counter + 1) & 0xff;
    const len = payload.length + 2;
    this.outBlock = [len, this.counter, ...payload, 0x03];
    this.outPos = 0;
    this.state = "ecuSending";
    this.emitEcuByte();
  }

  private emitEcuByte(): void {
    const b = this.outBlock[this.outPos];
    this.outPos += 1;
    this.rx.push(b);
    if (this.outPos >= this.outBlock.length) {
      // 0x03 sent: tester's turn.
      this.state = "testerSending";
      this.inBlock = [];
    }
  }
}
