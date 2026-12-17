import { SerialTimeoutError } from "../../errors.js";
import type { SerialTransport, SerialTransportConfig } from "../../types.js";

/**
 * Simulated classic ADS interface (DTR selects the direction) + KWP1281 ECU.
 *
 *   DTR high: TXD drives K, RXD is clamped (reads see nothing, ECU bytes
 *             produced meanwhile wait until DTR drops: the driver is assumed
 *             to drop DTR before the ECU starts answering).
 *   DTR low : RXD follows K, TXD drives L.
 *
 * There is no local echo. A setBreak() run is a 5-baud wake on K (DTR high)
 * or on L (DTR low); the first read after it (with DTR low) gets the sync
 * and key bytes at the ECU baud (or `wrongBaudSync` at another baud).
 */
export type FakeEcuOptions = {
  ecuBaud?: 9600 | 10400;
  kw1?: number;
  kw2?: number;
  wakeAddress?: number;
  /** Line(s) the ECU watches for the 5-baud address. Default both. */
  wakeLine?: "K" | "L" | "both";
  /** ECU also takes data bytes on L (DTR low). Default false: K only. */
  dataOnL?: boolean;
  /** Send ~address after ~KW2 (ISO 9141-2 style). */
  confirmAddress?: boolean;
  /** Identification blocks payloads (title + data), sent before the first ACK. */
  idBlocks?: number[][];
  /** Answer payload (title + data) for a tester block payload. Default: ACK. */
  respond?: (title: number, data: number[]) => number[];
  /** Byte seen when sync 0x55 at 10400 is sampled at 9600. */
  wrongBaudSync?: number;
  /** ECU dead: never answers the wake. */
  silent?: boolean;
  /** R14 removed: RXD follows K even with DTR high, bytes on K are echoed. */
  echo?: boolean;
  /** Corrupt the echo of the n-th written byte (0-based), echo mode. */
  corruptEchoAt?: number;
};

type State = "idle" | "waking" | "keys" | "ecuSending" | "testerSending" | "dead";

export class FakeAdsEcu implements SerialTransport {
  readonly writes: Array<{ byte: number; dtr: boolean }> = [];
  readonly breaks: Array<{ ms: number; line: "K" | "L" }> = [];
  readonly dtrChanges: boolean[] = [];
  readonly bauds: number[] = [];
  readonly testerBlocks: number[][] = [];
  wakeCount = 0;
  /** Reads attempted while RXD was clamped (DTR high). */
  clampedReads = 0;

  private rx: number[] = [];
  private inFlight: number[] = [];
  private dtr = false;
  private state: State = "idle";
  private wakeLineUsed: "K" | "L" = "L";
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
      wakeLine: options.wakeLine ?? "both",
      dataOnL: options.dataOnL ?? false,
      confirmAddress: options.confirmAddress ?? false,
      idBlocks: options.idBlocks ?? [[0xf6, 0x32, 0x32, 0x31]],
      respond: options.respond,
      wrongBaudSync: options.wrongBaudSync ?? 0x85,
      silent: options.silent ?? false,
      echo: options.echo ?? false,
      corruptEchoAt: options.corruptEchoAt
    };
  }

  get ended(): boolean {
    return this.finished;
  }

  get wakeLines(): Array<"K" | "L"> {
    return this.breaks.map((b) => b.line);
  }

  async open(): Promise<void> {}
  async close(): Promise<void> {}
  async configure(config: SerialTransportConfig): Promise<void> {
    this.baud = config.baudRate;
    this.bauds.push(config.baudRate);
  }
  async setDtr(value: boolean): Promise<void> {
    this.dtr = value;
    this.dtrChanges.push(value);
    if (!value && this.inFlight.length > 0) {
      this.rx.push(...this.inFlight.splice(0));
    }
  }
  async setRts(): Promise<void> {}
  async setBreak(durationMs: number): Promise<void> {
    const line = this.dtr ? "K" : "L";
    this.breaks.push({ ms: durationMs, line });
    if (this.state !== "waking") {
      this.state = "waking";
      this.wakeLineUsed = line;
      this.wakeCount += 1;
    }
  }

  async purge(): Promise<void> {
    this.rx = [];
  }

  private emitSyncIfWaking(): void {
    if (this.state !== "waking") return;
    const heard = this.opts.wakeLine === "both" || this.opts.wakeLine === this.wakeLineUsed;
    if (this.opts.silent || !heard) {
      this.state = "dead";
      return;
    }
    if (this.wakeLineUsed === "K") this.rx.push(0x00); // break residue on RXD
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
      this.writes.push({ byte: raw, dtr: this.dtr });
      const onK = this.dtr;
      if (onK && this.opts.echo) {
        this.rx.push(index === this.opts.corruptEchoAt ? raw ^ 0x01 : raw);
      }
      if (onK || this.opts.dataOnL) this.onTesterByte(raw);
    }
  }

  async read(length: number, _timeoutMs: number): Promise<Uint8Array> {
    if (this.dtr && !this.opts.echo) {
      this.clampedReads += 1;
      throw new SerialTimeoutError("fake: RXD clamped (DTR high)");
    }
    if (this.state === "waking") this.emitSyncIfWaking();
    if (this.rx.length === 0) {
      throw new SerialTimeoutError("fake: nothing to read");
    }
    return Uint8Array.from(this.rx.splice(0, length));
  }

  // --- ECU side ---------------------------------------------------------

  /** ECU output: held while DTR is high (tester still transmitting). */
  private ecuOut(b: number): void {
    if (this.dtr && !this.opts.echo) this.inFlight.push(b);
    else this.rx.push(b);
  }

  private onTesterByte(b: number): void {
    switch (this.state) {
      case "keys":
        if (b === (~this.opts.kw2 & 0xff)) {
          if (this.opts.confirmAddress) this.ecuOut(~this.opts.wakeAddress & 0xff);
          this.counter = 0;
          this.pendingId = this.opts.idBlocks.map((p) => p.slice());
          this.startNextEcuBlock();
        }
        return;
      case "ecuSending": {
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
          this.ecuOut(~b & 0xff);
          return;
        }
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
    this.ecuOut(b);
    if (this.outPos >= this.outBlock.length) {
      this.state = "testerSending";
      this.inBlock = [];
    }
  }
}
