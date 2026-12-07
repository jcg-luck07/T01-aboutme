import {
    generateAuthenticationOptions, generateRegistrationOptions,
    verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';

const CHALLENGE_AGE = 5 * 60;
const SESSION_AGE = 12 * 60 * 60;
const SESSION_COOKIE = 't08_session';
const BROWSER_COOKIE = 't08_browser';
const tokenPattern = /^[\w-]{43}$/;
const now = () => Math.floor(Date.now() / 1000);
const random = () => isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(32)));
const encode = (value) => isoBase64URL.fromBuffer(new TextEncoder().encode(value));
const digest = async (value) => isoBase64URL.fromBuffer(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
);

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const forbidden = () => new HttpError(403, '이 계정의 자료만 열 수 있습니다.');
const rejected = () => new HttpError(401, '패스키를 확인하지 못했습니다. 등록된 패스키로 다시 시도하세요.');

function json(body, status = 200, cookie) {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (cookie) headers['Set-Cookie'] = cookie;
    return Response.json(body, { status, headers });
}

function readCookie(request, name) {
    const value = request.headers.get('cookie')?.split(';').map((part) => part.trim())
        .find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
    return tokenPattern.test(value || '') ? value : null;
}

function cookie(name, value, age, secure) {
    return `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

async function readJson(request) {
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
        throw new HttpError(415, 'JSON 요청이 필요합니다.');
    }
    const reader = request.body?.getReader();
    if (!reader) throw new HttpError(400, '요청 본문이 비어 있습니다.');
    const buffer = new Uint8Array(32_768);
    let size = 0;
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (size + value.length > buffer.length) {
            await reader.cancel();
            throw new HttpError(413, '요청이 너무 큽니다.');
        }
        buffer.set(value, size);
        size += value.length;
    }
    try {
        const body = JSON.parse(new TextDecoder().decode(buffer.subarray(0, size)));
        if (body && typeof body === 'object' && !Array.isArray(body)) return body;
    } catch {
        // Return the same validation error for invalid JSON and invalid shapes.
    }
    throw new HttpError(400, '요청 본문을 확인해 주세요.');
}

function label(value, field) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 40) {
        throw new HttpError(400, `${field}은(는) 1~40자로 입력해 주세요.`);
    }
    return value.trim();
}

function fictionalNotes() {
    const tag = random().slice(0, 8);
    return [
        ['프로젝트 메모', `가상 프로젝트 ${tag} · 달 기지의 책 대여 화면 초안을 만든다.`],
        ['지원 목록', `가상 기관 ${tag} · 구름 관측소의 체험 프로그램을 살펴본다.`],
        ['회고', `가상 기록 ${tag} · 종이 로봇을 조립하며 순서도를 그려 봤다.`],
    ];
}

const sessionQuery = `SELECT a.id, a.name, s.digest FROM sessions s
    JOIN passkeys p ON p.id = s.passkey_id JOIN accounts a ON a.id = p.account_id
    WHERE s.digest = ? AND s.expires > ?`;

async function currentUser(db, request) {
    const session = readCookie(request, SESSION_COOKIE);
    return session ? db.prepare(sessionQuery).bind(await digest(session), now()).first() : null;
}

function requireUser(user) {
    if (!user) throw new HttpError(401, '패스키 로그인이 필요합니다.');
    return user;
}

async function sendOptions(db, request, secure, kind, options, account = null, session = null) {
    const existing = readCookie(request, BROWSER_COOKIE);
    const browser = existing ?? random();
    const flow = random();
    await db.batch([
        db.prepare('DELETE FROM challenges WHERE expires <= ?').bind(now()),
        db.prepare(`INSERT INTO challenges VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
            .bind(flow, options.challenge, await digest(browser), kind, account?.id ?? null,
                account?.name ?? null, session, now() + CHALLENGE_AGE),
    ]);
    return json({ flow, options }, 200, cookie(BROWSER_COOKIE, browser, SESSION_AGE, secure));
}

async function takeChallenge(db, request, body, kind, session = null) {
    const browser = readCookie(request, BROWSER_COOKIE);
    if (!browser || typeof body.flow !== 'string' || !tokenPattern.test(body.flow)) {
        throw new HttpError(400, '인증 요청을 처음부터 다시 시작해 주세요.');
    }
    const flow = await db.prepare(`DELETE FROM challenges WHERE id = ? AND browser = ?
        AND kind = ? AND session_digest IS ? AND expires > ? RETURNING challenge, account_id, account_name`)
        .bind(body.flow, await digest(browser), kind, session, now()).first();
    if (!flow) throw new HttpError(400, '인증 요청이 만료되었거나 이미 사용되었습니다.');
    return flow;
}

