<!--
  The sidebar's file-panel header icons, drawn as in the design: 14 px outlines
  on a 16-unit grid with a 1.3 stroke, in the text colour. Lighter than the
  codicon font at the same size, which is why the header doesn't use codicons.
-->
<script lang="ts" module>
  export type PanelIconName = 'list' | 'tree' | 'link' | 'maximize' | 'restore' | 'close';

  const ICONS: Record<PanelIconName, { d: string; width?: number; round?: 'cap' | 'both' }> = {
    list: { d: 'M2.5 4h1M2.5 8h1M2.5 12h1M6 4h7.5M6 8h7.5M6 12h7.5' },
    tree: { d: 'M2 3h4M5 8h4M5 13h4M3 3v10h2M3 8h2' },
    link: { d: 'M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4' },
    maximize: { d: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10', round: 'both' },
    restore: { d: 'M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5', round: 'both' },
    close: { d: 'M4 4l8 8M12 4l-8 8', width: 1.4, round: 'cap' },
  };
</script>

<script lang="ts">
  let { name }: { name: PanelIconName } = $props();
  const icon = $derived(ICONS[name]);
</script>

<svg
  class="panel-icon"
  width="14"
  height="14"
  viewBox="0 0 16 16"
  fill="none"
  stroke="currentColor"
  stroke-width={icon.width ?? 1.3}
  stroke-linecap={icon.round ? 'round' : undefined}
  stroke-linejoin={icon.round === 'both' ? 'round' : undefined}
  aria-hidden="true"
  data-icon={name}
><path d={icon.d}></path></svg>

<style>
  .panel-icon { display: block; flex-shrink: 0; }
</style>
