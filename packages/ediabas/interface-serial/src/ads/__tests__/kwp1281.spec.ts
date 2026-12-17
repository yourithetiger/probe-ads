import { describe, expect, it } from "vitest";
import { AdsError } from "../errors.js";
import { Kwp1281Session, type Kwp1281SessionOptions } from "../kwp1281.js";
import { AdsTrace } from "../trace.js";
import { FakeAdsEcu, type FakeEcuOptions } from "./fakeAdsEcu.js";

function makeSession(extra: Partial<Kwp1281SessionOptions> = {}) {
  let clock = 0;
  const trace = new AdsTrace({ now: () => clock });
  const session = new Kwp1281Session({
    wakeAddress: 0x10,
    baudRate: 9600,
    trace,
    timing: { keepAliveMs: 0 },
    delay: async (ms) => {
      clock += Math.max(0, ms);
    },
    now: () => clock,
    ...extra
  });
  return { session, trace, elapsed: () => clock, advance: (ms: number) => (clock += ms) };
}

function makeEcu(options: FakeEcuOptions = {}) {
  return new FakeAdsEcu({
    respond: (title, data) => (title === 0x01 ? [0xfc, 0x11, 0x22, ...data] : [0x0a]),
    ...options
  });
}

describe("Kwp1281Session over ADS", () => {
  it("wakes 0x10 with one continuous break per zero run and DTR held high", async () => {
    const ecu = makeEcu();
    const { session } = makeSession();
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    // 0x10 LSB first: start 0, 0000, 1, 000, stop → runs 0×5, 1×1, 0×3.
    expect(ecu.breaks).toEqual([1000, 600]);
    expect(ecu.dtr).toEqual([true]);
    expect(ecu.bauds[0]).toBe(9600);
  });

  it("answers ~KW2 after W4, collects key bytes and ID blocks", async () => {
    const ecu = makeEcu({ kw1: 0x81, kw2: 0x8a, idBlocks: [[0xf6, 0x41], [0xf6, 0x42]] });
    const { session, trace } = makeSession();
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    expect(ecu.writes[0]).toBe(0x75); // ~0x8A
    expect(Array.from(session.getKeyBytes())).toEqual([
      0x01, 0x0a, 0x09, 0x03,
      0x04, 0x01, 0xf6, 0x41, 0x03,
      0x04, 0x03, 0xf6, 0x42, 0x03
    ]);
    const lines = trace.format();
    expect(lines).toMatch(/TX\s+75\s+~KW2/);
    expect(lines).toMatch(/ECHO\s+75\s+OK/);
    expect(lines).toMatch(/RX\s+55\s+sync\?/);
  });

  it("sends the request block, checks ECU acks, returns the answer block", async () => {
    const ecu = makeEcu();
    const { session } = makeSession();
    const answer = await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    const sent = ecu.testerBlocks.find((b) => b[2] === 0x01);
    expect(sent).toBeDefined();
    expect(sent![0]).toBe(0x04);
    expect(answer[0]).toBe(0x06);
    expect(answer[2]).toBe(0xfc);
    expect(Array.from(answer.slice(3))).toEqual([0x11, 0x22, 0x33, 0x03]);
    expect(session.isEcuConnected()).toBe(true);
  });

  it("keeps the link for the next request without waking again", async () => {
    const ecu = makeEcu();
    const { session } = makeSession();
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x44]));
    expect(ecu.wakeCount).toBe(1);
  });

  it("accepts an ISO 9141-2 ~address confirmation before the first block", async () => {
    const ecu = makeEcu({ confirmAddress: true });
    const { session, trace } = makeSession();
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    expect(trace.format()).toMatch(/~address 0xEF/);
  });

  it("retries the wake at 10400 when the sync read at 9600 says so", async () => {
    const ecu = makeEcu({ ecuBaud: 10400 });
    const { session, elapsed } = makeSession();
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    expect(session.getBaudRate()).toBe(10400);
    expect(ecu.wakeCount).toBe(2);
    expect(elapsed()).toBeGreaterThanOrEqual(2600);
  });

  it("fails with IFH-0018 when there is no local echo (ADS not powered)", async () => {
    const ecu = makeEcu({ echo: false });
    const { session } = makeSession();
    await expect(session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]))).rejects.toMatchObject({
      code: "IFH-0018"
    });
  });

  it("fails with IFH-0003 on an echo mismatch", async () => {
    const ecu = makeEcu({ corruptEchoAt: 0 });
    const { session, trace } = makeSession();
    const err = await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01])).catch((e) => e);
    expect(err).toBeInstanceOf(AdsError);
    expect(trace.format()).toMatch(/ECHO\s+74\s+MISMATCH/);
  });

  it("fails with IFH-0009 when nobody answers the wake", async () => {
    const ecu = new FakeAdsEcu({ ecuBaud: 9600 });
    // Never answer: pretend the ECU is on neither speed.
    (ecu as unknown as { emitSyncIfWaking: () => void }).emitSyncIfWaking = () => {};
    const { session } = makeSession();
    await expect(session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01]))).rejects.toMatchObject({
      code: "IFH-0009"
    });
  });

  it("finish() sends end output (0x06) and drops the link", async () => {
    const ecu = makeEcu();
    const { session } = makeSession();
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    await session.finish();
    expect(ecu.ended).toBe(true);
    expect(session.isEcuConnected()).toBe(false);
  });

  it("idle() does nothing while the link was used less than 500 ms ago", async () => {
    const ecu = makeEcu();
    const { session } = makeSession();
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    const before = ecu.testerBlocks.length;
    await session.idle(); // too soon: nothing
    expect(ecu.testerBlocks.length).toBe(before);
  });

  it("idle() sends an ACK block after 500 ms of silence and stays connected", async () => {
    const ecu = makeEcu();
    const { session, advance } = makeSession();
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    const before = ecu.testerBlocks.length;
    advance(600);
    await session.idle();
    expect(ecu.testerBlocks.length).toBe(before + 1);
    expect(ecu.testerBlocks.at(-1)![2]).toBe(0x09);
    expect(session.isEcuConnected()).toBe(true);
    const answer = await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x55]));
    expect(answer[2]).toBe(0xfc);
  });
});
