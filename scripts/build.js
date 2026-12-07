import { build } from 'esbuild';
import { cp, mkdir, readFile } from 'node:fs/promises';
import { assetPaths } from '../lib/site.js';

const assets = Object.fromEntries(await Promise.all(Object.entries(assetPaths).map(async ([route, [file, , encoding]]) =>
    [route, await readFile(file, encoding ?? 'utf8')],
)));
await build({
    stdin: { resolveDir: process.cwd(), contents: `
        import { serve } from './lib/site.js';
        const assets = ${JSON.stringify(assets)};
        const origin = 'https://t08-aboutme-passkeys.shapedmount64.chatgpt.site';
        export default { fetch(request, env) { return serve(request, env.DB, origin, assets); } };
    ` },
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022', outfile: 'dist/server/index.js',
});
await mkdir('dist/.openai', { recursive: true });
await cp('.openai/hosting.json', 'dist/.openai/hosting.json');
await cp('drizzle', 'dist/.openai/drizzle', { recursive: true });
