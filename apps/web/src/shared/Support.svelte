<script lang="ts">
  /**
   * The header's Support button: reports and answers through ALIAS (product `probe`, alias/probe.product.json),
   * the same desk NavX uses. Anonymous per browser (the identity lives in localStorage). A report carries what it's
   * about, where in PROBE you were, the connection's state, the data source's kind (never its name or address), the
   * browser and PROBE's version. Only if ticked: the recent log (VIN-shaped strings masked) and a picture you pick
   * (black out parts first). Never your BMW data: attachments are images only. Without VITE_ALIAS_URL /
   * VITE_ALIAS_KEY at build time there is no button.
   */
  import { Button, Card, Checkbox, Dialog, Field, Icon, IconButton, Input, Segmented, Select, Textarea } from "@emdzej/forma-svelte";
  import type { AliasClient, Ticket } from "alias-support";
  import { cable } from "./cable.svelte";
  import { dataSource } from "./data-source.svelte";
  import { sharedConfig } from "./settings.svelte";
  import { recentLog } from "./logger-wiring";

  /** Where the user is: the module or utility label ("Diagnose", "INPA script patcher"), or "Start"; `area` is the
   *  ticket label for it (diagnose / code / flash / tune / utilities; "" on the start screen). */
  let { where, area }: { where: string; area: string } = $props();

  const URL_ = import.meta.env.VITE_ALIAS_URL;
  const KEY = import.meta.env.VITE_ALIAS_KEY;
  const STORE = "probe.alias-identity";
  const TOPICS = [
    ["bug", "Something is wrong"],
    ["connection", "Connecting to the car"],
    ["data", "My data folder"],
    ["question", "A question"],
    ["idea", "An idea"],
    ["other", "Something else"],
  ] as const;

  let open = $state(false);
  let tab = $state<"write" | "list">("write");
  let topic = $state<string>("bug");
  let note = $state("");
  let withLog = $state(false);
  let picture = $state.raw<Blob | null>(null);
  let email = $state("");
  let consent = $state<{ text: string; version: string } | null>(null);
  let agreed = $state(false);
  let msg = $state("");
  let sending = $state(false);
  let unseen = $state(0);
  let tickets = $state.raw<{ t: Ticket; full: Ticket }[] | null>(null);
  let listMsg = $state("");
  let replies = $state<Record<number, string>>({});

  let client: AliasClient | undefined;
  async function getClient(): Promise<AliasClient> {
    if (client) return client;
    const m = await import("alias-support");
    client = new m.AliasClient({
      url: URL_!,
      key: KEY!,
      store: new m.LocalStorageIdentityStore(STORE),
      appVersion: `web ${__APP_VERSION__}`,
    });
    return client;
  }
  const hasIdentity = () => !!localStorage.getItem(STORE);
  const errText = (e: unknown) => (e as { reason?: string }).reason || (e as Error).message;

  async function refreshBadge(): Promise<void> {
    try {
      if (!hasIdentity()) return;
      const ts = await (await getClient()).tickets();
      unseen = ts.filter((t) => t.support_at && (!t.user_read_at || t.support_at > t.user_read_at)).length;
    } catch {
      /* support is optional */
    }
  }
  $effect(() => {
    if (KEY && URL_) void refreshBadge();
  });

  /** "connected: FTDI cable (Web Serial)", "disconnected (J2534)": the state and the kind, no port ids. */
  function connectionLabel(): string {
    const s = cable.status;
    const c = sharedConfig;
    const via =
      c.mode === "client" ? "client" : c.interface === "webserial" ? "Web Serial" : c.interface === "ads" ? "ADS" : c.interface === "j2534" ? "J2534" : "gateway";
    if (s.kind === "connected") return `connected: ${s.portInfo} (${via})`;
    if (s.kind === "error") return `error (${via})`;
    return `${s.kind} (${via})`;
  }

  function browserLabel(): string {
    const ua = navigator.userAgent;
    const m = ua.match(/(Edg|OPR|Chrome|Firefox|Version)\/(\d+)/);
    const name = !m ? "unknown" : m[1] === "Edg" ? "Edge" : m[1] === "OPR" ? "Opera" : m[1] === "Version" ? "Safari" : m[1];
    return `${name}${m ? ` ${m[2]}` : ""} · Web Serial ${"serial" in navigator ? "yes" : "no"}`;
  }

  /** The recent log as text, VIN-shaped strings masked; the product truncates it to 4000 characters anyway. */
  function logText(): string {
    const lines = recentLog.snapshot().map((r) => {
      const b = Object.keys(r.bindings).length ? ` ${JSON.stringify(r.bindings)}` : "";
      return `${new Date(r.time).toISOString().slice(11, 23)} ${r.level} ${r.category ?? "-"} ${r.msg}${b}`;
    });
    return lines.join("\n").replace(/\b[A-HJ-NPR-Z0-9]{17}\b/g, "[VIN]").slice(-4000);
  }

  function labels(): string[] {
    const l = new Set<string>(area ? [area] : []);
    if (topic === "bug" || topic === "question" || topic === "idea" || topic === "connection" || topic === "data") l.add(topic);
    return [...l];
  }

  function show(): void {
    msg = "";
    tab = "write";
    withLog = false;
    picture = null;
    open = true;
  }

  async function loadConsent(): Promise<void> {
    if (consent || !email.trim()) return;
    try {
      const st = await (await getClient()).getContact();
      consent = st.consent ? { text: st.consent.text, version: st.consent.version } : null;
    } catch (e) {
      msg = errText(e);
    }
  }

  async function pickPicture(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const { openRedactor } = await import("alias-support/redact");
    picture = await openRedactor(file, { type: "image/png" }); // null: cancelled
  }

  async function send(): Promise<void> {
    if (!note.trim()) return void (msg = "Write a few words first.");
    if (email.trim() && !agreed) return void (msg = "Tick the box under the email to let us keep it, or leave the email out.");
    sending = true;
    msg = "Sending…";
    try {
      const cl = await getClient();
      if (email.trim() && consent) await cl.setContact("email", email.trim(), { version: consent.version });
      const tk = await cl.report({
        note: note.trim(),
        app_version: `web ${__APP_VERSION__}`,
        labels: labels(),
        context: { topic, area: where, connection: connectionLabel(), data: dataSource.kind ?? "none", browser: browserLabel() },
        telemetry: (withLog ? { log: logText() } : {}) as never,
        attachments: picture ? [{ name: "picture.png", data: picture }] : [],
      });
      msg = `Sent (#${tk.id}). Answers show up under Messages.`;
      note = "";
      picture = null;
    } catch (e) {
      msg = errText(e);
    } finally {
      sending = false;
    }
  }

  async function list(): Promise<void> {
    tab = "list";
    tickets = null;
    listMsg = "Loading…";
    if (!hasIdentity()) return void (listMsg = "Nothing sent from this browser yet.");
    try {
      const cl = await getClient();
      const ts = await cl.tickets();
      tickets = await Promise.all(ts.map(async (t) => ({ t, full: await cl.ticket(t.id) })));
      listMsg = tickets.length ? "" : "No messages yet.";
      for (const { t } of tickets) cl.markRead(t.id).catch(() => undefined);
      unseen = 0;
    } catch (e) {
      listMsg = errText(e);
    }
  }

  async function reply(id: number): Promise<void> {
    const body = replies[id]?.trim();
    if (!body) return;
    try {
      await (await getClient()).reply(id, { body });
      replies[id] = "";
      await list();
    } catch (e) {
      listMsg = errText(e);
    }
  }

  async function myData(): Promise<void> {
    const data = await (await getClient()).myData();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    a.download = "probe-support-data.json";
    a.click();
  }
  async function withdraw(): Promise<void> {
    await (await getClient()).withdrawContact();
    listMsg = "Email withdrawn (deleted).";
  }
  async function erase(): Promise<void> {
    if (!confirm("Erase every message from this browser at support? This cannot be undone.")) return;
    await (await getClient()).eraseMe();
    tickets = [];
    listMsg = "Erased.";
  }

