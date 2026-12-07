import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { assetPaths, serve } from './lib/site.js';

export async function openDatabase(filename) {
    if (filename !== ':memory:') await mkdir(dirname(filename), { recursive: true });
    const sqlite = new DatabaseSync(filename);
    sqlite.exec('PRAGMA foreign_keys = ON');
    sqlite.exec(await readFile(new URL('./drizzle/0001_initial.sql', import.meta.url), 'utf8'));
    const db = {
        prepare(sql) {
            return { bind(...args) {
                const statement = sqlite.prepare(sql);
                return {
                    first: () => statement.get(...args) ?? null,
                    all: () => ({ results: statement.all(...args) }),
                    run: () => statement.run(...args),
                };
            } };
        },
        batch(statements) {
            sqlite.exec('BEGIN IMMEDIATE');
            try {
                const results = statements.map((statement) => statement.all());
                sqlite.exec('COMMIT');
                return results;
            } catch (error) {
                sqlite.exec('ROLLBACK');
                throw error;
            }
        },
    };
    return { db, sqlite };
}

export async function startServer({ port = 3000, origin, filename = '.data/t08.sqlite' } = {}) {
    const { db, sqlite } = await openDatabase(filename);
    const assets = Object.fromEntries(await Promise.all(Object.entries(assetPaths).map(async ([path, [file, , encoding]]) =>
        [path, await readFile(new URL(file, import.meta.url), encoding ?? 'utf8')],
    )));
    const server = createServer(async (req, res) => {
        try {
            const headers = new Headers(req.headers);
            const method = req.method;
            const body = method === 'GET' || method === 'HEAD' ? {} : { body: Readable.toWeb(req), duplex: 'half' };
            const result = await serve(new Request(new URL(req.url, origin), { method, headers, ...body }), db, origin, assets);
            res.writeHead(result.status, Object.fromEntries(result.headers));
            res.end(Buffer.from(await result.arrayBuffer()));
        } catch (error) {
            console.error(error.name);
            if (!res.headersSent) res.writeHead(500);
            res.end();
        }
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
    });
    origin ??= `http://localhost:${server.address().port}`;
    server.once('close', () => sqlite.close());
    return { server, origin, sqlite };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    const { origin } = await startServer({ port: Number(process.env.PORT ?? 3000) });
    console.log(origin);
}
