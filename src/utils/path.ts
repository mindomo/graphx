/**
 * Compare two filesystem paths for equality, tolerating the format differences
 * that arise between VS Code's `Uri.fsPath` (backslashes on Windows, and a
 * possibly different drive-letter case) and git's `rev-parse --show-toplevel`
 * output (forward slashes, lowercase drive). Without this, comparing the two by
 * exact string — or by `path.resolve`, which normalizes separators but not case
 * — silently fails on Windows and points the UI at the wrong repository.
 *
 * Mirrors the case-insensitive normalization already used for repo de-duplication
 * in RepoDiscoveryService. See issue #30.
 */
function canonical(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** A key for maps of repositories: equal for paths {@link samePath} calls equal. */
export function pathKey(p: string): string {
  return canonical(p);
}

export function samePath(a: string, b: string): boolean {
  if (!a || !b) { return false; }
  return canonical(a) === canonical(b);
}

/**
 * `child` relative to `parent` with forward slashes, compared the same tolerant
 * way as {@link samePath} (so the result is lowercased); null when `child` is
 * not inside `parent`.
 */
export function relativeInside(parent: string, child: string): string | null {
  if (!parent || !child) { return null; }
  const p = canonical(parent);
  const c = canonical(child);
  return c.startsWith(`${p}/`) ? c.slice(p.length + 1) : null;
}

export function isInsidePath(parent: string, child: string): boolean {
  return relativeInside(parent, child) !== null;
}
