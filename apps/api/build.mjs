import { build } from 'esbuild'

/** Bundles our workspace packages (TypeScript sources) and leaves third-party dependencies to node_modules. */
const externalizeThirdParty = {
  name: 'externalize-third-party',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path.startsWith('@floorline/')) return undefined
      return { path: args.path, external: true }
    })
  },
}

await build({
  entryPoints: [
    'src/main.ts',
    'src/scripts/set-webhook.ts',
    'src/scripts/migrate.ts',
    'src/scripts/configure-bot.ts',
  ],
  outdir: 'dist',
  outbase: 'src',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  plugins: [externalizeThirdParty],
})
