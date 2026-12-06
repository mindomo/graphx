<script lang="ts">
  import { fileIconStore } from '../../lib/stores/fileIcons.svelte';
  import { iconFontFamily } from '../../lib/utils/fileIcons';

  // Theme icon for a file or folder row: an image, or a glyph of the theme's
  // icon font (Seti, VS Code's default). A folder shows nothing when the theme
  // has no folder icons, as in VS Code's own trees; the plain codicon stands in
  // only when no icon theme is loaded at all.
  let { path, folder = false, expanded = false }: { path: string; folder?: boolean; expanded?: boolean } = $props();

  const icon = $derived(folder ? fileIconStore.folderIcon(path, expanded) : fileIconStore.fileIcon(path));
  const glyphStyle = $derived.by(() => {
    if (!icon || !('glyph' in icon)) return '';
    const g = icon.glyph;
    const size = g.size ?? fileIconStore.theme?.fonts?.find(f => f.id === g.font)?.size;
    return [
      `font-family: "${iconFontFamily(g.font)}"`,
      g.color ? `color: ${g.color}` : '',
      size ? `font-size: ${size}` : '',
    ].filter(Boolean).join('; ');
  });
</script>

{#if icon && 'src' in icon}
  <img class="file-icon" src={icon.src} alt="" aria-hidden="true" draggable="false" />
{:else if icon}
  <span class="file-icon font-icon" style={glyphStyle} aria-hidden="true">{icon.glyph.char}</span>
{:else if !fileIconStore.theme}
  <i class="codicon" class:codicon-file={!folder} class:codicon-folder={folder}></i>
{:else if !folder}
  <span class="file-icon" aria-hidden="true"></span>
{/if}

<style>
  .file-icon {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    object-fit: contain;
  }

  /* Centred in the 16px box like VS Code draws font icons; the theme's size
     (Seti: 150%) can make the glyph overhang it. */
  .font-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
    overflow: visible;
    -webkit-font-smoothing: antialiased;
  }
</style>
