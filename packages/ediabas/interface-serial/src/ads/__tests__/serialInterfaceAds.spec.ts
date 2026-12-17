import { describe, expect, it } from "vitest";
import { SerialInterface } from "../../SerialInterface.js";
import { FakeAdsEcu } from "./fakeAdsEcu.js";

// Real timers: one full 5-baud wake (2 s) plus the KWP1281 block pauses.
describe("SerialInterface concept 2 over ADS", () => {
  it("routes xsetpar concept 2 + xsend through the KWP1281 session", async () => {
    const ecu = new FakeAdsEcu({
      idBlocks: [[0xf6, 0x44, 0x44, 0x45]],
      respond: (title) => (title === 0x01 ? [0xfc, 0xaa] : [0x0a])
    });
    const lines: string[] = [];
    const iface = new SerialInterface({
      port: "fake",
      transport: ecu,
      ads: { enabled: true, traceSink: (l) => lines.push(l) }
    });
    await iface.connect();
    await iface.setCommParameter([0x0002, 9600, 0x10, 0, 0, 300, 0, 50]);
    expect(iface.hasKwp1281Session()).toBe(true);

    const answer = await iface.rawData(Uint8Array.from([0x03, 0x00, 0x01]));
    expect(Array.from(answer)).toEqual([0x04, answer[1], 0xfc, 0xaa, 0x03]);
    expect(Array.from(iface.getKeyBytes().slice(0, 4))).toEqual([0x01, 0x0a, 0x09, 0x03]);

    // Same parameters again (INITIALISIERUNG re-run): no second wake.
    await iface.setCommParameter([0x0002, 9600, 0x10, 0, 0, 300, 0, 50]);
    await iface.rawData(Uint8Array.from([0x03, 0x00, 0x01]));
    expect(ecu.wakeCount).toBe(1);

    await iface.disconnect();
    expect(ecu.ended).toBe(true);

    const trace = iface.getAdsTrace();
    expect(trace).toMatch(/DTR\s+LOW/);
    expect(trace).toMatch(/BREAK\s+1000 ms L low/);
    expect(trace).toMatch(/TX\s+75\s+~KW2/);
    expect(trace).toMatch(/DTR\s+HIGH send on K/);
    expect(ecu.clampedReads).toBe(0);
    expect(lines.length).toBeGreaterThan(10);
  }, 15000);
});
