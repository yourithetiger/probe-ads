<script lang="ts">
  import { mount, unmount } from "svelte";
  import { MODULES, UTILITIES, UTILITY_LINK_GROUPS, moduleFromHash, type ModuleDef } from "./modules";
  import { openSettings, settingsUi, sharedConfig } from "./shared/settings.svelte";
  import { currentLane, onLaneChange, type LaneInfo } from "./shared/broker";
  import { cable, cancelConnectToken, setCableData, submitConnectToken } from "./shared/cable.svelte";
  import {
    chooseDataFolder,
    chooseDataZip,
    dataSource,
    forgetDataSource,
    grantSavedFolder,
    importDataBundle,
    isFileSystemAccessSupported,
    isOpfsSupported,
    mountRemoteData,
    restoreDataSource,
  } from "./shared/data-source.svelte";
  import { isFilePickerSupported, loadRemoteInstallUrl } from "./shared/install-registry";
  import { isDataPreset } from "./shared/embedded";
  import Home from "./Home.svelte";
  import Logo from "./shared/Logo.svelte";
  import ModuleLoader from "./shared/ModuleLoader.svelte";
  import CableStatus from "./shared/CableStatus.svelte";
  import Support from "./shared/Support.svelte";
  import { AppBar, Button, Icon, IconButton, Input, MenuItem, MenuSection, Notice, Popover, Segmented, ThemeToggle } from "@emdzej/forma-svelte";
  import { panel } from "./shared/field";

  let host = $state<HTMLDivElement>();
  let current = $state<ModuleDef | undefined>(moduleFromHash(location.hash));
  let loading = $state(false);
  let failure = $state<string | undefined>();
  let mounted: Record<string, unknown> | undefined;
  let token = 0;
  let lane = $state<LaneInfo | undefined>(currentLane());

  let dataMenu = $state(false);
  let utilitiesMenu = $state(false);
  /** The Settings pane is a lazy chunk (connection panels + every library's log categories). */
  let settingsPane = $state<Promise<typeof import("./shared/SettingsPane.svelte")> | null>(null);
  $effect(() => {
    if (settingsUi.open && !settingsPane) settingsPane = import("./shared/SettingsPane.svelte");
  });
  const cableSummary = $derived.by(() => {
    const c = sharedConfig;
    if (c.mode === "client") return c.connectionMethod === "connect" ? "Bimmerz Connect relay" : `Server ${c.serverUrl ?? ""}`;
    if (c.interface === "webserial") return `Web Serial @ ${c.serial?.baudRate ?? 115200}`;
    if (c.interface === "ads") return "ADS (FTDI RS232)";
    if (c.interface === "j2534") return "J2534 (OpenPort 2.0)";
    return `Gateway ${c.gateway?.url ?? ""}`;
  });
  let remoteUrl = $state(loadRemoteInstallUrl() ?? "");
  let zipInput = $state<HTMLInputElement>();
  let openZipInput = $state<HTMLInputElement>();
  let importNote = $state<string | null>(null);
  let tokenBlob = $state("");
  let tokenError = $state<string | null>(null);

  const status = $derived(cable.status);
  const dataLabel = $derived.by(() => {
    if (dataSource.busy) return dataSource.busy;
    if (dataSource.pending) return `Allow “${dataSource.pending.name}”`;
    if (!dataSource.root) return "Choose data";
    const prefix = { folder: "Folder", zip: "Zip", remote: "Remote", bundled: "Bundle", preset: "Data" }[dataSource.kind ?? "folder"];
    return `${prefix}: ${dataSource.label}`;
  });

  $effect(() => {
    void restoreDataSource();
    return onLaneChange((l) => (lane = l));
  });

  // The cable reads SGBDs from the shared data folder.
  $effect(() => {
    void setCableData(dataSource.root);
  });

  async function onDataButton() {
    if (isDataPreset) return;
    if (dataSource.pending) {
      await grantSavedFolder();
      return;
    }
    dataMenu = !dataMenu;
  }

  async function pickFolder() {
    dataMenu = false;
    await chooseDataFolder();
  }

  async function submitRemote(e: Event) {
    e.preventDefault();
    await mountRemoteData(remoteUrl);
    if (!dataSource.error) dataMenu = false;
  }

  /** Read a zip in place: the file picker where there is one (its handle is kept), else a plain file input. */
  async function openZip() {
    if (!isFilePickerSupported()) {
      openZipInput?.click();
      return;
    }
    dataMenu = false;
    await chooseDataZip();
  }

  async function onOpenZip(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    dataMenu = false;
    await chooseDataZip(file);
  }

  async function onZip(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    dataMenu = false;
    const failures = await importDataBundle(file);
    importNote = failures.length ? `${failures.length} file(s) in the bundle could not be written` : null;
  }

  async function forget() {
    dataMenu = false;
    await forgetDataSource();
  }

  async function onConnect() {
    await cable.connect();
  }

  async function onToken(e: Event) {
    e.preventDefault();
    tokenError = await submitConnectToken(tokenBlob);
    if (!tokenError) tokenBlob = "";
  }

  function onHash() {
    utilitiesMenu = false;
    dataMenu = false;
    current = moduleFromHash(location.hash);
  }

  $effect(() => {
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  });

  // Mount the selected module into `host`; unmount the previous one first (each module owns its own state).
  $effect(() => {
    const target = host;
    const def = current;
    if (!target) return;
    const mine = ++token;
    if (mounted) {
      void unmount(mounted);
      mounted = undefined;
    }
    target.replaceChildren();
    failure = undefined;
    if (!def) return;
    loading = true;
    def.load().then(
      (m) => {
        if (mine !== token) return;
        loading = false;
        target.className = `h-full mod-${def.id}`;
        mounted = mount(m.default, { target }) as Record<string, unknown>;
        document.title = `PROBE · ${def.label}`;
      },
      (e: unknown) => {
        if (mine !== token) return;
        loading = false;
        failure = e instanceof Error ? e.message : String(e);
      },
    );
    return () => {
      token++;
    };
  });
