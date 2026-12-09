import { mount } from 'svelte';
import SidebarApp from './SidebarApp.svelte';
import './styles/global.css';
import { preloadLazyWhenIdle } from './lib/lazy';

// Entry for the graph view in the Source Control panel (see vite.sidebar.config.ts): the
// graph without the details panel, so Shiki never enters this bundle.

const app = mount(SidebarApp, { target: document.getElementById('app')! });

// The modals (and the markdown lexer) are lazy chunks (lib/lazy.ts): load them
// once the graph is up, so the first one opened doesn't wait.
preloadLazyWhenIdle();

export default app;
