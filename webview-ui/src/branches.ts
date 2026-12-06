import { mount } from 'svelte';
import BranchesApp from './BranchesApp.svelte';
import './styles/global.css';

// Entry for the Branches view in the Source Control panel (see
// vite.branches.config.ts): the branch tree and Compare Branches' file list.

const app = mount(BranchesApp, { target: document.getElementById('app')! });

export default app;
