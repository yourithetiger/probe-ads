import { describe, expect, it } from "vitest";
import { AdsTrace, formatAdsTraceEntry } from "../trace.js";

describe("AdsTrace", () => {
  it("timestamps entries from its origin and formats hex", () => {
    let t = 1000;
    const trace = new AdsTrace({ now: () => t });
    t = 1012.5;
    trace.tx([0x75], "~KW2");
    t = 1013.25;
    trace.echo([0x75], true);
    trace.dtr(true);
    expect(trace.format().split("\n")).toEqual([
      "     12.500  TX     75  ~KW2",
      "     13.250  ECHO   75  OK",
      "     13.250  DTR    HIGH"
    ]);
  });

  it("forwards lines to the sink and keeps a bounded buffer", () => {
    const lines: string[] = [];
    const trace = new AdsTrace({ now: () => 0, maxEntries: 2, sink: (l) => lines.push(l) });
    trace.rx([1]);
    trace.rx([2]);
    trace.rx([3]);
    expect(lines).toHaveLength(3);
    expect(trace.getEntries().map((e) => e.data?.[0])).toEqual([2, 3]);
    expect(formatAdsTraceEntry({ t: 0, kind: "ERR", note: "x" })).toBe("      0.000  ERR    x");
  });
});
