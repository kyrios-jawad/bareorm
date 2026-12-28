import type { Theme } from 'vitepress';
import DefaultTheme from 'vitepress/theme-without-fonts';
import '@fontsource-variable/instrument-sans';
import '@fontsource-variable/jetbrains-mono';
import BenchGrid from './BenchGrid.vue';
import BenchPair from './BenchPair.vue';
import BenchTable from './BenchTable.vue';
import InstallCommand from './InstallCommand.vue';
import './style.css';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('BenchGrid', BenchGrid).component('BenchPair', BenchPair);
    app.component('BenchTable', BenchTable).component('InstallCommand', InstallCommand);
  },
} satisfies Theme;
