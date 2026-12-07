const $ = (id) => document.getElementById(id);
const status = $('status');
const guest = $('guest');
const member = $('member');
const cancel = $('cancel');
const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'long' });
const rememberedKeys = 't08-device-passkeys';
const platformUnavailable = '이 브라우저에서 기기 PIN·지문을 사용할 수 없습니다. Windows에서는 설정 → 계정 → 로그인 옵션에서 Windows Hello PIN을 설정한 뒤 일반 Edge나 Chrome에서 다시 열거나, 휴대폰에서 페이지를 여세요.';
let busy = false;

function deviceKeys() {
    try {
        const ids = JSON.parse(localStorage.getItem(rememberedKeys) ?? '[]');
        return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string').slice(0, 8) : [];
    } catch {
        return [];
    }
}

function storeDeviceKeys(ids) {
    try {
        localStorage.setItem(rememberedKeys, JSON.stringify(ids.slice(0, 8)));
    } catch {
        // Browsers that disable storage can still use the unrestricted passkey picker.
    }
}

async function api(path, method = 'GET', body) {
    const response = await fetch(`/api${path}`, {
        method, cache: 'no-store',
        ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const data = await response.json();
    if (!response.ok) {
        const error = new Error(data.error);
        error.status = response.status;
        throw error;
    }
    return data;
}

function renderNotes(notes) {
    $('notes').replaceChildren(...notes.map(({ title, body }) => {
        const card = document.createElement('article');
        const heading = document.createElement('h3');
        const paragraph = document.createElement('p');
        heading.textContent = title;
        paragraph.textContent = body;
        card.append(heading, paragraph);
        return card;
    }));
}

function renderKeys(passkeys) {
    $('keys').replaceChildren(...passkeys.map(({ id, name, created_at }) => {
        const row = document.createElement('li');
        const text = document.createElement('div');
        const date = document.createElement('time');
        const remove = document.createElement('button');
        const created = new Date(created_at * 1000);
        text.textContent = name;
        date.dateTime = created.toISOString();
        date.textContent = dateFormat.format(created);
        text.append(date);
        remove.type = 'button';
        remove.className = 'secondary';
        remove.textContent = '삭제';
        remove.dataset.last = String(passkeys.length === 1);
        remove.disabled = passkeys.length === 1;
        remove.setAttribute('aria-label', `${name} 패스키 삭제`);
        remove.addEventListener('click', () => {
            if (!confirm(`${name} 패스키를 이 계정에서 삭제할까요?`)) return;
            run(async () => {
                await api(`/passkeys/${encodeURIComponent(id)}`, 'DELETE');
                storeDeviceKeys(deviceKeys().filter((key) => key !== id));
                await refresh('패스키를 삭제했습니다. 세션이 종료됐다면 남은 패스키로 다시 로그인하세요.');
            });
        });
        row.append(text, remove);
        return row;
    }));
}

async function refresh(message) {
    const { user } = await api('/session');
    if (!user) {
        member.hidden = true;
        $('notes').replaceChildren();
        $('keys').replaceChildren();
        $('account').textContent = '';
        guest.hidden = false;
        status.textContent = message ?? '비공개 메모를 보려면 패스키로 로그인하세요.';
        return;
    }
    const [{ notes }, { passkeys }] = await Promise.all([api('/private'), api('/passkeys')]);
    renderNotes(notes);
    renderKeys(passkeys);
    $('account').textContent = user.name;
    guest.hidden = true;
    member.hidden = false;
    status.textContent = message ?? '';
}

async function run(action) {
    if (busy) return;
    busy = true;
    status.textContent = '처리 중입니다.';
    document.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    try {
        await action();
    } catch (error) {
        const cancelled = ['NotAllowedError', 'AbortError', 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY'].includes(error.name)
            || ['NotAllowedError', 'AbortError'].includes(error.cause?.name);
        if (error.status === 401 && !member.hidden) await refresh(error.message).catch(() => {});
        status.textContent = cancelled ? '패스키 요청이 취소되었거나 시간 안에 완료되지 않았습니다.' : error.message;
    } finally {
        busy = false;
        document.querySelectorAll('button').forEach((button) => { button.disabled = button.dataset.last === 'true'; });
    }
}

async function ceremony(path, values, registration) {
    if (!window.isSecureContext || !window.SimpleWebAuthnBrowser?.browserSupportsWebAuthn()) {
        throw new Error('패스키를 지원하는 브라우저에서 HTTPS 또는 localhost로 열어 주세요.');
    }
    if (values.method === 'device') {
        const available = await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false);
        if (!available) {
            if (!guest.hidden) $('phone-access').open = true;
            throw new Error(platformUnavailable);
        }
        if (!registration) {
            const credentialIds = deviceKeys();
            if (!credentialIds.length) {
                throw new Error('이 브라우저에서 등록한 기기 패스키를 찾지 못했습니다. 처음이라면 첫 패스키를 등록하고, 이미 다른 곳에 등록했다면 다른 패스키로 로그인하세요.');
            }
            values = { ...values, credentialIds };
        }
    }
    const { flow, options } = await api(`${path}/options`, 'POST', values);
    cancel.hidden = false;
    cancel.disabled = false;
    let credential;
    try {
        credential = registration
            ? await SimpleWebAuthnBrowser.startRegistration({ optionsJSON: options })
            : await SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: options });
    } catch (error) {
        if (error.code === 'ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT'
            || error.code === 'ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT') {
            throw new Error('이 인증기에서 패스키를 사용할 수 없습니다. 기기의 화면 잠금을 설정하거나 다른 기기를 선택해 주세요.');
        }
        throw error;
    } finally {
        cancel.hidden = true;
    }
    await api(`${path}/verify`, 'POST', { flow, credential, passkeyName: values.passkeyName });
    if ((registration && values.method === 'device')
        || (credential.authenticatorAttachment === 'platform' && values.method !== 'phone')) {
        storeDeviceKeys([credential.id, ...deviceKeys().filter((id) => id !== credential.id)]);
    }
}

function register(form, path, message) {
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        const method = event.submitter?.value ?? 'device';
        run(async () => {
            await ceremony(path, { ...Object.fromEntries(new FormData(form)), method }, true);
            form.reset();
            await refresh(message);
        });
    });
}

register($('create'), '/register', '첫 패스키를 등록했습니다.');
register($('add'), '/passkeys', '패스키를 추가했습니다.');
cancel.addEventListener('click', () => SimpleWebAuthnBrowser.WebAuthnAbortService.cancelCeremony());
const login = (method) => run(async () => {
    await ceremony('/login', { method }, false);
    await refresh('로그인했습니다.');
});
$('login').addEventListener('click', () => login('device'));
$('login-phone').addEventListener('click', () => login('phone'));
$('login-other').addEventListener('click', () => login('other'));
$('logout').addEventListener('click', () => run(async () => {
    await api('/logout', 'POST', {});
    await refresh('로그아웃했습니다.');
}));
refresh().catch(() => { status.textContent = '서버에 연결하지 못했습니다. 잠시 후 새로고침해 주세요.'; });
