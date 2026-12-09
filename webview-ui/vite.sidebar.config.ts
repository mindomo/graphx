import { bundleConfig } from './vite.base';

// The sidebar graph (src/sidebar.ts). No Shiki: keep CommitDetails and the
// highlighter out of anything it imports. See vite.base.ts.
export default bundleConfig('sidebar');
