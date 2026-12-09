/**
 * The one `git log` format for commit rows (the graph, pinned slices, ranges,
 * search, the rebase editor), parsed by `parseCommitRecord` in git-parser.ts:
 * keep the two in step.
 *
 * Each record starts with {@link LOG_RECORD_SEP}, fields are NUL-separated:
 * hash, abbreviated hash, author name/email/date, committer name/email/date,
 * subject, parents, decorations, body. Signature status (`%G?`) is left out
 * on purpose: it makes git verify every commit's GPG/SSH signature (#73); the
 * graph asks for it lazily (getSignatureStatuses). Names and emails use the
 * `.mailmap`-aware `%aN/%aE/%cN/%cE`, as `git log` itself and `shortlog` (the
 * stats view) do. Callers pass `--decorate=full` so `%D` has full ref names.
 */
export const LOG_FORMAT =
  '%x01%x02%x03%H%x00%h%x00%aN%x00%aE%x00%aI%x00%cN%x00%cE%x00%cI%x00%s%x00%P%x00%D%x00%b';

/** `--format=` argument for {@link LOG_FORMAT}. */
export const LOG_FORMAT_ARG = `--format=${LOG_FORMAT}`;

/**
 * Starts every record. Three control bytes, not one: a single `\x01` can be
 * typed into a subject, body or tag message (`git commit -m` keeps arbitrary
 * unicode) and would split a record in two; three in a row never appear.
 * ASCII, so splitting raw UTF-8 bytes on it never cuts a character.
 */
export const LOG_RECORD_SEP = '\x01\x02\x03';
