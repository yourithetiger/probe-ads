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

## The hardware (classic BMW ADS, discrete transistors)

DTR selects the direction; there is no local echo:

| DTR  | TXD drives          | RXD                          |
|------|---------------------|------------------------------|
| high | K (pin 20) via Q4/Q5, L held off by Q7 | clamped by Q8: nothing received |
| low  | L (pin 15) via Q6   | follows K via comparator Q1..Q3 |

## Line handling

1. DTR low (listen) while idle.
2. 5-baud wake of the address with UART break on TXD (one continuous break per
   run of zero bits, 200 ms per bit). Default on **L** (DTR low), as EdiabasLib
   concept 2 (`SendWakeAddress5Baud(addr, setDtr=false)`). Option: on **K**
   (DTR high, dropped at the stop bit). K and L cannot be pulsed together.
3. Sync: `0x55` accepts the current speed (a `0x00` break residue is skipped).
   A byte with `(b & 0x87) == 0x85` read at 9600 means the ECU uses 10400:
   the wake is retried at 10400 after 2.6 s (Web Serial reopens the port to
   change speed, too slow to catch KW1 on the same wake).
4. KW1, KW2 (500 ms), wait W4 = 40 ms, send `~KW2`. An optional `~address`
   from the ECU is accepted before the first block.
5. Every byte for the ECU: DTR high, write, wait the byte time (1.04 ms at
   9600) + `dtrHoldMs` (0.3 ms, EdiabasLib `ObdDtrTimeCorrCom`), DTR low, then
   read the ECU's complement (55 ms + 20 ms USB margin). Option: data on L
   with DTR kept low (only if the ECU takes data on its RXD pin 15).
6. KWP1281 blocks `[len, counter, title, data…, 0x03]`, each byte except the
   final `0x03` acknowledged with its complement.
7. ACK block keep-alive every 500 ms when idle; "end output" (0x06) on
   disconnect. Errors: ECU silent or bad ack → `IFH-0009`.

## Echo mode (hardware option: R14 removed)

Taking R14 out (or putting it on a jumper) leaves Q8 off: RXD follows K
whatever DTR does. Raising DTR while TXD idles drives nothing (Q4 stays off),
so DTR can go high right after the wake's stop bit and stay high for the
whole session: data goes out on K, L stays off (Q7), and every byte comes
back as a local echo, read and checked (`ECHO … OK/MISMATCH`, `IFH-0018` if
none, `IFH-0003` if wrong). No per-byte DTR switching, so the browser's DTR
latency no longer matters. Wake on L (default) or K both work. Setting:
"Echo present, DTR fixed after init". With R14 still fitted this mode
receives nothing (`IFH-0009 … is R14 really removed?`).

## Known risks to check on the car

- **DTR drop timing.** In the browser, `write()` resolves when the byte is
  handed to the driver, and `setSignals()` is a USB control transfer: DTR may
  fall 1–3 ms after the stop bit instead of 0.3 ms. If the ECU answers faster,
  its complement is clamped and lost (trace: `TX`, `DTR LOW`, then
  `ERR no byte … (ack)`). Compare with a scope on DTR and K; then try
  "Data bytes on L" or the gateway mode.
- FTDI latency timer (16 ms by default, not reachable from the browser) eats
  into the 55 ms receive window. If acks time out, set it to 1–2 ms in the
  Windows driver (Device Manager → Port settings → Advanced).
- The DDE 2.1 may expect the wake on K, or speak Bosch KW-71 rather than
  KWP1281; the block layer is the same family (complement acks, 0x03 end).
