import { mount } from 'svelte';
import App from './App.svelte';
import './styles/global.css';
import { preloadLazyWhenIdle } from './lib/lazy';

const app = mount(App, { target: document.getElementById('app')! });

// The modals (and the markdown lexer) are lazy chunks (lib/lazy.ts): load them
// once the graph is up, so the first one opened doesn't wait.
preloadLazyWhenIdle();

export default app;
