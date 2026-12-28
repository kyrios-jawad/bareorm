import type { Theme } from 'vitepress';
import DefaultTheme from 'vitepress/theme-without-fonts';
import '@fontsource-variable/instrument-sans';
import '@fontsource-variable/jetbrains-mono';
import BenchGrid from './BenchGrid.vue';
import BenchLoad from './BenchLoad.vue';
import BenchPair from './BenchPair.vue';
import BenchTable from './BenchTable.vue';
import BenchVersus from './BenchVersus.vue';
import InstallCommand from './InstallCommand.vue';
import './style.css';

const components = { BenchGrid, BenchLoad, BenchPair, BenchTable, BenchVersus, InstallCommand };

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    for (const [name, component] of Object.entries(components)) app.component(name, component);
  },
} satisfies Theme;
