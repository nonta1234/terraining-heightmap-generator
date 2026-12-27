import { visualizer } from 'rollup-plugin-visualizer'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import wasmpack from 'vite-plugin-wasm-pack'
import wasm from 'vite-plugin-wasm'
import type { OutputOptions, Plugin } from 'rolldown'
import type { ViteConfig } from 'nuxt/schema'

// https://nuxt.com/docs/api/configuration/nuxt-config

const mapboxToken = process.env.NODE_ENV !== 'production' ? process.env.MAPBOX_TOKEN : process.env.PUBLIC_MAPBOX_TOKEN

/**
 * MapLibre (OpenFreeMap map images, history pictures) marks the browser's own Set and Error classes with the property
 * mapbox-gl uses for its classes too. mapbox-gl then takes a Set for a class of its own and throws on every tile
 * request: the map stops loading once MapLibre is there. MapLibre gets a name of its own (same length, so that the
 * source map still fits). Its worker has a global scope of its own and needs nothing
 */
const maplibreClassKey = (): Plugin => ({
  name: 'maplibre-class-key',
  transform(code, id) {
    if (!/[\\/]maplibre-gl[\\/]dist[\\/]maplibre-gl\.mjs(\?|$)/.test(id)) return
    if (!code.includes('_classRegistryKey')) this.error('maplibre-gl no longer has _classRegistryKey: check how it registers classes next to mapbox-gl')
    return { code: code.replaceAll('_classRegistryKey', '_maplibreClassKey'), map: null }
  },
})

export default defineNuxtConfig({
  devtools: {
    enabled: false,
  },

  ssr: false,

  typescript: {
    strict: true,
    typeCheck: true,
    shim: false,
    tsConfig: {
      compilerOptions: {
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
    'mapbox-gl/dist/mapbox-gl.css',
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
              // OpenFreeMap map images (ADR 0023): loaded with a dynamic import when one is made, out of the index chunk
              name: 'maplibre',
              test: (id: string) => /[\\/]node_modules[\\/]maplibre-gl[\\/]/.test(id) && !id.endsWith('.css'),
              includeDependenciesRecursively: false,
              priority: 1,
            },
            {
              // Terrain preview: loaded with a dynamic import, keep it out of the index chunk (ADR 0008). A static import
              // of any module of this chunk loads all of it (Three.js included) at start, so it holds only the modules
              // the dynamic import alone reaches: not their dependencies the app also uses (turf, the stage parameters,
              // includeDependenciesRecursively defaults to true), and not the files of core/preview the app imports at start
              // (colors, forestTuning, groundImage, landShares with its seaReach, viewImage) or a module outside it (meshLimits: core/contours/labels): with one of them here the production build does not
              // start, as this chunk then runs before the modules it needs. Add any further one to the list
              name: 'preview',
              test: (id: string) => /[\\/]node_modules[\\/]three[\\/]|[\\/]app[\\/]core[\\/]preview[\\/](?!(?:colors|forestTuning|groundImage|landShares|meshLimits|seaReach|viewImage)\.ts)/.test(id),
              includeDependenciesRecursively: false,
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
    css: {
      preprocessorOptions: {
        scss: {
          additionalData:
            '@use "@/assets/scss/_variables.scss" as *;',
        },
      },
    },
    plugins: [
      maplibreClassKey(),
      wasm(),
      wasmpack(['./wasm/png_lib', './wasm/pipeline_lib']),
    ],
    worker: {
      format: 'es',
      plugins: () => [
        wasm(),
      ],
    },
    optimizeDeps: {
      // maplibre-gl: pre-bundled, it would not go through maplibreClassKey
      exclude: ['@jsquash/webp', 'maplibre-gl'],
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
      '@jsquash/webp',
    ],
  },

  app: {
    head: {
      htmlAttrs: {
        lang: 'en',
        prefix: 'og: http://ogp.me/ns# fb: http://ogp.me/ns/fb# website: http://ogp.me/ns/website#',
      },
      title: 'Terraining - Heightmap Generator',
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no' },
        { name: 'format-detection', content: 'address=no, email=no, telephone=no' },
        { name: 'description', content: 'Heightmap Generator' },
        { name: 'keywords', content: 'Cities: Skylines, Heightmap, Heightmap Generator' },
        { property: 'og:site_name', content: 'Terraining - Heightmap Generator' },
        { property: 'og:type', content: 'website' },
        { property: 'og:url', content: 'https://terraining.ateliernonta.com' },
        { property: 'og:title', content: 'Terraining - Heightmap Generator' },
        { property: 'og:description', content: 'Heightmap Generator' },
        { property: 'og:image', content: 'https://terraining.ateliernonta.com/images/logo.png' },
        { name: 'twitter:card', content: 'summary' },
      ],
      link: [
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
      ],
    },
  },

  // Inter (400 / 700), and Inter Tight (400) for the entries of the History tab; self-hosted at build time from Google Fonts
  fonts: {
    families: [
      { name: 'Inter', provider: 'google', weights: [400, 700], styles: ['normal'], display: 'swap', preload: true },
      { name: 'Inter Tight', provider: 'google', weights: [400], styles: ['normal'], display: 'swap' },
    ],
  },

  compatibilityDate: '2026-12-01',
})
