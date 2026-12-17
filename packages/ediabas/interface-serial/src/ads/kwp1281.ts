/**
 * EDIABAS concept 2 (ISO 9141 / KWP1281) over an ADS interface.
 *
 * Port of EdiabasLib `EdInterfaceObd.TransKwp1281` / `InitKwp1281` /
 * `ProcessKwp1281` / `SendKwp1281Block` / `ReceiveKwp1281Block` /
 * `IdleKwp1281` / `FinishKwp1281` (non auto-mode path), adapted to a
 * dumb FTDI + ADS breadboard:
 *
 *   - wake-up: 5-baud address with UART break on TXD, DTR held high and
 *     fixed for the whole session (it never toggles per byte);
 *   - every byte we send comes back as a local echo, which is read and
 *     checked before waiting for the ECU (see `AdsLine`);
 *   - the sync byte decides the speed: 0x55 at the current baud is
 *     accepted, a byte matching `(b & 0x87) == 0x85` read at 9600 means
 *     the ECU talks 10400 and the wake is retried at 10400 (Web Serial
 *     cannot change baud fast enough to catch KW1 on the same wake);
 *   - after KW2 we wait W4 (40 ms) and send ~KW2. Some ECUs then send
 *     ~address (ISO 9141-2 style); it is accepted and logged, otherwise
 *     the first byte is the length of the first KWP1281 block.
 *
 * Block format (both directions): [len, counter, title, data…, 0x03]
 * where `len` counts every byte except the final 0x03. Each byte except
 * the final 0x03 is acknowledged by the receiver with its complement.
 */

import type { SerialTransport } from "../types.js";
import { AdsLine, hexByte } from "./adsLine.js";
import { AdsError } from "./errors.js";
import { AdsTrace } from "./trace.js";

export const KWP1281_ACK = 0x09;
export const KWP1281_NACK = 0x0a;
export const KWP1281_END_OUTPUT = 0x06;
export const KWP1281_BLOCK_END = 0x03;

export type Kwp1281Timing = {
  /** 5-baud bit time. ISO 9141: 200 ms. */
  bitTimeMs: number;
  /** W4: delay between KW2 and ~KW2. EdiabasLib uses 40 ms (ISO window 25..50). */
  w4Ms: number;
  /** Max wait for each ECU byte inside a block (EdiabasLib `Kwp1281ByteTimeout`). */
  byteTimeoutMs: number;
  /** Extra receive budget for USB-serial latency (EdiabasLib `ObdAddRecTimeout`). */
  addRecTimeoutMs: number;
  /** Budget for reading back our own echo. */
  echoTimeoutMs: number;
  /** Max wait for the 2 key bytes after sync. */
  keyByteTimeoutMs: number;
  /** Pause before each block we send (EdiabasLib sleeps 50 ms). */
  interBlockDelayMs: number;
  /** Min quiet time between two wake attempts (EdiabasLib `Kwp1281InitDelay`). */
  initDelayMs: number;
  /** Delay before retrying a block whose ack was wrong. */
  errorDelayMs: number;
  /** Keep-alive period (ACK block exchange when idle). 0 disables the timer. */
  keepAliveMs: number;
};

export const DEFAULT_KWP1281_TIMING: Kwp1281Timing = {
  bitTimeMs: 200,
  w4Ms: 40,
  byteTimeoutMs: 55,
  addRecTimeoutMs: 20,
  echoTimeoutMs: 250,
  keyByteTimeoutMs: 500,
  interBlockDelayMs: 50,
  initDelayMs: 2600,
  errorDelayMs: 150,
  keepAliveMs: 500
};

