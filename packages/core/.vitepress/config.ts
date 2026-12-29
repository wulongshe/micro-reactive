import { defineConfig } from 'vitepress'

// https://vitepress.dev/reference/site-config
export default defineConfig({
  title: 'Micro Reactive',
  description: 'Zero-dependency fine-grained reactive core based on Callable Path-Lens Proxy and Push-Pull Signal Graph',
  themeConfig: {
    // https://vitepress.dev/reference/default-theme-config
    nav: [
      { text: 'Home', link: '/' },
      { text: 'API', link: '/API' },
    ],
    sidebar: [
      {
        text: 'Documentation',
        items: [
          { text: 'Overview', link: '/' },
          { text: 'API Reference', link: '/API' },
        ],
      },
    ],
    socialLinks: [{ icon: 'github', link: 'https://github.com/wulongshe/micro-reactive' }],
    search: {
      provider: 'local',
    },
  },
  markdown: {
    theme: {
      light: 'light-plus',
      dark: 'github-dark',
    },
  },
})
