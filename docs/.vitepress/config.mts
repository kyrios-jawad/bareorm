import { defineConfig } from 'vitepress';

const site = 'https://kyrios-jawad.github.io/bareorm/';
const repo = 'https://github.com/kyrios-jawad/bareorm';
const description =
  'BareORM is a fast PostgreSQL ORM for TypeScript, with typed repositories, relations, joins, transactions and migrations. No runtime dependencies.';

export default defineConfig({
  lang: 'en',
  title: 'BareORM',
  titleTemplate: ':title | BareORM',
  description,
  base: '/bareorm/',
  cleanUrls: true,
  lastUpdated: true,
  sitemap: { hostname: site },
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/bareorm/logo.svg' }],
    ['meta', { property: 'og:site_name', content: 'BareORM' }],
    ['meta', { property: 'og:image', content: `${site}social.png` }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    ['meta', { property: 'og:image:alt', content: 'BareORM, a fast PostgreSQL ORM for TypeScript' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],

  /** Each page gets its own canonical address and sharing text. */
  transformHead({ pageData, title, description }) {
    if (pageData.isNotFound) return [['meta', { name: 'robots', content: 'noindex' }]];
    const path = pageData.relativePath.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '');
    const home = path === '';
    const about = home
      ? {
          '@context': 'https://schema.org',
          '@type': 'SoftwareSourceCode',
          name: 'BareORM',
          description,
          url: site,
          codeRepository: repo,
          programmingLanguage: 'TypeScript',
          runtimePlatform: 'Node.js',
          license: 'https://opensource.org/license/mit',
          author: { '@type': 'Person', name: 'Syed Jawad' },
        }
      : {
          '@context': 'https://schema.org',
          '@type': 'TechArticle',
          headline: pageData.title,
          description,
          url: site + path,
          isPartOf: { '@type': 'WebSite', name: 'BareORM', url: site },
        };
    return [
      ['link', { rel: 'canonical', href: site + path }],
      ['meta', { property: 'og:type', content: home ? 'website' : 'article' }],
      ['meta', { property: 'og:title', content: title }],
      ['meta', { property: 'og:description', content: description }],
      ['meta', { property: 'og:url', content: site + path }],
      ['script', { type: 'application/ld+json' }, JSON.stringify(about)],
    ];
  },

  themeConfig: {
    logo: '/logo.svg',
    nav: [
      { text: 'Docs', link: '/guide/getting-started', activeMatch: '/guide/' },
      { text: 'Compare', link: '/compare/', activeMatch: '/compare/' },
      { text: 'Benchmarks', link: '/benchmarks' },
    ],
    sidebar: {
      '/': [
        {
          text: 'Start here',
          items: [
            { text: 'Getting started', link: '/guide/getting-started' },
            { text: 'Configuration', link: '/guide/configuration' },
          ],
        },
        {
          text: 'Working with data',
          items: [
            { text: 'Repositories', link: '/guide/repositories' },
            { text: 'Relations', link: '/guide/relations' },
            { text: 'SQL and joins', link: '/guide/sql' },
            { text: 'Transactions', link: '/guide/transactions' },
          ],
        },
        { text: 'Managing the database', items: [{ text: 'Migrations', link: '/guide/migrations' }] },
        {
          text: 'Performance',
          items: [
            { text: 'How it works', link: '/guide/how-it-works' },
            { text: 'Benchmarks', link: '/benchmarks' },
          ],
        },
        {
          text: 'Comparisons',
          items: [
            { text: 'At a glance', link: '/compare/' },
            { text: 'Prisma', link: '/compare/prisma' },
            { text: 'Drizzle', link: '/compare/drizzle' },
            { text: 'postgres.js', link: '/compare/postgres-js' },
          ],
        },
      ],
    },
    outline: [2, 3],
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: repo }],
    editLink: { pattern: `${repo}/edit/main/docs/:path`, text: 'Edit this page on GitHub' },
    footer: { message: 'Released under the MIT License.', copyright: 'Copyright © 2025 Syed Jawad' },
  },
});