export type Kwp1281SessionOptions = {
  /** CommParameter[2]: 5-baud wake address (DDE 2.1: 0x10). */
  wakeAddress: number;
  /** CommParameter[1]: preferred baud. 9600 or 10400; the other one is tried too. */
  baudRate?: number;
  /** CommParameter[5]: ParTimeoutStd, used as the W1 budget for the sync byte. */
  timeoutStdMs?: number;
  /** Invert DTR (breadboards that drive the L-line enable through an inverter). */
  invertDtr?: boolean;
  /** Wake retries per baud before giving up. Default 1. */
  wakeAttemptsPerBaud?: number;
  trace?: AdsTrace;
  timing?: Partial<Kwp1281Timing>;
  delay?: (ms: number) => Promise<void>;
  now?: () => number;
};

const SUPPORTED_BAUDS = [9600, 10400] as const;
const MAX_BLOCK_RESTARTS = 3;
const MAX_WAIT_FOR_ACK = 1000;

function defaultDelay(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));
}

export class Kwp1281Session {
  readonly trace: AdsTrace;
  readonly wakeAddress: number;
  private readonly preferredBaud: number;
  private readonly timeoutStdMs: number;
  private readonly invertDtr: boolean;
  private readonly wakeAttemptsPerBaud: number;
  private readonly timing: Kwp1281Timing;
  private readonly delay: (ms: number) => Promise<void>;
  private readonly now: () => number;

