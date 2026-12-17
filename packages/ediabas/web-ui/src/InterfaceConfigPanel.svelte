<script lang="ts">
  // Composite panel for picking and configuring a transport: the
  // <select interface> row + per-interface fieldsets (Serial / J2534 /
  // Gateway). Two-way binds to a config object that satisfies
  // `InterfaceConfig`. Apps that need a subset of interfaces can pass
  // `available={["webserial", "gateway"]}` to hide options.
  import type { InterfaceConfig, InterfaceType } from "./types.js";

  interface Props {
    config: InterfaceConfig;
    /**
     * Which interface options to expose. Order in this array drives
     * the <select> render order. Defaults to all three.
     */
    available?: readonly InterfaceType[];
  }

  let { config = $bindable(), available = ["webserial", "ads", "j2534", "gateway"] }: Props = $props();

  function setInterface(value: InterfaceType): void {
    config = { ...config, interface: value };
  }

  function isWebSerialSupported(): boolean {
    return typeof navigator !== "undefined" && "serial" in navigator;
  }

  function isSecureContext(): boolean {
    return typeof window !== "undefined" && window.isSecureContext === true;
  }

  const webSerialAvailable = $derived(isWebSerialSupported());
  const secure = $derived(isSecureContext());

  const INTERFACE_LABELS: Record<InterfaceType, string> = {
    webserial: "Web Serial — K+DCAN cable (local)",
    ads: "Web Serial — ADS interface (FTDI RS232 + ADS)",
    j2534: "J2534 — Tactrix OpenPort 2.0",
    gateway: "Gateway — remote ediabasx host",
  };
</script>

