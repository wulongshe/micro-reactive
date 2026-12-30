import { defineConfig } from 'vitepress'

// https://vitepress.dev/reference/site-config
export default defineConfig({
  base: process.env.VITEPRESS_BASE || '/',
  title: 'Micro Reactive',
  description: 'Zero-dependency fine-grained reactive core based on Callable Path-Lens Proxy and Push-Pull Signal Graph',
  themeConfig: {
    // https://vitepress.dev/reference/default-theme-config
    nav: [
      { text: 'Home', link: '/' },
      { text: 'API', link: '/API' },
      { text: 'AI & MCP', link: '/ai' },
    ],
    sidebar: [
      {
        text: 'Documentation',
        items: [
          { text: 'Overview', link: '/' },
          { text: 'API Reference', link: '/API' },
          { text: 'AI & MCP Integration', link: '/ai' },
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
