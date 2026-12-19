/**
 * Searching the graph's loaded commits, shared by the editor graph's SearchBar
 * and the sidebar's SidebarSearch: a commit matches when its subject, body,
 * author, hash or a branch/tag/HEAD on it contains the query (case ignored).
 * The graph's commits come without their body: the extension matches those
 * (`searchBodies`) and they are merged in when the answer comes.
 */
import { commitStore } from './stores/commits.svelte';
import { request } from './host';

export interface CommitSearchCallbacks {
  /** The matching hashes in graph order, and the query they match; null: no search. */
  onResults: (matchedHashes: Set<string> | null, query: string) => void;
  /** Go to this match. */
  onNavigate: (hash: string) => void;
}

/** Typing waits this long before searching. */
export const SEARCH_DEBOUNCE_MS = 150;

export class CommitSearch {
  /** What the field holds. */
  query = $state('');
  /** The matches, in graph order. */
  matchedHashes = $state<string[]>([]);
  /** Index of the current match in `matchedHashes`; -1: none. */
  currentIndex = $state(-1);
  /** The query (trimmed, lowercased) the matches are for; '' before the first search. */
  searchedQuery = $state('');

  // One lowercased haystack per commit, so typing only scans cached strings
  // instead of rebuilding them for every commit on every keystroke. Rebuilt
  // only when the commit list changes.
  #haystacks = $derived.by(() => {
    const list: Array<{ hash: string; text: string }> = [];
    for (const commit of commitStore.commits) {
      const text = [
        commit.subject,
        commit.body ?? '',
        commit.author.name,
        commit.author.email,
        commit.hash,
        commit.abbreviatedHash,
        ...commit.refs
          .filter(r => r.type === 'branch' || r.type === 'remote-branch' || r.type === 'tag')
          .flatMap(r => r.type === 'remote-branch' && r.remote ? [r.name, `${r.remote}/${r.name}`] : [r.name]),
        ...(commit.refs.some(r => r.type === 'head') ? ['HEAD'] : []),
      ].join(' ').toLowerCase();
      list.push({ hash: commit.hash, text });
    }
    return list;
  });

  /** Bumped by every search and clear: a late body-match answer for an older query is dropped. */
  #seq = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #callbacks: CommitSearchCallbacks;

  constructor(callbacks: CommitSearchCallbacks) {
    this.#callbacks = callbacks;
  }

  /** There is a query and at least one match. */
  get hasMatches(): boolean {
    return this.matchedHashes.length > 0;
  }

  /** Searches for the query now. */
  search() {
    const q = this.query.trim().toLowerCase();
    if (!q) {
      this.clear();
      return;
    }
    // A new query starts at its first match.
    this.currentIndex = -1;
    this.searchedQuery = q;
    this.#run(q);
  }

  /** The commits changed (Load more, a refresh): match the searched query again, staying on the current match. */
  refresh() {
    if (this.searchedQuery) this.#run(this.searchedQuery);
  }

  #run(q: string) {
    const found = new Set<string>();
    for (const { hash, text } of this.#haystacks) {
      if (text.includes(q)) found.add(hash);
    }
    this.#show(found, q);

    const seq = ++this.#seq;
    request('searchBodies', { query: q }).then(hashes => {
      if (seq !== this.#seq) return;
      const before = found.size;
      for (const h of hashes) found.add(h);
      if (found.size !== before) this.#show(found, q);
    }, () => { /* body matches are extra; the rest stands */ });
  }

  /** The field changed: search once typing pauses (an emptied field clears at once). */
  input() {
    if (!this.query.trim()) {
      this.clear();
      return;
    }
    this.#cancelTimer();
    this.#timer = setTimeout(() => { this.#timer = null; this.search(); }, SEARCH_DEBOUNCE_MS);
  }

  /** Enter: the next match (Shift: the previous one), or a search when there is none yet. */
  enter(shift: boolean) {
    if (shift) this.prev();
    else if (this.hasMatches && this.query.trim()) this.next();
    else this.search();
  }

  prev() {
    const n = this.matchedHashes.length;
    if (n === 0) return;
    this.currentIndex = (this.currentIndex - 1 + n) % n;
    this.#callbacks.onNavigate(this.matchedHashes[this.currentIndex]);
  }

  next() {
    const n = this.matchedHashes.length;
    if (n === 0) return;
    this.currentIndex = (this.currentIndex + 1) % n;
    this.#callbacks.onNavigate(this.matchedHashes[this.currentIndex]);
  }

  /** Empties the field and ends the search. */
  clear() {
    this.#seq++;
    this.#cancelTimer();
    this.query = '';
    this.searchedQuery = '';
    this.matchedHashes = [];
    this.currentIndex = -1;
    this.#callbacks.onResults(null, '');
  }

  /** The owner is going away: no pending search may run after it. */
  dispose() {
    this.#seq++;
    this.#cancelTimer();
  }

  #cancelTimer() {
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }

  /** Shows these matches in graph order; stays on the current match when it is still one. */
  #show(found: Set<string>, q: string) {
    const current = this.currentIndex >= 0 ? this.matchedHashes[this.currentIndex] : undefined;
    const matched = this.#haystacks.filter(h => found.has(h.hash)).map(h => h.hash);
    this.matchedHashes = matched;
    this.#callbacks.onResults(new Set(matched), q);
    const keep = current !== undefined && found.has(current) ? matched.indexOf(current) : -1;
    if (keep >= 0) {
      this.currentIndex = keep;
      return;
    }
    this.currentIndex = matched.length > 0 ? 0 : -1;
    if (matched.length > 0) this.#callbacks.onNavigate(matched[0]);
  }
}
