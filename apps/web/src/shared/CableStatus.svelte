<script lang="ts">
  /**
   * Header cable indicators: the device (USB cable, or a server/relay), the K-line, and EDIABAS activity. Each is an
   * icon with a tooltip; Disconnect stays a separate button so a stray click on a light can't drop the cable.
   */
  import { Button } from "@emdzej/forma-svelte";
  import { cable } from "./cable.svelte";
  import { adsTrace, downloadAdsTrace } from "./ads-trace.svelte";
  import { isEmbedded } from "./embedded";
  import type { LaneInfo } from "./broker";

  let { lane, onConnect, summary }: { lane: LaneInfo | undefined; onConnect: () => void; summary: string } = $props();

  const status = $derived(cable.status);
  const lentTo = $derived(cable.lentTo);
  /** The device label: the open lane's, or the one the line was lent from. */
  const label = $derived(lane?.label ?? cable.lentFrom ?? "");
  const remote = $derived(/^(Server|Gateway|Bimmerz Connect)\b/.test(label));
  const open = $derived(!!lane || !!lentTo);

  /** Common USB-serial chips behind K+DCAN cables, for a friendlier tooltip. */
  const VENDORS: Record<string, string> = {
    "0403": "FTDI",
    "1a86": "WCH CH340",
    "10c4": "Silicon Labs CP210x",
    "067b": "Prolific PL2303",
    "0483": "STMicroelectronics",
  };
  const device = $derived.by(() => {
    const m = /USB ([0-9a-f]{4}):([0-9a-f]{4})/i.exec(label);
    if (!m) return label;
    const vendor = VENDORS[m[1].toLowerCase()];
    return vendor ? `${vendor} USB serial (${m[1]}:${m[2]})` : `USB serial ${m[1]}:${m[2]}`;
  });

  /** Short name in the pill: the chip vendor ("FTDI"), or the kind of remote ("Server", "Gateway", "Relay"). */
  const short = $derived.by(() => {
    const m = /USB ([0-9a-f]{4}):/i.exec(label);
    if (m) return `${(VENDORS[m[1].toLowerCase()] ?? "USB").split(" ")[0]} cable`;
    if (/^Bimmerz Connect/.test(label)) return "Relay";
    if (/^Server/.test(label)) return isEmbedded ? "Dongle" : "Server";
    if (/^Gateway/.test(label)) return "Gateway";
    if (/^J2534/.test(label)) return "J2534";
    return label.split(/[ ·]/)[0] || "Cable";
  });

  const deviceTip = $derived(`Connected: ${device}${lane ? ` (opened by ${lane.owner})` : ""}`);
  const klineTip = $derived(
    lentTo
      ? `K-line: ${lentTo} is using it directly${cable.lineBusy ? " (sending)" : " (idle)"}`
      : cable.job
        ? "K-line: EDIABAS traffic"
        : "K-line: idle",
  );
  const ediabasTip = $derived(
    lentTo ? `EDIABAS: paused while ${lentTo} has the K-line` : cable.job ? `EDIABAS: ${cable.job}` : "EDIABAS: idle",
  );
  const klineOn = $derived((!!lentTo && cable.lineBusy) || (!lentTo && !!cable.job));
</script>

{#if open}
  <span class="flex items-center gap-2 rounded-lg border border-line py-1 pl-2.5 pr-1" role="status" aria-label="{deviceTip}. {klineTip}. {ediabasTip}.">
    <span class="flex items-center gap-2" title={deviceTip}>
      <span class="relative flex h-2 w-2" aria-hidden="true">
        <span class="absolute inset-0 rounded-full bg-emerald-500"></span>
        {#if cable.job || cable.lineBusy}<span class="absolute inset-0 animate-ping rounded-full bg-emerald-500/50"></span>{/if}
      </span>
      {#if remote}
        <svg class="light-icon text-faint" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.2 4.5 4.5 0 0 0 7 18z" /></svg>
      {/if}
      <span class="font-medium text-ink">{short}</span>
    </span>
    <span class="h-4 w-px bg-line" aria-hidden="true"></span>
    {#if !remote || isEmbedded}
      <span class="light {lentTo || klineOn ? 'text-primary-hi' : 'text-faint'} {klineOn ? 'busy' : ''}" title={klineTip}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 15.5h4v-7h4v7h4v-7h4v7h4" /></svg>
      </span>
    {/if}
    <span class="light {cable.job ? 'busy text-primary-hi' : 'text-faint'}" title={ediabasTip}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 8.5h14l-3.5-3.5 M20 15.5H6l3.5 3.5" />
        {#if lentTo}<path d="M4 4l16 16" />{/if}
      </svg>
    </span>
    <button
      class="grid h-6 w-6 place-items-center rounded-md text-faint transition hover:bg-sunk hover:text-red-500"
      title="Disconnect"
      aria-label="Disconnect"
      onclick={() => void cable.disconnect()}
    >
      <svg viewBox="0 0 24 24" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"
        ><path d="M12 3v8 M6.4 6.4a8 8 0 1 0 11.2 0" /></svg
      >
    </button>
  </span>
{:else if status.kind === "connecting"}
  <span class="flex items-center gap-2 rounded-lg border border-line px-2.5 py-1.5 text-muted" title="Connecting: {summary}">
    <span class="h-2 w-2 animate-pulse rounded-full bg-amber-500" aria-hidden="true"></span>Connecting…
  </span>
{:else}
  <Button kind="primary"
 
    title="Connect: {summary}"
    onclick={onConnect}
    >
    <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
      ><path d="M9 2.5v4 M15 2.5v4 M6.5 6.5h11v4.5a5.5 5.5 0 0 1-11 0z M12 16.5v5" /></svg
    >Connect
  </Button>
{/if}
{#if adsTrace.available}
  <button
    class="rounded-md border border-line px-2 py-1 text-xs text-muted transition hover:bg-sunk hover:text-ink"
    title="Save the ADS wire trace (TX / ECHO / RX / DTR, timestamped)"
    onclick={downloadAdsTrace}
  >ADS trace</button>
{/if}
{#if status.kind === "error" && !open}
  <span class="max-w-64 truncate text-red-500" title={status.message}>{status.message}</span>
{/if}

<style>
  .light {
    display: inline-flex;
    padding: 0.125rem;
    cursor: default;
  }
  .light-icon {
    width: 0.95rem;
    height: 0.95rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.9;
    stroke-linejoin: round;
  }
  .light svg {
    width: 1rem;
    height: 1rem;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.9;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  /* Activity: a quick blink like a modem's TX/RX light. */
  .busy svg {
    animation: blink 0.5s steps(2, jump-none) infinite;
  }
  @keyframes blink {
    0% { opacity: 1; }
    100% { opacity: 0.3; }
  }
  @media (prefers-reduced-motion: reduce) {
    .busy svg { animation: none; }
  }
</style>