  private transport: SerialTransport | null = null;
  private line: AdsLine | null = null;
  private ecuConnected = false;
  private blockCounter = 0;
  private lastCmd = 0x00;
  private sendNack = false;
  private lastCommAt: number | null = null;
  private keyBytes: Uint8Array = new Uint8Array(0);
  private currentBaud = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: Kwp1281SessionOptions) {
    this.wakeAddress = options.wakeAddress & 0xff;
    const baud = options.baudRate ?? 9600;
    this.preferredBaud = baud === 10400 ? 10400 : 9600;
    this.timeoutStdMs = options.timeoutStdMs && options.timeoutStdMs > 0 ? options.timeoutStdMs : 300;
    this.invertDtr = options.invertDtr ?? false;
    this.wakeAttemptsPerBaud = Math.max(1, options.wakeAttemptsPerBaud ?? 1);
    this.trace = options.trace ?? new AdsTrace();
    this.timing = { ...DEFAULT_KWP1281_TIMING, ...options.timing };
    this.delay = options.delay ?? defaultDelay;
    this.now = options.now ?? (() => Date.now());
  }

  isEcuConnected(): boolean {
    return this.ecuConnected;
  }

  getKeyBytes(): Uint8Array {
    return this.keyBytes.slice();
  }

  getBaudRate(): number {
    return this.currentBaud;
  }

  /**
   * Send one request block (SGBD layout `[len, cnt, title, data…]`, the
   * counter byte is overwritten) and return the answer blocks, each as
   * `[len, cnt, title, data…, 0x03]`, concatenated.
   */
  transmit(transport: SerialTransport, request: Uint8Array, maxAnswerBlocks = 1): Promise<Uint8Array> {
    return this.exclusive(async () => {
      this.attach(transport);
      if (!this.ecuConnected) {
        await this.establish();
      }
      return this.process(Array.from(request), false, Math.max(1, maxAnswerBlocks));
    });
  }

  /** Send "end output" and drop the link. Best effort, never throws. */
  finish(): Promise<void> {
    this.stopKeepAlive();
    return this.exclusive(async () => {
      if (!this.ecuConnected || !this.line) return;
      try {
        await this.process([0x03, 0x00, KWP1281_END_OUTPUT], true, 1);
      } catch (error) {
        this.trace.error(`finish failed: ${(error as Error).message}`);
      } finally {
        this.ecuConnected = false;
      }
    });
  }

  /** One keep-alive exchange if the link has been idle long enough. */
  idle(): Promise<void> {
    return this.exclusive(async () => {
      if (!this.ecuConnected || !this.line) return;
      if (this.lastCommAt !== null && this.now() - this.lastCommAt < 500) return;
      try {
        await this.sendBlock([0x03, this.nextCounter(), KWP1281_ACK], false);
        const block = await this.receiveBlock(0, false);
        this.blockCounter = (this.blockCounter + 1) & 0xff;
        this.lastCmd = block[2] ?? 0;
      } catch (error) {
        this.ecuConnected = false;
        this.stopKeepAlive();
        this.trace.error(`keep-alive failed: ${(error as Error).message}`);
      }
    });
  }

  startKeepAlive(): void {
    if (this.keepAliveTimer || this.timing.keepAliveMs <= 0) return;
    this.keepAliveTimer = setInterval(() => {
      void this.idle();
    }, this.timing.keepAliveMs);
  }

  stopKeepAlive(): void {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  // ---------------------------------------------------------------------------

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private attach(transport: SerialTransport): void {
    if (this.transport === transport && this.line) return;
    this.transport = transport;
    this.line = new AdsLine(transport, this.trace, {
      echoTimeoutMs: this.timing.echoTimeoutMs,
      invertDtr: this.invertDtr,
      delay: this.delay
    });
  }

  private nextCounter(): number {
    const value = this.blockCounter & 0xff;
    this.blockCounter = (this.blockCounter + 1) & 0xff;
    return value;
  }

  private markComm(): void {
    this.lastCommAt = this.now();
  }

  private async establish(): Promise<void> {
    const line = this.requireLine();
    this.sendNack = false;
    this.keyBytes = new Uint8Array(0);

    const bauds = [this.preferredBaud, ...SUPPORTED_BAUDS.filter((b) => b !== this.preferredBaud)];
    let lastError: Error | null = null;
    let first = true;
    for (let i = 0; i < bauds.length; i += 1) {
      const baud = bauds[i];
      for (let attempt = 0; attempt < this.wakeAttemptsPerBaud; attempt += 1) {
        if (!first || this.lastCommAt !== null) {
          await this.waitInitDelay();
        }
        first = false;
        try {
          const result = await this.wakeAt(line, baud);
          if (result === "retry-10400") {
            const idx = bauds.indexOf(10400);
            if (idx > i) {
              // Jump straight to 10400.
              i = idx - 1;
            }
            lastError = new AdsError("IFH-0009", "sync byte says 10400 baud");
            break;
          }
          await this.initBlocks();
          this.startKeepAlive();
          return;
        } catch (error) {
          lastError = error as Error;
          this.trace.error(`wake at ${baud} failed: ${lastError.message}`);
          this.markComm();
          if (error instanceof AdsError && (error.code === "IFH-0018" || error.code === "IFH-0003")) {
            // Local echo missing or wrong: the interface itself is at fault,
            // another speed will not help.
            this.ecuConnected = false;
            throw error;
          }
        }
      }
    }
    this.ecuConnected = false;
    throw lastError ?? new AdsError("IFH-0009", "ECU did not wake up");
  }

  private async waitInitDelay(): Promise<void> {
    const since = this.lastCommAt === null ? Infinity : this.now() - this.lastCommAt;
    const wait = this.timing.initDelayMs - since;
    if (wait > 0) {
      this.trace.info(`waiting ${Math.round(wait)} ms before next wake`);
      await this.delay(wait);
    }
  }

  /** Returns "ok" once the ECU accepted ~KW2, "retry-10400" if the sync says so. */
  private async wakeAt(line: AdsLine, baud: number): Promise<"ok" | "retry-10400"> {
    await line.configure(baud, "8N1 (wake)");
    this.currentBaud = baud;
    await line.setDtr(true, "held high for wake and session");
    await line.purge();
    await line.wake5Baud(this.wakeAddress, this.timing.bitTimeMs);
    this.markComm();

    // Sync byte. Break release can leave 0x00 framing bytes in the FIFO:
    // skip them. Budget = stop bit + W1 (ParTimeoutStd) + USB latency.
    const deadline = this.now() + this.timing.bitTimeMs + this.timeoutStdMs + this.timing.addRecTimeoutMs;
    let sync: number | null = null;
    for (;;) {
      const remaining = deadline - this.now();
      if (remaining <= 0) break;
      const b = await line.tryReadByte(remaining, "sync?");
      if (b === null) break;
      if (b === 0x00) {
        this.trace.info("skip 0x00 (break residue)");
        continue;
      }
      sync = b;
      break;
    }
    if (sync === null) {
      throw new AdsError("IFH-0009", "no sync byte after 5-baud wake");
    }
    if (sync !== 0x55) {
      if (baud === 9600 && (sync & 0x87) === 0x85) {
        this.trace.info(`sync 0x${hexByte(sync)} read at 9600 → ECU uses 10400`);
        return "retry-10400";
      }
      throw new AdsError("IFH-0009", `invalid sync byte 0x${hexByte(sync)} at ${baud}`);
    }
    this.trace.info(`sync 0x55 → ${baud} baud`);
    this.markComm();

    const kw1 = await line.readByte(this.timing.keyByteTimeoutMs, "KW1");
    const kw2 = await line.readByte(this.timing.keyByteTimeoutMs, "KW2");
    this.trace.info(`key bytes ${hexByte(kw1)} ${hexByte(kw2)}`);
    this.keyBytes = Uint8Array.from([kw1 & 0x7f, kw2 & 0x7f, 0x09, 0x03]);

    await this.delay(this.timing.w4Ms);
    await line.writeByte(~kw2 & 0xff, "~KW2");
    this.markComm();
    return "ok";
  }

  private async initBlocks(): Promise<void> {
    this.blockCounter = 1;
    this.lastCmd = 0x00;
    const block = await this.receiveBlock(50, true);
    this.lastCmd = block[2] ?? 0;
    this.blockCounter = (this.blockCounter + 1) & 0xff;
    if (this.lastCmd !== KWP1281_ACK) {
      this.appendKeyBytes(block);
    }
    this.ecuConnected = true;
    this.trace.info("ECU connected");
    // Remaining ID blocks are read by the first `process()` (as EdiabasLib).
  }

  private appendKeyBytes(block: readonly number[]): void {
    const merged = new Uint8Array(this.keyBytes.length + block.length);
    merged.set(this.keyBytes, 0);
    merged.set(block, this.keyBytes.length);
    this.keyBytes = merged;
  }

  private async process(
    sendData: number[],
    appendAck: boolean,
    maxRecBlocks: number
  ): Promise<Uint8Array> {
    const received: number[] = [];
    let recBlocks = 0;
    this.sendNack = false;
    let waitToSendCount = 0;
    let waitToSend = true;
    let transmitDone = false;
    let ackStored = false;

    for (;;) {
      let block: number[];
      let sendDataValid = false;
      if (this.sendNack) {
        this.trace.info("send NACK");
        block = [0x03, 0x00, KWP1281_NACK];
      } else {
        if (this.lastCmd === KWP1281_ACK) {
          if (waitToSend) {
            waitToSend = false;
            if (sendData.length > 0) {
              sendDataValid = true;
            } else {
              transmitDone = true;
            }
          } else if (recBlocks > 0) {
            transmitDone = true;
          }
        }
        if (transmitDone) break;
        if (waitToSend) {
          waitToSendCount += 1;
          if (waitToSendCount > MAX_WAIT_FOR_ACK) {
            this.ecuConnected = false;
            throw new AdsError("IFH-0009", "wait for first ACK failed");
          }
        }
        block = sendDataValid ? sendData.slice() : [0x03, 0x00, KWP1281_ACK];
      }

      await this.delay(this.timing.interBlockDelayMs);
      block[1] = this.nextCounter();
      try {
        await this.sendBlock(block, true);
      } catch (error) {
        this.ecuConnected = false;
        throw error;
      }

      if (sendDataValid && sendData.length === 3 && sendData[2] === KWP1281_END_OUTPUT) {
        this.trace.info("end output sent, disconnect");
        this.ecuConnected = false;
        return new Uint8Array(0);
      }

      let answer: number[];
      try {
        answer = await this.receiveBlock(0, false);
      } catch (error) {
        this.ecuConnected = false;
        throw error;
      }
      this.blockCounter = (this.blockCounter + 1) & 0xff;
      this.lastCmd = answer[2] ?? 0;
      if (this.sendNack) continue;

      if (!waitToSend) {
        if (recBlocks === 0 || this.lastCmd !== KWP1281_ACK || (!ackStored && appendAck)) {
          received.push(...answer);
          recBlocks += 1;
          if (this.lastCmd === KWP1281_ACK) ackStored = true;
          if (recBlocks >= maxRecBlocks) transmitDone = true;
        }
      } else if (this.lastCmd !== KWP1281_ACK) {
        // ECU still sending its identification blocks.
        this.appendKeyBytes(answer);
      }
      if (transmitDone) break;
    }
    return Uint8Array.from(received);
  }

  /** Send `[len, cnt, title, data…]` then 0x03, checking the ECU's complement of each byte. */
  private async sendBlock(block: readonly number[], log: boolean): Promise<void> {
    const line = this.requireLine();
    const len = block[0];
    if (log) this.trace.info(`send block`, block.slice(0, len));
    let retries = 0;
    for (;;) {
      let restart = false;
      for (let i = 0; i < len; i += 1) {
        await line.writeByte(block[i]);
        const ack = await line.readByte(this.timing.byteTimeoutMs + this.timing.addRecTimeoutMs, "ack");
        if ((~ack & 0xff) !== (block[i] & 0xff)) {
          this.trace.error(`bad ack ${hexByte(ack)} for ${hexByte(block[i])}`);
          retries += 1;
          if (retries > MAX_BLOCK_RESTARTS) {
            throw new AdsError("IFH-0009", `ECU acknowledged 0x${hexByte(block[i])} with 0x${hexByte(ack)}`);
          }
          await this.delay(this.timing.errorDelayMs);
          restart = true;
          break;
        }
      }
      if (restart) continue;
      await line.writeByte(KWP1281_BLOCK_END, "block end");
      this.markComm();
      return;
    }
  }

  /**
   * Receive one block. `first` accepts an optional ~address byte before the
   * first block (ISO 9141-2 style confirmation after ~KW2).
   */
  private async receiveBlock(addStartTimeoutMs: number, first: boolean): Promise<number[]> {
    const line = this.requireLine();
    this.sendNack = false;
    const byteTimeout = this.timing.byteTimeoutMs + this.timing.addRecTimeoutMs;
    let restarts = 0;
    let allowAddrConfirm = first;
    for (;;) {
      let len = await line.readByte(byteTimeout + addStartTimeoutMs, "block len");
      if (allowAddrConfirm && len === (~this.wakeAddress & 0xff)) {
        this.trace.info(`ECU confirmed with ~address 0x${hexByte(len)}`);
        allowAddrConfirm = false;
        len = await line.readByte(byteTimeout + addStartTimeoutMs, "block len");
      }
      allowAddrConfirm = false;
      const block = [len];
      let restart = false;
      for (let i = 0; i < len; i += 1) {
        await line.writeByte(~block[i] & 0xff);
        const next = await line.tryReadByte(byteTimeout);
        if (next === null) {
          this.trace.error(`block byte ${i + 1}/${len} missing, restart`);
          restart = true;
          break;
        }
        block.push(next);
      }
      if (restart) {
        restarts += 1;
        if (restarts > MAX_BLOCK_RESTARTS) {
          throw new AdsError("IFH-0009", "ECU block incomplete");
        }
        continue;
      }
      this.markComm();
      this.trace.info("recv block", block);
      if (block[len] !== KWP1281_BLOCK_END) {
        this.sendNack = true;
      }
      return block;
    }
  }

  private requireLine(): AdsLine {
    if (!this.line) throw new AdsError("IFH-0041", "ADS session has no transport");
    return this.line;
  }
}
