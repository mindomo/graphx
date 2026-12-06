import { mount } from 'svelte';
import SidebarApp from './SidebarApp.svelte';
import './styles/global.css';

// Entry for the graph view in the Source Control panel (see vite.sidebar.config.ts): the
// graph without the details panel, so Shiki never enters this bundle.

const app = mount(SidebarApp, { target: document.getElementById('app')! });

export default app;
