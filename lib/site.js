import { handleApi } from './app.js';

export const assetPaths = {
    '/': ['index.html', 'text/html'],
    '/private/': ['private/index.html', 'text/html'],
    '/private/style.css': ['private/style.css', 'text/css'],
    '/private/app.js': ['private/app.js', 'text/javascript'],
    '/private/webauthn.js': ['node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js', 'text/javascript'],
};

export function serve(request, db, origin, assets) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) return handleApi(request, db, origin);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    if (pathname === '/private') return new Response(null, { status: 308, headers: { Location: '/private/' } });
    if (!Object.hasOwn(assetPaths, pathname)) return new Response('Not Found', { status: 404 });
    const [, type] = assetPaths[pathname];
    const unsafeInline = pathname === '/' ? " 'unsafe-inline'" : '';
    const headers = {
        'Content-Type': `${type}; charset=utf-8`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'same-origin',
        'Content-Security-Policy': `default-src 'self'; script-src 'self'${unsafeInline}; style-src 'self'${unsafeInline} https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
        'Permissions-Policy': 'publickey-credentials-get=(self), publickey-credentials-create=(self)',
    };
    return new Response(request.method === 'HEAD' ? null : assets[pathname], { headers });
}
