import { visualizer } from 'rollup-plugin-visualizer'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import wasmpack from 'vite-plugin-wasm-pack'
import wasm from 'vite-plugin-wasm'
import type { OutputOptions } from 'rolldown'
import type { ViteConfig } from 'nuxt/schema'

// https://nuxt.com/docs/api/configuration/nuxt-config

const mapboxToken = process.env.NODE_ENV !== 'production' ? process.env.MAPBOX_TOKEN : process.env.PUBLIC_MAPBOX_TOKEN

export default defineNuxtConfig({
  devtools: {
    enabled: false,
  },

  ssr: false,

  typescript: {
    strict: true,
    typeCheck: true,
    shim: false,
    // Nuxt 4 enables this by default; keep the Nuxt 3 behavior for the Ver2 code
    tsConfig: {
      compilerOptions: {
        noUncheckedIndexedAccess: false,
        allowJs: true,
        resolvePackageJsonExports: false,
      },
    },
  },

  runtimeConfig: {
    public: {
      mapboxToken,
      gtag: '',
    },
  },

  css: [
    '@/assets/scss/reset.scss',
    '@/assets/scss/main.scss',
    '@/assets/scss/m3-theme.css',
    '@fortawesome/fontawesome-svg-core/styles.css',
    'mapbox-gl/dist/mapbox-gl.css',
    'overlayscrollbars/styles/overlayscrollbars.css',
  ],

  hooks: {
    'vite:extendConfig'(config, { isClient }) {
      if (isClient) {
        // Node polyfills are for the browser bundle only; on the server they replace node:module with an empty mock
        config.plugins!.push(nodePolyfills({
          protocolImports: true,
        }))
        // Rolldown (Vite 8) ignores rollupOptions.output.manualChunks here; use codeSplitting instead
        const build = config.build as NonNullable<ViteConfig['build']>
        build.rolldownOptions ??= {}
        build.rolldownOptions.output ??= {}
        const output = build.rolldownOptions.output as OutputOptions
        output.codeSplitting = {
          groups: [
            {
              name: 'mapbox',
              test: (id: string) => id.includes('mapbox-gl') && !id.includes('mapbox-gl.css'),
              priority: 1,
            },
            {
              // Ver3 terrain preview: loaded with a dynamic import, keep it out of the index chunk (ADR 0008)
              name: 'preview',
              test: (id: string) => /[\\/]node_modules[\\/]three[\\/]|[\\/]app[\\/]core[\\/]preview[\\/]/.test(id),
              priority: 1,
            },
            {
              name: 'index',
              test: () => true,
              priority: 0,
            },
          ],
        }
      }
    },
  },

  vite: {
    build: {
      chunkSizeWarningLimit: 2000,
      rollupOptions: {
        plugins: [
          visualizer({
            open: false,
          }),
        ],
      },
    },
    server: {
      watch: {
        usePolling: true,
      },
    },
    define: {
      // 'process.env.POLYGON_CLIPPING_MAX_QUEUE_SIZE': '1000000',
      // 'process.env.POLYGON_CLIPPING_MAX_SWEEPLINE_SEGMENTS': '1000000',
    },
    css: {
      preprocessorOptions: {
        scss: {
          additionalData:
            `@use "@/assets/scss/_variables.scss" as *;
             @use "@/assets/scss/_elements.scss" as *;`,
        },
      },
    },
    plugins: [
      wasm(),
      wasmpack(['./wasm/png_lib', './wasm/effects_lib', './wasm/tiles_lib', './wasm/pipeline_lib']),
    ],
    worker: {
      format: 'es',
      plugins: () => [
        wasm(),
      ],
    },
    optimizeDeps: {
      exclude: ['@jsquash/webp'],
    },
  },

  modules: [
    '@nuxt/eslint',
    '@nuxtjs/device',
    '@nuxt/fonts',
  ],

  components: [
    {
      path: '~/components',
      pathPrefix: false,
    },
  ],

  build: {
    transpile: [
      '@fortawesome/fontawesome-svg-core',
      '@fortawesome/free-solid-svg-icons',
      '@fortawesome/vue-fontawesome',
      '@jsquash/webp',
    ],
  },

  app: {
    head: {
      htmlAttrs: {
        lang: 'en',
        prefix: 'og: http://ogp.me/ns# fb: http://ogp.me/ns/fb# website: http://ogp.me/ns/website#',
      },
      title: 'Terraining - Heightmap Generator for Cities: Skylines',
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no' },
        { name: 'format-detection', content: 'address=no, email=no, telephone=no' },
        { name: 'description', content: 'Heightmap Generator for Cities: Skylines' },
        { name: 'keywords', content: 'Cities: Skylines, Heightmap, Heightmap Generator' },
        { property: 'og:site_name', content: 'Terraining - Heightmap Generator for Cities: Skylines' },
        { property: 'og:type', content: 'website' },
        { property: 'og:url', content: 'https://terraining.ateliernonta.com' },
        { property: 'og:title', content: 'Terraining - Heightmap Generator for Cities: Skylines' },
        { property: 'og:description', content: 'Heightmap Generator' },
        { property: 'og:image', content: 'https://terraining.ateliernonta.com/images/logo.png' },
        { name: 'twitter:card', content: 'summary' },
      ],
      link: [
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
      ],
    },
  },

  // Inter is the only font (400 / 700), self-hosted at build time from Google Fonts
  fonts: {
    families: [
      { name: 'Inter', provider: 'google', weights: [400, 700], styles: ['normal'], display: 'swap', preload: true },
    ],
  },

  compatibilityDate: '2026-12-01',
})
