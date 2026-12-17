# ADS interface (FTDI RS232 + ADS) — experimental

Status: **untested on a car.** Unit-tested against a simulated ADS line and
KWP1281 ECU only (`packages/ediabas/interface-serial/src/ads/__tests__`).

## What it adds

- Interface **"Web Serial — ADS interface (FTDI RS232 + ADS)"** in Settings →
  Connection. No K+DCAN probe; the port opens at 9600 8N1.
- EDIABAS **concept 2** (ISO 9141 / KWP1281), selected by the SGBD's
  `xsetpar` (`[0]=0x0002, [1]=baud, [2]=wake address, [5]=ParTimeoutStd`).
  Port of EdiabasLib `TransKwp1281` (non auto-mode path).
- **ADS trace** button in the header: saves a timestamped text file of every
  `TX`, `ECHO` (OK / MISMATCH), `RX`, `DTR`, `BREAK`, `BAUD`, `INFO`, `ERR`.
  Lines also go to the logger, category `PROBE.ads`, level debug.

## Line handling

1. DTR set high once and held for the whole session (option: invert DTR).
2. 5-baud wake of the address with UART break on TXD (one continuous break per
   run of zero bits, 200 ms per bit).
3. Sync: `0x00` break residue is skipped. `0x55` accepts the current speed.
   A byte with `(b & 0x87) == 0x85` read at 9600 means the ECU uses 10400:
   the wake is retried at 10400 after 2.6 s (Web Serial reopens the port to
   change speed, too slow to catch KW1 on the same wake).
4. KW1, KW2 (500 ms), wait W4 = 40 ms, send `~KW2`. An optional `~address`
   from the ECU is accepted before the first block.
5. KWP1281 blocks `[len, counter, title, data…, 0x03]`, each byte except the
   final `0x03` acknowledged with its complement (55 ms + 20 ms USB margin).
6. Every byte sent is read back as the local echo and compared:
   no echo → `IFH-0018`, wrong echo → `IFH-0003`, ECU silent → `IFH-0009`.
7. ACK block keep-alive every 500 ms when idle; "end output" (0x06) on
   disconnect.

## Known risks to check on the car

- FTDI latency timer (16 ms by default, not reachable from the browser) eats
  into the 55 ms byte window. If acks time out, set it to 1–2 ms in the
  Windows driver (Device Manager → Port settings → Advanced).
- Whether DTR must stay high after the wake, or be low/toggled while
  sending, depends on the breadboard: compare the trace with a scope.
- The DDE 2.1 may speak Bosch KW-71 rather than KWP1281; the block layer is
  the same family (complement acks, 0x03 end) but titles may differ.