<div class="space-y-4">
  <!-- Interface selector -->
  <div>
    <label
      for="ediabasx-iface"
      class="mb-1 block text-xs font-semibold uppercase tracking-wider text-faint"
    >
      Interface
    </label>
    <select
      id="ediabasx-iface"
      class="w-full rounded-md border border-line bg-page px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
      value={config.interface}
      onchange={(e) =>
        setInterface((e.currentTarget as HTMLSelectElement).value as InterfaceType)}
    >
      {#each available as iface (iface)}
        <option value={iface}>{INTERFACE_LABELS[iface]}</option>
      {/each}
    </select>
    {#if (config.interface === "webserial" || config.interface === "ads" || config.interface === "j2534") && !webSerialAvailable}
      <p class="mt-1 text-xs text-red-500">
        Web Serial is not available in this browser. Use Chrome / Edge / Opera /
        Brave on desktop, served over HTTPS or localhost.
      </p>
    {/if}
  </div>

  <!-- Serial parameters -->
  {#if config.interface === "webserial" && config.serial}
    <fieldset class="space-y-3 rounded-xl border border-line bg-sunk/40 p-4">
      <legend class="px-1 text-xs font-semibold uppercase tracking-wider text-faint">
        Serial / K-line
      </legend>
      <p class="text-xs text-muted">
        The FTDI USB-side latency timer (default 16 ms) isn't reachable from the
        browser — slow K-line ECUs (cluster, IKE) may time out their response
        windows. If you hit reliability issues, run
        <code class="rounded-sm bg-surface px-1 py-0.5 text-ink">ediabasx gateway</code>
        on a Linux/Windows host and switch the interface to <strong>Gateway</strong>;
        the gateway tunes the cable for you.
      </p>
      <div class="grid grid-cols-2 gap-3">
        <label class="text-xs text-muted">
          Baud
          <input
            type="number"
            class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
            bind:value={config.serial.baudRate}
          />
        </label>
        <label class="text-xs text-muted">
          Timeout (ms)
          <input
            type="number"
            class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
            bind:value={config.serial.timeoutMs}
          />
        </label>
        <label class="text-xs text-muted">
          Protocol
          <select
            class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
            bind:value={config.serial.protocol}
          >
            <option value="kwp">KWP2000 (K-line)</option>
            <option value="isotp">ISO-TP (D-CAN)</option>
            <option value="uart">UART (raw)</option>
            <option value="tp20">TP2.0 (VAG)</option>
          </select>
        </label>
        <label class="text-xs text-muted">
          Init mode
          <select
            class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
            bind:value={config.serial.initMode}
          >
            <option value="fast">fast</option>
            <option value="five-baud">5-baud</option>
          </select>
        </label>
        <label class="text-xs text-muted">
          Data bits
          <select
            class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
            bind:value={config.serial.dataBits}
          >
            <option value={8}>8</option>
            <option value={7}>7</option>
          </select>
        </label>
        <label class="text-xs text-muted">
          Parity
          <select
            class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
            bind:value={config.serial.parity}
          >
            <option value="none">none</option>
            <option value="even">even</option>
            <option value="odd">odd</option>
          </select>
        </label>
        <label class="text-xs text-muted">
          Stop bits
          <select
            class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
            bind:value={config.serial.stopBits}
          >
            <option value={1}>1</option>
            <option value={2}>2</option>
          </select>
        </label>
        {#if config.serial.protocol === "isotp"}
          <label class="text-xs text-muted">
            Tester CAN ID
            <input
              type="text"
              placeholder="0x7E0"
              class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
              bind:value={config.serial.testerCanId}
            />
          </label>
          <label class="text-xs text-muted">
            ECU CAN ID
            <input
              type="text"
              placeholder="0x7E8"
              class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
              bind:value={config.serial.ecuCanId}
            />
          </label>
        {/if}
      </div>
    </fieldset>
  {/if}

  <!-- ADS interface: FTDI RS232 cable + ADS level shifter (old K/L-line cars) -->
  {#if config.interface === "ads"}
    <fieldset class="space-y-2 rounded-xl border border-line bg-sunk/40 p-4">
      <legend class="px-1 text-xs font-semibold uppercase tracking-wider text-faint">
        ADS · FTDI RS232
      </legend>
      <p class="text-xs text-muted">
        For ECUs that need the BMW ADS interface (ISO 9141 / KWP1281, concept 2,
        e.g. DDE 2.1). DTR picks the direction: high sends TXD on K (nothing is
        received, no echo), low listens to K and puts TXD on L. The 5-baud wake
        is a UART break on TXD; each byte on K is sent with DTR high, dropped
        right after the stop bit. Speed (9600 / 10400) comes from the ECU's
        sync byte. Experimental: save the trace after each attempt.
      </p>
      {#if config.serial}
        <div class="grid grid-cols-2 gap-3">
          <label class="text-xs text-muted">
            Wake address on
            <select
              class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
              bind:value={config.serial.adsWakeLine}
            >
              <option value="L">L line (DTR low) — default</option>
              <option value="K">K line (DTR high)</option>
            </select>
          </label>
          <label class="text-xs text-muted">
            Data bytes on
            <select
              class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
              bind:value={config.serial.adsSendLine}
              disabled={config.serial.adsEchoMode}
            >
              <option value="K">K line (DTR high per byte) — default</option>
              <option value="L">L line (DTR stays low)</option>
            </select>
          </label>
          <label class="text-xs text-muted">
            DTR hold after byte (ms)
            <input
              type="number"
              step="0.1"
              min="0"
              placeholder="0.3"
              class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
              bind:value={config.serial.adsDtrHoldMs}
            />
          </label>
          <label class="flex items-center gap-2 self-end text-xs text-muted">
            <input type="checkbox" bind:checked={config.serial.adsInvertDtr} />
            Invert DTR (extra inverting stage)
          </label>
          <label class="col-span-2 flex items-start gap-2 text-xs text-muted">
            <input type="checkbox" class="mt-0.5" bind:checked={config.serial.adsEchoMode} />
            <span>
              Echo present, DTR fixed after init (RXD clamp removed, e.g. R14 out).
              DTR goes high once after the wake and stays high; data on K, every
              byte's echo is checked. Ignores "Data bytes on" and "DTR hold".
            </span>
          </label>
        </div>
      {/if}
    </fieldset>
  {/if}

  <!-- J2534 (OpenPort 2.0) — no knobs; SGBD's setCommParameter drives baud/protocol -->
  {#if config.interface === "j2534"}
    <fieldset class="space-y-2 rounded-xl border border-line bg-sunk/40 p-4">
      <legend class="px-1 text-xs font-semibold uppercase tracking-wider text-faint">
        J2534 · OpenPort 2.0
      </legend>
      <p class="text-xs text-muted">
        Frame-level K-line transport via the Tactrix OpenPort 2.0.
        The browser pops the Web Serial port picker on Connect — grant
        access to <code>USB Serial Device</code> (VID&nbsp;0x0403, PID&nbsp;0xCC4D).
        Protocol and baud come from the SGBD's
        <code>setCommParameter</code> — nothing to configure here.
      </p>
    </fieldset>
  {/if}

  <!-- Gateway config -->
  {#if config.interface === "gateway" && config.gateway}
    <fieldset class="space-y-2 rounded-xl border border-line bg-sunk/40 p-4">
      <legend class="px-1 text-xs font-semibold uppercase tracking-wider text-faint">
        Gateway
      </legend>
      <label class="text-xs text-muted">
        WebSocket URL
        <input
          type="text"
          placeholder="ws://localhost:6801"
          class="mt-0.5 w-full rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-sm text-ink focus:border-primary-hi focus:outline-hidden focus:ring-2 focus:ring-primary-hi/20"
          bind:value={config.gateway.url}
        />
      </label>
      {#if !secure && config.gateway.url?.startsWith("ws://")}
        <p class="text-xs text-amber-500">
          ⚠ Page loaded over HTTPS — browsers refuse plain <code>ws://</code>.
          Use <code>wss://</code> or load this page over <code>http://localhost</code>.
        </p>
      {/if}
      <p class="text-xs text-faint">
        Run <code>ediabasx gateway --transport websocket</code> on the machine
        that owns the cable; point this URL at it.
      </p>
    </fieldset>
  {/if}
</div>
