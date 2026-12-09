/**
 * Backend test setup: make every git the tests spawn — the helpers' and
 * GitService's own — ignore the machine's system and global git config.
 *
 * Without this, a developer config such as `core.autocrlf=true` (the Git for
 * Windows default) applies to GitService but not to files the tests write
 * directly, so working-tree checks see CRLF where the test wrote LF. CI on
 * Linux has no such config, which is why this only showed up on Windows.
 * Tests that need a global config (user-config) still set their own through
 * `GitService.setExtraEnv`, which wins over these.
 */
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_SYSTEM = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
