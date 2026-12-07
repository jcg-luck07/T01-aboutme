import assert from 'node:assert/strict';
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { startServer } from '../server.js';

const json = (data) => JSON.stringify(data);
const pathOf = (request) => new URL(request.url()).pathname;
const evidence = process.env.EVIDENCE_DIR;
const browserPath = process.env.BROWSER_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

test('패스키 등록·로그인·취소·재사용·삭제와 계정별 메모 접근 제어', { timeout: 90_000 }, async (t) => {
    await access(browserPath);
    const target = process.env.TEST_ORIGIN;
    const local = target ? null : await startServer({ port: 0, filename: ':memory:' });
    const origin = target ?? local.origin;
    if (local) t.after(() => new Promise((resolve, reject) => local.server.close((error) => error ? reject(error) : resolve())));
    if (evidence) await mkdir(evidence, { recursive: true });
    const browser = await chromium.launch({ executablePath: browserPath, headless: true });
    t.after(() => browser.close());
    const a = await browser.newContext({ viewport: { width: 1000, height: 850 } });
    const b = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await a.newPage();
    const other = await b.newPage();

    async function save(page, name) {
        if (evidence) await page.screenshot({ path: join(evidence, `${name}.png`), fullPage: true, animations: 'disabled' });
    }

    async function call(context, path, status, options = {}, originHeader = origin) {
        const response = await context.request.fetch(`${origin}${path}`, {
            ...options, headers: { Origin: originHeader, ...options.headers },
        });
        assert.equal(response.status(), status, path);
        assert.equal(response.headers()['cache-control'], 'no-store');
        return response.json();
    }

    async function useAuthenticator(client, transport = 'usb') {
        const { authenticatorId } = await client.send('WebAuthn.addVirtualAuthenticator', { options: {
            protocol: 'ctap2', transport, hasResidentKey: true, hasUserVerification: true,
            isUserVerified: true, automaticPresenceSimulation: true,
        } });
        return authenticatorId;
    }

    async function configure(page) {
        const client = await page.context().newCDPSession(page);
        await client.send('WebAuthn.enable');
        return client;
    }

    async function form(page, selector, account, keyName) {
        if (account) {
            await page.locator('#signup summary').click();
            await page.locator('[name=accountName]').fill(account);
        }
        await page.locator(`${selector} [name=passkeyName]`).fill(keyName);
    }

    async function perform(page, prefix, click, code) {
        const options = page.waitForResponse((response) => pathOf(response.request()) === `${prefix}/options`);
        const verify = page.waitForResponse((response) => pathOf(response.request()) === `${prefix}/verify`);
        await click();
        const [start, end] = await Promise.all([options, verify]);
        assert.equal(start.status(), 200);
        assert.equal(end.status(), code);
        const { options: settings } = await start.json();
        return { settings, challenge: settings.challenge, request: end.request().postDataJSON(), response: await end.json() };
    }

    const publicPage = await page.goto(origin);
    assert.equal(publicPage.status(), 200);
    const infoButton = page.getByRole('button', { name: '공개/비공개 정보' });
    const privateLink = page.getByRole('link', { name: '비공개 영역', exact: true });
    assert.equal(await infoButton.evaluate((button) => button.nextElementSibling?.className), 'info-btn');
    await page.setViewportSize({ width: 390, height: 844 });
    const [infoBox, privateBox] = await Promise.all([infoButton.boundingBox(), privateLink.boundingBox()]);
    assert.equal(infoBox.y, privateBox.y);
    assert.equal(infoBox.height, privateBox.height);
    await page.setViewportSize({ width: 1000, height: 850 });
    await infoButton.click();
    await page.getByRole('dialog', { name: '공개하는 정보 범위' }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await infoButton.evaluate((button) => button === document.activeElement), true);
    const guestPage = await privateLink.click().then(() => page.content());
    assert.doesNotMatch(guestPage, /달 기지|구름 관측소|종이 로봇|type="password"/);
    await page.locator('#guest').waitFor();
    assert.equal(await page.locator('#notes article').count(), 0);
    const guest = await call(a, '/api/private', 401);
    await save(page, '01-로그인-전');
    await t.test('기기 인증기가 없으면 등록·로그인 요청과 USB 창을 띄우지 않는다', async () => {
        const opened = [];
        const record = (request) => opened.push(pathOf(request));
        page.on('request', record);
        await page.evaluate(() => {
            PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = async () => false;
            navigator.credentials.create = () => { throw new Error('예상하지 못한 등록 창'); };
            navigator.credentials.get = () => { throw new Error('예상하지 못한 로그인 창'); };
        });
        await page.locator('#login').click();
        await page.getByRole('status').getByText(/이 브라우저에서 기기 PIN/).waitFor();
        const phoneAccess = page.locator('#phone-access');
        assert.equal(await phoneAccess.evaluate((element) => element.open), true);
        const qr = phoneAccess.locator('img');
        await qr.waitFor({ state: 'visible' });
        await qr.evaluate((image) => image.decode());
        assert.equal(await phoneAccess.getByRole('link').getAttribute('href'),
            'https://t08-aboutme-passkeys.shapedmount64.chatgpt.site/private/');
        await form(page, '#create', '가상 진단 계정', '가상 패스키');
        await page.locator('#create button[value=device]').click();
        await page.getByRole('status').getByText(/이 브라우저에서 기기 PIN/).waitFor();
        assert.equal(opened.some((path) => path.startsWith('/api/')), false);
        page.off('request', record);
        await page.reload();
    });
    await other.goto(`${origin}/private/`);
    const ca = await configure(page);
    const cb = await configure(other);
    const key1 = await useAuthenticator(ca);
    await useAuthenticator(cb, 'internal');

    await form(page, '#create', '가상 계정 A', '가상 보안 키 A1');
    const cancelledOptions = page.waitForResponse((response) => pathOf(response.request()) === '/api/register/options');
    await ca.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: key1, enabled: false });
    await page.locator('#create button[value=other]').click();
    const cancelled = await (await cancelledOptions).json();
    await page.getByRole('button', { name: '패스키 요청 취소' }).click();
    await page.getByText('패스키 요청이 취소되었거나 시간 안에 완료되지 않았습니다.').waitFor();
    assert.equal((await call(a, '/api/session', 200)).user, null);
    assert.equal((await ca.send('WebAuthn.getCredentials', { authenticatorId: key1 })).credentials.length, 0);
    if (local) assert.equal(local.sqlite.prepare('SELECT COUNT(*) AS count FROM passkeys').get().count, 0);
    await ca.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: key1, enabled: true });

    const first = await perform(page, '/api/register', () => page.locator('#create button[value=other]').click(), 201);
    assert.equal(first.settings.authenticatorSelection.authenticatorAttachment, undefined);
    await page.getByText('첫 패스키를 등록했습니다.').waitFor();
    assert.notEqual(first.challenge, cancelled.options.challenge);
    const evidenceKey = local?.sqlite.prepare('SELECT public_key, name FROM passkeys').get();
    if (evidenceKey) assert.equal(evidenceKey.name, '가상 보안 키 A1');
    await page.locator('#logout').click();
    await page.getByText('로그아웃했습니다.').waitFor();
    const usbLogin = await perform(page, '/api/login', () => page.locator('#login-other').click(), 200);
    assert.equal(usbLogin.settings.hints, undefined);
    await page.getByText('로그인했습니다.').waitFor();
    const key1Data = (await ca.send('WebAuthn.getCredentials', { authenticatorId: key1 })).credentials[0];
    await ca.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: key1 });
    const key2 = await useAuthenticator(ca, 'internal');
    await form(page, '#add', null, '가상 기기 패스키 A2');
    const second = await perform(page, '/api/passkeys', () => page.locator('#add button[value=device]').click(), 201);
    assert.equal(second.settings.authenticatorSelection.authenticatorAttachment, 'platform');
    assert.deepEqual(second.settings.hints, ['client-device']);
    assert.equal(second.request.credential.authenticatorAttachment, 'platform');
    const phoneRegistration = await call(b, '/api/register/options', 200, {
        method: 'POST', data: { method: 'phone', accountName: '가상 휴대폰 계정' },
    });
    assert.deepEqual(phoneRegistration.options.hints, ['hybrid']);
    const phoneLogin = await call(b, '/api/login/options', 200, { method: 'POST', data: { method: 'phone' } });
    assert.deepEqual(phoneLogin.options.hints, ['hybrid']);
    await page.getByText('패스키를 추가했습니다.').waitFor();
    assert.notEqual(first.challenge, second.challenge);
    assert.equal(await page.locator('#keys li').count(), 2);
    assert.equal(await page.locator('#keys time').count(), 2);
    await save(page, '02-패스키-두-개');

    await form(other, '#create', '가상 계정 B', '가상 기기 패스키 B');
    await perform(other, '/api/register', () => other.locator('#create button[value=device]').click(), 201);
    await other.getByText('첫 패스키를 등록했습니다.').waitFor();
    assert.equal(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    const mineA = await call(a, '/api/private', 200);
    const mineB = await call(b, '/api/private', 200);
    assert.equal(mineA.notes.length, 3);
    assert.equal(mineB.notes.length, 3);
    assert.notEqual(mineA.notes[0].body, mineB.notes[0].body);
    const crossAB = await call(a, `/api/accounts/${mineB.accountId}/private`, 403);
    const crossBA = await call(b, `/api/accounts/${mineA.accountId}/private`, 403);
    const forced = await call(a, `/api/private?accountId=${mineB.accountId}`, 200);
    assert.deepEqual(forced, mineA);
    assert.deepEqual(await call(a, '/api/private', 200), mineA);
    assert.deepEqual(await call(b, '/api/private', 200), mineB);

    const oldSession = (await a.cookies()).find(({ name }) => name === 't08_session');
    await page.locator('#logout').click();
    await page.getByText('로그아웃했습니다.').waitFor();
    const loggedOut = await call(a, '/api/private', 401, { headers: { Cookie: `t08_session=${oldSession.value}` } });

    await page.route('**/api/login/verify', async (route) => {
        const data = route.request().postDataJSON();
        const signature = Buffer.from(data.credential.response.signature, 'base64url');
        signature[signature.length - 1] ^= 1;
        data.credential.response.signature = signature.toString('base64url');
        await route.continue({ postData: json(data) });
    }, { times: 1 });
    const failed = await perform(page, '/api/login', () => page.locator('#login').click(), 401);
    await page.getByText(failed.response.error).waitFor();
    const ok = await perform(page, '/api/login', () => page.locator('#login').click(), 200);
    assert.deepEqual(ok.settings.hints, ['client-device']);
    assert.deepEqual(ok.settings.allowCredentials, [{ id: second.request.credential.id, type: 'public-key', transports: ['internal'] }]);
    await page.getByText('로그인했습니다.').waitFor();
    assert.notEqual(failed.challenge, ok.challenge);
    const replay = await call(a, '/api/login/verify', 400, { method: 'POST', data: ok.request });
    const fresh = await call(a, '/api/login/options', 200, { method: 'POST', data: {} });
    const staleSignature = await call(a, '/api/login/verify', 401, {
        method: 'POST', data: { ...ok.request, flow: fresh.flow },
    });

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '가상 보안 키 A1 패스키 삭제' }).click();
    await page.getByText(/패스키를 삭제했습니다/).waitFor();
    assert.equal(await page.locator('#keys li').count(), 1);
    const remaining = (await call(a, '/api/passkeys', 200)).passkeys[0];
    const lastKey = await call(a, `/api/passkeys/${remaining.id}`, 409, { method: 'DELETE' });
    await page.locator('#logout').click();
    await page.getByText('로그아웃했습니다.').waitFor();
    const afterDelete = await perform(page, '/api/login', () => page.locator('#login').click(), 200);
    await page.getByText('로그인했습니다.').waitFor();
    await save(page, '03-삭제-후-로그인');
    assert.deepEqual(await call(a, '/api/private', 200), mineA);
    await page.locator('#logout').click();
    await page.getByText('로그아웃했습니다.').waitFor();
    await ca.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: key2 });
    const revoked = await useAuthenticator(ca);
    await ca.send('WebAuthn.addCredential', { authenticatorId: revoked, credential: key1Data });
    const deleted = await perform(page, '/api/login', () => page.locator('#login-other').click(), 401);
    assert.equal(deleted.settings.hints, undefined);
    await page.getByText(deleted.response.error).waitFor();
    await save(page, '04-삭제한-패스키-거절');

    t.diagnostic(json({
        origin, guest, loggedOut, crossAB, crossBA, lastKey, replay, staleSignature,
        registrationChallenges: [cancelled.options.challenge, first.challenge, second.challenge],
        registrationRequestFields: { body: Object.keys(first.request), credential: Object.keys(first.request.credential),
            response: Object.keys(first.request.credential.response) },
        registrationResponse: first.response, storedPublicKey: evidenceKey?.public_key,
        loginChallenges: [failed.challenge, ok.challenge],
        loginSignatures: { valid: ok.response, changed: failed.response, retained: afterDelete.response, deleted: deleted.response },
        ownerReads: { a: mineA.notes.length, b: mineB.notes.length, aQueryForB: forced.notes.length },
    }));
});
