import { describe, expect, it } from "vitest";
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
    waitPrecise: async (ms) => {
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
  it("wakes 0x10 on L (DTR low) with one continuous break per zero run", async () => {
    const ecu = makeEcu();
    const { session } = makeSession();
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    // 0x10 LSB first: start 0, 0000, 1, 000, stop → runs 0×5, 1×1, 0×3.
    expect(ecu.breaks).toEqual([
      { ms: 1000, line: "L" },
      { ms: 600, line: "L" }
    ]);
    expect(ecu.bauds[0]).toBe(9600);
  });

  it("can wake on K instead (DTR high), then listens for the sync", async () => {
    const ecu = makeEcu({ wakeLine: "K" });
    const { session } = makeSession({ wakeLine: "K" });
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    expect(ecu.wakeLines).toEqual(["K", "K"]);
    expect(ecu.clampedReads).toBe(0);
  });

  it("an ECU listening on K only does not answer an L wake", async () => {
    const ecu = makeEcu({ wakeLine: "K" });
    const { session } = makeSession();
    await expect(session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01]))).rejects.toMatchObject({
      code: "IFH-0009"
    });
  });

  it("sends every byte on K with DTR high and drops DTR before reading", async () => {
    const ecu = makeEcu();
    const { session } = makeSession();
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    expect(ecu.writes.length).toBeGreaterThan(5);
    expect(ecu.writes.every((w) => w.dtr)).toBe(true);
    expect(ecu.clampedReads).toBe(0);
    // DTR toggles high/low around each byte.
    const highs = ecu.dtrChanges.filter((d) => d).length;
    expect(highs).toBe(ecu.writes.length);
  });

  it("sendLine L keeps DTR low and sends on L (ECU that takes data on L)", async () => {
    const ecu = makeEcu({ dataOnL: true });
    const { session } = makeSession({ sendLine: "L" });
    const answer = await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    expect(answer[2]).toBe(0xfc);
    expect(ecu.writes.every((w) => !w.dtr)).toBe(true);
  });

  it("holds DTR for the byte time + dtrHoldMs after each write", async () => {
    const waits: number[] = [];
    const ecu = makeEcu();
    const { session } = makeSession({
      waitPrecise: async (ms) => {
        waits.push(ms);
      },
      timing: { keepAliveMs: 0, dtrHoldMs: 0.5 }
    });
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    // 10 bits at 9600 = 1.0417 ms + 0.5
    expect(waits[0]).toBeCloseTo(1.5417, 3);
  });

  it("answers ~KW2 after W4, collects key bytes and ID blocks", async () => {
    const ecu = makeEcu({ kw1: 0x81, kw2: 0x8a, idBlocks: [[0xf6, 0x41], [0xf6, 0x42]] });
    const { session, trace } = makeSession();
    await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
    expect(ecu.writes[0].byte).toBe(0x75); // ~0x8A
    expect(Array.from(session.getKeyBytes())).toEqual([
      0x01, 0x0a, 0x09, 0x03,
      0x04, 0x01, 0xf6, 0x41, 0x03,
      0x04, 0x03, 0xf6, 0x42, 0x03
    ]);
    const lines = trace.format();
    expect(lines).toMatch(/DTR\s+HIGH send on K\n.*TX\s+75\s+~KW2\n.*DTR\s+LOW listen on K/);
    expect(lines).not.toMatch(/ECHO/);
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

  it("fails with IFH-0009 when nobody answers the wake", async () => {
    const ecu = new FakeAdsEcu({ silent: true });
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

  describe("echo mode (R14 removed, DTR fixed high after the wake)", () => {
    it("wakes on L, raises DTR once and keeps it high, checks every echo", async () => {
      const ecu = makeEcu({ echo: true });
      const { session, trace } = makeSession({ echo: true });
      const answer = await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
      expect(answer[2]).toBe(0xfc);
      expect(ecu.wakeLines).toEqual(["L", "L"]);
      // DTR: low for the wake, then high once, never toggled per byte.
      expect(ecu.dtrChanges).toEqual([false, true]);
      expect(ecu.writes.every((w) => w.dtr)).toBe(true);
      expect(trace.format()).toMatch(/TX\s+75\s+~KW2\n.*ECHO\s+75\s+OK/);
    });

    it("works with the wake on K too", async () => {
      const ecu = makeEcu({ echo: true, wakeLine: "K" });
      const { session } = makeSession({ echo: true, wakeLine: "K" });
      await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01, 0x33]));
      expect(ecu.dtrChanges).toEqual([false, true]); // idle low, then high for good
    });

    it("says R14 may still be fitted when nothing is received with DTR high", async () => {
      const ecu = makeEcu({ echo: false });
      const { session } = makeSession({ echo: true });
      const err = await session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01])).catch((e) => e);
      expect(err.code).toBe("IFH-0009");
      expect(err.message).toMatch(/R14/);
    });

    it("fails with IFH-0003 on an echo mismatch", async () => {
      const ecu = makeEcu({ echo: true, corruptEchoAt: 0 });
      const { session, trace } = makeSession({ echo: true });
      await expect(session.transmit(ecu, Uint8Array.from([0x04, 0x00, 0x01]))).rejects.toMatchObject({
        code: "IFH-0003"
      });
      expect(trace.format()).toMatch(/ECHO\s+74\s+MISMATCH/);
    });
  });
});