</script>

<div class="flex h-full flex-col">
  <AppBar name="PROBE" home="#/" version={__APP_VERSION__} source="https://github.com/emdzej/probe">
    {#snippet logo()}<Logo class="h-6 w-6 text-sky-500" title="" />{/snippet}
    {#snippet nav()}
      <Segmented
        label="Modules"
        value={current?.id}
        items={MODULES.map((m) => ({ value: m.id, label: m.label, title: m.about, href: `#/${m.id}` }))}
      />
    {/snippet}
    <!-- Cable: the one connection of the app. Modules never open their own; they inherit this one. The settings
         (interface, mode, server) live in the Settings pane and are read at connect time. -->
    <CableStatus {lane} onConnect={() => void onConnect()} summary={cableSummary} />

    <!-- Data: the one install folder / remote folder every module reads. -->
    <button
      class="flex max-w-72 items-center gap-2 rounded-lg border border-line px-2.5 py-1.5 transition hover:border-rule disabled:cursor-default disabled:hover:border-line {dataSource.root
        ? 'text-muted hover:text-ink'
        : 'text-primary-hi'}"
      title={isDataPreset ? "Data location set when this build was made" : "The BMW data folder used by every module"}
      disabled={isDataPreset}
      onclick={onDataButton}
    >
      <Icon name="folder" class="h-4 w-4" />
      <span class="truncate">{dataLabel}</span>
    </button>

    <Popover bind:open={utilitiesMenu} width="18rem" label="Utilities">
      {#snippet trigger({ open, toggle })}
        <IconButton
          label="Utilities"
          title="Utilities: IPS editor and other tools"
          active={open || UTILITIES.some((t) => t.id === current?.id)}
          aria-haspopup="menu"
          aria-expanded={open}
          onclick={toggle}><Icon name="toolbox" /></IconButton
        >
      {/snippet}
      {#each UTILITIES as t (t.id)}
        <MenuItem label={t.label} description={t.about} href={`#/${t.id}`} onclick={() => (utilitiesMenu = false)} />
      {/each}
      {#each UTILITY_LINK_GROUPS as g (g.title)}
        <MenuSection title={g.title} />
        {#each g.links as l (l.href)}
          <MenuItem label={l.label} description={l.about} href={l.href} external onclick={() => (utilitiesMenu = false)} />
        {/each}
      {/each}
    </Popover>
    <IconButton label="Settings" title="Settings: connection, logging, Diagnose and data (one set for every module)" onclick={() => openSettings()}
      ><Icon name="settings" /></IconButton
    >
    <ThemeToggle />
    <!-- Last: Support (ALIAS), only with VITE_ALIAS_URL / VITE_ALIAS_KEY at build time. The label is the module's ticket label. -->
    <Support
      where={current?.label ?? "Start"}
      area={current ? (({ inpa: "diagnose", ncs: "code", nfs: "flash", tune: "tune" } as Record<string, string>)[current.id] ?? "utilities") : ""}
    />

    {#if dataMenu}
      <div class="absolute right-0 top-full z-40 mt-2 flex w-96 flex-col gap-3 p-4 text-[13px] {panel}">
        <p class="text-faint">
          One data source for Diagnose, Code and Flash: the folder (or zip) that holds <code>EDIABAS/</code> and
          <code>EC-APPS/</code>.
        </p>
        <Button
          class="!justify-start py-2"
          disabled={!isFileSystemAccessSupported()}
          title={isFileSystemAccessSupported() ? "" : "Needs Chrome / Edge / Opera"}
          onclick={pickFolder}>Choose local folder…</Button
        >
        <div>
          <Button class="w-full !justify-start py-2" onclick={openZip}>Open a zip…</Button>
          <p class="mt-1 text-[12px] text-faint">
            Read in place, nothing copied.{isFilePickerSupported() ? "" : " This browser forgets it when the page closes."}
          </p>
        </div>
        <form class="flex gap-2" onsubmit={submitRemote}>
          <Input type="url" class="min-w-0 flex-1 py-2" placeholder="https://host/folder/ or …/bundle.zip" bind:value={remoteUrl} required />
          <Button type="submit" kind="primary" class="py-2">Use remote</Button>
        </form>
        {#if isOpfsSupported()}
          <button class="self-start text-[12px] text-faint underline-offset-2 hover:text-ink hover:underline" onclick={() => zipInput?.click()}
            >Or copy a zip into the browser (works offline, takes space)…</button
          >
        {/if}
        {#if dataSource.root}
          <button class="self-start text-faint hover:text-ink hover:underline" onclick={forget}
            >Forget {dataSource.kind === "bundled" ? "and delete the imported bundle" : "this source"}</button
          >
        {/if}
      </div>
    {/if}
    <input bind:this={zipInput} type="file" accept=".zip,application/zip" class="hidden" onchange={onZip} />
    <input bind:this={openZipInput} type="file" accept=".zip,application/zip" class="hidden" onchange={onOpenZip} />

    {#if cable.needsToken}
      <form class="absolute right-0 top-full z-40 mt-2 flex w-96 flex-col gap-2 p-4 text-[13px] {panel}" onsubmit={onToken}>
        <span class="text-muted">Bimmerz Connect: paste the <code>sessionId.token</code> the server printed.</span>
        <Input mono bind:value={tokenBlob} required />
        {#if tokenError}<span class="text-rose-600 dark:text-rose-400">{tokenError}</span>{/if}
        <div class="flex justify-end gap-2">
          <Button kind="quiet" size="sm" onclick={cancelConnectToken}>Cancel</Button>
          <Button type="submit" kind="primary" size="sm">Connect</Button>
        </div>
      </form>
    {/if}
  </AppBar>
  {#if settingsUi.open && settingsPane}
    {#await settingsPane then mod}<mod.default />{/await}
  {/if}
  {#if dataSource.error || importNote}
    <div class="shrink-0 px-3 pt-2">
      <Notice
        tone="danger"
        ondismiss={() => {
          dataSource.error = null;
          importNote = null;
        }}>{dataSource.error ?? importNote}</Notice
      >
    </div>
  {/if}
  <div class="relative min-h-0 flex-1 {current ? 'overflow-auto' : 'overflow-hidden'}">
    {#if !current}<Home openData={() => (dataMenu = true)} />{/if}
    <ModuleLoader {loading} label={current?.label ?? ""} />
    {#if failure}<div class="p-4"><Notice tone="danger" title="Couldn't load this module">{failure}. Reload the page; if it keeps failing, use Support.</Notice></div>{/if}
    <div bind:this={host} class="h-full"></div>
  </div>
</div>