</script>

{#if KEY && URL_}
  <IconButton label="Support" title={unseen ? `Support: ${unseen} new answer${unseen === 1 ? "" : "s"}` : "Support: report a problem, ask a question"} onclick={show}>
    <Icon name="help" />
    {#if unseen}<span class="absolute right-1 top-1 h-2 w-2 rounded-full bg-primary" aria-hidden="true"></span>{/if}
  </IconButton>

  <Dialog bind:open title="Support" description="Report a problem or ask a question. Answers arrive here.">
    {#snippet header()}
      <Segmented
        label="Support"
        value={tab}
        onchange={(v) => (v === "list" ? void list() : (tab = "write"))}
        items={[
          { value: "write", label: "Write" },
          { value: "list", label: `Messages${unseen ? ` · ${unseen}` : ""}` },
        ]}
      />
    {/snippet}
    {#if tab === "write"}
      <div class="flex flex-col gap-3">
        <Field label="About">
          <Select id="support-topic" bind:value={topic}>
            {#each TOPICS as [v, l] (v)}<option value={v}>{l}</option>{/each}
          </Select>
        </Field>
        <Textarea class="h-32 resize-y" placeholder="What happened, or what would you like?" bind:value={note} />
        <p class="text-[12px] leading-relaxed text-faint">
          Sent with it: where you are ({where}), the connection's state, your data source's kind (not its name or address),
          your browser and PROBE's version. Never your BMW data.
        </p>
        <Checkbox bind:checked={withLog}>Attach the recent log (the last few hundred lines; VINs masked). It can name modules and jobs you ran.</Checkbox>
        <div class="flex flex-wrap items-center gap-2 text-[13px]">
          <label class="cursor-pointer rounded-md border border-line bg-surface px-2 py-1 text-xs font-medium text-ink transition hover:border-rule hover:bg-sunk">
            {picture ? "Change picture…" : "Attach a picture…"}
            <input type="file" accept="image/png,image/jpeg,image/webp" class="hidden" onchange={(e) => void pickPicture(e)} />
          </label>
          {#if picture}<span class="text-faint">picture attached ({Math.round(picture.size / 1024)} KB)</span><Button size="sm" kind="quiet" onclick={() => (picture = null)}>Remove</Button>{:else}<span class="text-[12px] text-faint">a screenshot; you can black out parts first</span>{/if}
        </div>
        <Field label="Email" hint="Optional, for an answer by email.">
          <Input id="support-email" type="email" placeholder="you@example.com" bind:value={email} oninput={() => void loadConsent()} />
        </Field>
        {#if email.trim() && consent}
          <Checkbox bind:checked={agreed}><span class="text-[12px]">{consent.text}</span></Checkbox>
        {/if}
        <p class="text-[12px] text-faint">
          Anonymous: this browser gets an id from the support service, nothing about you.
          <a class="underline hover:text-ink" href="https://bimmerz.app/privacy" target="_blank" rel="noreferrer">Privacy</a>
        </p>
      </div>
    {:else}
      <div class="flex flex-col gap-3">
        {#if listMsg}<p class="text-muted">{listMsg}</p>{/if}
        {#each tickets ?? [] as { t, full } (t.id)}
          <Card>
            <h4 class="flex gap-2 text-[12px] text-muted">#{t.id} · {t.status}<span class="flex-1"></span><time>{new Date(t.created_at).toLocaleString()}</time></h4>
            <p class="mt-1 whitespace-pre-wrap">{t.note}</p>
            {#each (full.thread ?? []).filter((e) => e.kind === "comment") as e, i (i)}
              <p class="mt-2 whitespace-pre-wrap {e.author === 'support' ? 'border-l-2 border-primary-hi pl-2' : ''}">
                {#if e.author === "support"}<b>{e.name || "Support"}{e.agent ? " (automated reply)" : ""}: </b>{/if}{e.body}
              </p>
            {/each}
            <div class="mt-2 flex gap-2">
              <Textarea class="h-12 min-w-0 flex-1" placeholder="Reply" bind:value={replies[t.id]} />
              <Button onclick={() => void reply(t.id)}>Reply</Button>
            </div>
          </Card>
        {/each}
      </div>
    {/if}
    {#snippet footer()}
      {#if tab === "write"}
        <span class="mr-auto text-muted" aria-live="polite">{msg}</span>
        <Button kind="primary" disabled={sending} onclick={() => void send()}>Send</Button>
      {:else if hasIdentity()}
        <Button size="sm" onclick={() => void myData()}>Download my data</Button>
        <Button size="sm" onclick={() => void withdraw()}>Withdraw my email</Button>
        <Button size="sm" kind="danger" onclick={() => void erase()}>Erase everything</Button>
      {/if}
    {/snippet}
  </Dialog>
{/if}