async function registerOptions(ctx, adding) {
    const { db, request, rpID, user, secure, body } = ctx;
    if (adding) requireUser(user);
    else if (user) throw new HttpError(409, '새 계정을 만들려면 먼저 로그아웃해 주세요.');
    const account = adding ? user : { id: random(), name: label(body.accountName, '계정 이름') };
    const existing = adding ? (await db.prepare('SELECT id FROM passkeys WHERE account_id = ?').bind(account.id).all()).results : [];
    const preferences = { device: 'localDevice', phone: 'remoteDevice' };
    const preferredAuthenticatorType = Object.hasOwn(preferences, body.method) ? preferences[body.method] : undefined;
    const options = await generateRegistrationOptions({
        rpName: '자기소개 비공개 영역', rpID, userName: account.name,
        userID: new TextEncoder().encode(account.id), excludeCredentials: existing,
        timeout: CHALLENGE_AGE * 1000, attestationType: 'none',
        preferredAuthenticatorType,
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    return sendOptions(db, request, secure, adding ? 'add' : 'create', options, account, adding ? user.digest : null);
}

async function register(ctx, adding) {
    const { db, request, origin, rpID, secure, user, body } = ctx;
    if (adding) requireUser(user);
    else if (user) throw new HttpError(409, '새 계정을 만들려면 먼저 로그아웃해 주세요.');
    const flow = await takeChallenge(db, request, body, adding ? 'add' : 'create', adding ? user.digest : null);
    const name = label(body.passkeyName, '패스키 이름');
    let verification;
    try {
        verification = await verifyRegistrationResponse({
            response: body.credential, expectedChallenge: flow.challenge,
            expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        });
    } catch {
        throw rejected();
    }
    if (!verification.verified) throw rejected();
    const { credential } = verification.registrationInfo;
    if (await db.prepare('SELECT id FROM passkeys WHERE id = ?').bind(credential.id).first()) {
        throw new HttpError(409, '이미 등록된 패스키입니다.');
    }
    const account = { id: flow.account_id, name: flow.account_name };
    const insert = db.prepare(`INSERT INTO passkeys (id, account_id, public_key, counter, name, created_at)
        SELECT ?, ?, ?, ?, ?, ? WHERE ? IS NULL OR EXISTS (
            SELECT 1 FROM sessions WHERE digest = ? AND expires > ?
        ) RETURNING id`).bind(credential.id, account.id, isoBase64URL.fromBuffer(credential.publicKey),
            credential.counter, name, now(), adding ? user.digest : null, adding ? user.digest : null, now());
    if (adding) {
        if (!await insert.first()) throw new HttpError(401, '세션이 끝났습니다. 다시 로그인해 주세요.');
        return json({ registered: true }, 201);
    }
    const session = random();
    await db.batch([
        db.prepare('INSERT INTO accounts VALUES (?, ?)').bind(account.id, account.name),
        insert,
        ...fictionalNotes().map(([title, text]) => db.prepare('INSERT INTO notes VALUES (?, ?, ?, ?)')
            .bind(random(), account.id, title, text)),
        db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').bind(await digest(session), credential.id, now() + SESSION_AGE),
    ]);
    return json({ registered: true }, 201, cookie(SESSION_COOKIE, session, SESSION_AGE, secure));
}

async function login(ctx) {
    const { db, request, origin, rpID, secure, user, body } = ctx;
    const flow = await takeChallenge(db, request, body, 'login');
    const id = body.credential?.id;
    if (typeof id !== 'string' || id.length > 1400) throw rejected();
    const key = await db.prepare(`SELECT id, account_id, public_key, counter FROM passkeys WHERE id = ?`).bind(id).first();
    const handle = body.credential.response?.userHandle;
    if (!key || (handle != null && handle !== encode(key.account_id))) throw rejected();
    let verification;
    try {
        verification = await verifyAuthenticationResponse({
            response: body.credential, expectedChallenge: flow.challenge, expectedOrigin: origin, expectedRPID: rpID,
            credential: { id, publicKey: isoBase64URL.toBuffer(key.public_key), counter: key.counter },
            requireUserVerification: true,
        });
    } catch {
        throw rejected();
    }
    if (!verification.verified) throw rejected();
    const session = random();
    const change = await db.batch([
        db.prepare('DELETE FROM sessions WHERE expires <= ? OR digest = ?').bind(now(), user?.digest ?? null),
        db.prepare(`INSERT INTO sessions SELECT ?, id, ? FROM passkeys WHERE id = ? AND counter = ? RETURNING digest`)
            .bind(await digest(session), now() + SESSION_AGE, id, key.counter),
        db.prepare(`UPDATE passkeys SET counter = ? WHERE id = ? AND counter = ?`)
            .bind(verification.authenticationInfo.newCounter, id, key.counter),
    ]);
    if (!change[1].results.length) throw rejected();
    return json({ verified: true }, 200, cookie(SESSION_COOKIE, session, SESSION_AGE, secure));
}

async function route(ctx) {
    const { url, db, user, request, secure, rpID } = ctx;
    const path = url.pathname;
    const method = request.method;
    if (method === 'GET' && path === '/api/session') {
        return json({ user: user && { id: user.id, name: user.name } });
    }
    if (method === 'POST' && path === '/api/register/options') return registerOptions(ctx, false);
    if (method === 'POST' && path === '/api/register/verify') return register(ctx, false);
    if (method === 'POST' && path === '/api/passkeys/options') return registerOptions(ctx, true);
    if (method === 'POST' && path === '/api/passkeys/verify') return register(ctx, true);
    if (method === 'POST' && path === '/api/login/options') {
        const { method: preference, credentialIds } = ctx.body;
        const allowCredentials = preference === 'device' && Array.isArray(credentialIds)
            ? credentialIds.slice(0, 8).filter((id) => typeof id === 'string' && /^[\w-]{1,1400}$/.test(id))
                .map((id) => ({ id, transports: ['internal'] }))
            : undefined;
        const options = await generateAuthenticationOptions({ rpID, timeout: CHALLENGE_AGE * 1000,
            userVerification: 'required', allowCredentials });
        if (preference === 'device') options.hints = ['client-device'];
        if (preference === 'phone') options.hints = ['hybrid'];
        return sendOptions(db, request, secure, 'login', options);
    }
    if (method === 'POST' && path === '/api/login/verify') return login(ctx);
    if (method === 'POST' && path === '/api/logout') {
        if (user) await db.prepare('DELETE FROM sessions WHERE digest = ?').bind(user.digest).run();
        return json({ loggedOut: true }, 200, cookie(SESSION_COOKIE, '', 0, secure));
    }
    const accountPath = /^\/api\/accounts\/([\w-]{43})\/private$/.exec(path);
    if (method === 'GET' && (path === '/api/private' || accountPath)) {
        const account = requireUser(user);
        if (accountPath && accountPath[1] !== account.id) throw forbidden();
        const { results } = await db.prepare('SELECT id, title, body FROM notes WHERE account_id = ? ORDER BY title')
            .bind(account.id).all();
        return json({ accountId: account.id, notes: results });
    }
    if (method === 'GET' && path === '/api/passkeys') {
        const { results } = await db.prepare('SELECT id, name, created_at FROM passkeys WHERE account_id = ? ORDER BY created_at, id')
            .bind(requireUser(user).id).all();
        return json({ passkeys: results });
    }
    const keyPath = /^\/api\/passkeys\/([\w-]{1,1400})$/.exec(path);
    if (method === 'DELETE' && keyPath) {
        const account = requireUser(user);
        const key = await db.prepare(`DELETE FROM passkeys WHERE id = ? AND account_id = ?
            AND EXISTS (SELECT 1 FROM passkeys WHERE account_id = ? AND id != ?) RETURNING id`)
            .bind(keyPath[1], account.id, account.id, keyPath[1]).first();
        if (key) return json({ removed: true });
        if (await db.prepare('SELECT id FROM passkeys WHERE id = ? AND account_id = ?').bind(keyPath[1], account.id).first()) {
            throw new HttpError(409, '마지막 패스키는 삭제할 수 없습니다.');
        }
        throw new HttpError(404, '이 계정에서 패스키를 찾지 못했습니다.');
    }
    throw new HttpError(404, '요청한 경로가 없습니다.');
}

export async function handleApi(request, db, origin) {
    const url = new URL(request.url);
    const config = new URL(origin);
    try {
        let body;
        if (request.method !== 'GET') {
            if (request.headers.get('origin') !== config.origin) throw forbidden();
            if (request.method === 'POST') body = await readJson(request);
        }
        const user = await currentUser(db, request);
        return await route({ db, request, url, origin: config.origin, rpID: config.hostname,
            secure: config.protocol === 'https:', user, body });
    } catch (error) {
        if (error instanceof HttpError) return json({ error: error.message }, error.status);
        console.error('T08 API failure', error?.name || 'Error');
        return json({ error: '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500);
    }
}
