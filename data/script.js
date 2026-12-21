let statusInterval, rfidInterval;
let currentEditMode = "";
let token = "";            // session token issued by the lock after login
let offlineCount = 0;
let statusBusy = false, logsBusy = false, logsLoaded = false, doorBusy = false;
let lastFocus = null, confirmResolve = null;

const $ = id => document.getElementById(id);
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const VIEW_TITLES = { home: "Home", settings: "Settings", logs: "Access logs" };
const OVERLAYS = ['confirm-overlay', 'modal-overlay', 'menu-overlay'];

/* ================= helpers ================= */
function toast(msg, type = "ok") {
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = msg;
    $('toasts').appendChild(el);
    setTimeout(() => el.remove(), 3500);
}

function setBusy(btn, on) {
    btn.disabled = on;
    btn.classList.toggle('loading', on);
    btn.setAttribute('aria-busy', on ? 'true' : 'false');
}

function setInvalid(inputId, msg) {
    const input = $(inputId);
    const field = input.closest('.field');
    field.classList.toggle('invalid', !!msg);
    field.querySelector('.field-error').textContent = msg || '';
    input.setAttribute('aria-invalid', msg ? 'true' : 'false');
}

function showFormError(el, msg) {
    el.textContent = msg || '';
    el.classList.toggle('hidden', !msg);
}

// Every request after login goes through here so the token is always attached.
function api(path, params = {}, method = "GET") {
    const body = new URLSearchParams(params);
    body.set("t", token);
    const opts = { method };
    let url = path;
    if (method === "GET") url += "?" + body.toString();
    else opts.body = body;
    return fetch(url, opts).then(res => {
        if (res.status === 401) {
            endSession();
            toast("Session expired. Please log in again.", "err");
            throw new Error("Unauthorized");
        }
        return res;
    });
}

/* ================= overlays (menu, dialogs) ================= */
function openOverlay(overlay, focusEl) {
    lastFocus = document.activeElement;
    overlay.classList.remove('hidden');
    document.body.classList.add('no-scroll');
    setTimeout(() => (focusEl || overlay.querySelector('input:not(.hidden), button')).focus(), 30);
}

function closeOverlay(overlay) {
    overlay.classList.add('hidden');
    if (!OVERLAYS.some(id => !$(id).classList.contains('hidden'))) document.body.classList.remove('no-scroll');
    if (lastFocus && document.contains(lastFocus) && lastFocus.getClientRects().length) lastFocus.focus();
}

function openMenu() {
    $('menu-btn').setAttribute('aria-expanded', 'true');
    openOverlay($('menu-overlay'), $('menu').querySelector('[aria-current="page"]') || $('menu-close'));
}

function closeMenu() {
    $('menu-btn').setAttribute('aria-expanded', 'false');
    closeOverlay($('menu-overlay'));
}

// Resolves true on confirm, false on cancel / Esc / backdrop click.
function confirmDialog({ title, message, ok = "Confirm", tone = "primary" }) {
    $('confirm-title').textContent = title;
    $('confirm-msg').textContent = message;
    const okBtn = $('confirm-ok');
    okBtn.textContent = ok;
    okBtn.className = 'btn ' + tone;
    openOverlay($('confirm-overlay'), $('confirm-cancel'));   // safest default: Cancel
    return new Promise(resolve => { confirmResolve = resolve; });
}

function resolveConfirm(value) {
    if (!confirmResolve) return;
    const resolve = confirmResolve;
    confirmResolve = null;
    closeOverlay($('confirm-overlay'));
    resolve(value);
}

/* ================= login / logout ================= */
async function attemptLogin(e) {
    e.preventDefault();
    const user = $('username-in').value;
    const pass = $('password-in').value;
    showFormError($('login-msg'), '');
    setInvalid('username-in', user.trim() ? '' : 'Enter your username.');
    setInvalid('password-in', pass ? '' : 'Enter your password.');
    if (!user.trim()) return $('username-in').focus();
    if (!pass) return $('password-in').focus();

    const btn = $('login-btn');
    if (btn.disabled) return;                       // block duplicate submits
    setBusy(btn, true);
    try {
        const res = await fetch('/login', { method: 'POST', body: new URLSearchParams({ u: user, p: pass }) });
        const data = await res.text();
        if (data.startsWith("OK:")) {
            token = data.slice(3);
            $('password-in').value = "";
            setPwVisible($('password-in').parentElement, false);
            $('login-container').classList.add('hidden');
            $('dashboard-container').classList.remove('hidden');
            route();
            poll();
            statusInterval = setInterval(poll, 2500);
        } else {
            showFormError($('login-msg'), "Incorrect username or password.");
            $('password-in').select();
        }
    } catch {
        showFormError($('login-msg'), "Can't reach the lock. Check your Wi-Fi connection.");
    } finally {
        setBusy(btn, false);
    }
}

// Public: asks first.
function logout() {
    confirmDialog({
        title: "Log out?",
        message: "You will need your username and password to sign back in.",
        ok: "Logout", tone: "stop"
    }).then(yes => { if (yes) endSession(); });
}

// Internal: ends the session immediately (also used when the token expires).
function endSession() {
    token = "";
    clearInterval(statusInterval);
    logsLoaded = false;
    resolveConfirm(false);
    if (!$('menu-overlay').classList.contains('hidden')) closeMenu();
    if (!$('modal-overlay').classList.contains('hidden')) closeModal();
    history.replaceState(null, '', location.pathname + location.search);
    $('dashboard-container').classList.add('hidden');
    $('login-container').classList.remove('hidden');
    $('password-in').value = "";
    $('username-in').focus();
}

/* ================= navigation (hash routes: #home, #settings, #logs) ================= */
function showView(name) {
    if (!VIEW_TITLES[name]) name = 'home';
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
    document.querySelectorAll('[data-view]').forEach(a => {
        if (a.dataset.view === name) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
    });
    $('crumbs').classList.toggle('hidden', name === 'home');
    document.title = (name === 'home' ? '' : VIEW_TITLES[name] + ' · ') + 'Smart Lock Pro';
    window.scrollTo({ top: 0 });
    if (name === 'logs') fetchLogs(true);
}

function route() {
    if (!token) return;
    showView(location.hash.slice(1));
}

/* ================= status ================= */
function poll() {
    if (document.hidden || !token) return;
    getStatus();
    fetchLogs();
}

async function toggleDoor() {
    if (doorBusy) return;
    const unlocking = $('hero').dataset.state === 'locked';
    if (unlocking) {
        const yes = await confirmDialog({
            title: "Unlock the door?",
            message: "It unlocks immediately and relocks automatically after a few minutes.",
            ok: "Unlock", tone: "go"
        });
        if (!yes) return;
    }
    const btn = $('action-btn');
    doorBusy = true;
    setBusy(btn, true);
    try {
        const res = await api('/action', { go: 'toggle' });
        if (!res.ok) throw new Error("Request failed");
        await getStatus(true);
        toast(unlocking ? "Door unlocked." : "Door locked.");
    } catch (err) {
        if (err.message !== "Unauthorized") toast("Could not reach the lock.", "err");
    } finally {
        doorBusy = false;
        setBusy(btn, false);
    }
}

async function getStatus(force) {
    if (statusBusy && !force) return;               // never stack requests on a single-core ESP32
    statusBusy = true;
    try {
        const res = await api('/status');
        const data = await res.json();
        offlineCount = 0;
        const locked = data.state === "LOCKED";
        const btn = $('action-btn');

        $('hero').dataset.state = locked ? "locked" : "unlocked";
        $('svg-locked').classList.toggle('hidden', !locked);
        $('svg-unlocked').classList.toggle('hidden', locked);
        $('status-text').textContent = locked ? "LOCKED" : "UNLOCKED";
        $('status-sub').textContent = locked ? "Door is secure." : "Door is open. Relocks soon.";
        btn.textContent = locked ? "Unlock door" : "Lock door";
        btn.classList.toggle('go', locked);
        btn.classList.toggle('stop', !locked);

    } catch (err) {
        if (err.message !== "Unauthorized" && ++offlineCount >= 2) {
            $('status-sub').textContent = "Lost connection to the lock.";
        }
    } finally {
        statusBusy = false;
    }
}

/* ================= logs ================= */
const LOG_RE = /^(\d\d-\d\d|--\/--) (\d\d:\d\d|--:--) (.*)$/;

// "20:30" -> "08:30 PM"; unknown time stays "--:--"
function to12h(t) {
    const m = /^(\d\d):(\d\d)$/.exec(t);
    if (!m) return t;
    const h = +m[1];
    return String(h % 12 || 12).padStart(2, '0') + ':' + m[2] + ' ' + (h < 12 ? 'AM' : 'PM');
}

// "12-21" -> "Dec 21"; unknown date stays "--/--"
function fmtDate(d) {
    const m = /^(\d\d)-(\d\d)$/.exec(d);
    return m && MONTHS[+m[1] - 1] ? MONTHS[+m[1] - 1] + ' ' + (+m[2]) : d;
}

function fillLog(ul, items, failed) {
    ul.replaceChildren();
    if (!items.length) {
        const li = document.createElement('li');
        li.className = 'empty';
        const title = document.createElement('strong');
        const hint = document.createElement('span');
        title.textContent = failed ? "Couldn't load activity" : "No activity yet";
        hint.textContent = failed ? "Check the connection. This retries automatically." : "Unlocks and failed attempts will show up here.";
        li.append(title, hint);
        ul.appendChild(li);
        return;
    }
    items.forEach(line => {
        const m = line.match(LOG_RE);
        const li = document.createElement('li');
        const when = document.createElement('span');
        when.className = 'log-when';
        if (m) {
            const date = document.createElement('span');
            date.className = 'log-date';
            date.textContent = fmtDate(m[1]);
            const time = document.createElement('span');
            time.className = 'log-time';
            time.textContent = to12h(m[2]);
            when.append(time, date);
        }
        const text = document.createElement('span');
        text.className = 'log-text';
        text.textContent = m ? m[3] : line;
        li.append(when, text);
        ul.appendChild(li);
    });
}

async function fetchLogs(force) {
    if (logsBusy && !force) return true;
    logsBusy = true;
    try {
        const res = await api('/getLogs');
        const data = await res.json();
        const items = data.logs.filter(l => l && l !== "-").reverse();   // firmware: oldest first
        fillLog($('log-list'), items);
        fillLog($('recent-list'), items);   // phones show the latest 3 via CSS
        logsLoaded = true;
        return true;
    } catch (err) {
        if (!logsLoaded && err.message !== "Unauthorized") {
            fillLog($('log-list'), [], true);
            fillLog($('recent-list'), [], true);
        }
        return false;
    } finally {
        logsBusy = false;
    }
}

/* ================= edit dialog ================= */
const MODES = {
    pin:   { title: "Change keypad PIN", desc: "Choose a new PIN for the door keypad.", fields: ['f-new-pin', 'f-confirm-pin'], done: "PIN updated." },
    pass:  { title: "Change web password", desc: "You use this password to sign in here.", fields: ['f-new-pass', 'f-confirm-pass'], done: "Password updated." },
    phone: { title: "SMS alert number", desc: "Alerts go here after 5 failed attempts.", fields: ['f-input'], done: "Alert number updated." }
};

function setPwVisible(pw, show) {
    const input = pw.querySelector('input');
    const btn = pw.querySelector('.pw-toggle');
    const what = btn.dataset.what || 'password';
    input.type = show ? 'text' : 'password';
    btn.setAttribute('aria-pressed', show ? 'true' : 'false');
    btn.setAttribute('aria-label', (show ? 'Hide ' : 'Show ') + what);
    btn.querySelector('use').setAttribute('href', show ? '#i-eye-off' : '#i-eye');
}

function resetModal() {
    document.querySelectorAll('#modal-form .field').forEach(f => {
        f.classList.add('hidden');
        const input = f.querySelector('input');
        input.value = ""; input.readOnly = false;
        setInvalid(input.id, '');
    });
    document.querySelectorAll('#modal-form .pw').forEach(pw => setPwVisible(pw, false));
    const input = $('modal-input');
    input.type = "text"; input.inputMode = "text"; input.removeAttribute('maxlength'); input.placeholder = "";
    showFormError($('modal-error'), '');
    $('scan-anim').classList.add('hidden');
    const save = $('modal-save-btn');
    save.textContent = "Save"; setBusy(save, false);
}

function openModal(mode) {
    currentEditMode = mode;
    const cfg = MODES[mode];
    resetModal();
    $('modal-title').textContent = cfg.title;
    $('modal-desc').textContent = cfg.desc;
    cfg.fields.forEach(id => $(id).classList.remove('hidden'));

    if (mode === 'phone') {
        $('lbl-input').textContent = "Mobile number (11 digits)";
        const input = $('modal-input');
        input.type = "tel"; input.inputMode = "numeric"; input.maxLength = 11; input.placeholder = "09xxxxxxxxx";
    }
    openOverlay($('modal-overlay'), $(cfg.fields[0]).querySelector('input'));
}

function closeModal() {
    if (rfidInterval) clearInterval(rfidInterval);
    closeOverlay($('modal-overlay'));
    resetModal();
}

function saveModalValue() {
    const save = $('modal-save-btn');
    if (save.disabled) return;
    showFormError($('modal-error'), '');
    document.querySelectorAll('#modal-form input').forEach(i => setInvalid(i.id, ''));

    let request;
    if (currentEditMode === 'pin') {
        const pin = $('modal-new-pin').value;
        if (!/^\d{4,8}$/.test(pin)) { setInvalid('modal-new-pin', "PIN must be 4-8 digits."); return $('modal-new-pin').focus(); }
        if (pin !== $('modal-confirm-pin').value) { setInvalid('modal-confirm-pin', "PINs do not match."); return $('modal-confirm-pin').focus(); }
        request = api('/settings', { newPin: pin }, 'POST');
    } else if (currentEditMode === 'pass') {
        const pass = $('modal-new-pass').value;
        if (!pass) { setInvalid('modal-new-pass', "Password cannot be empty."); return $('modal-new-pass').focus(); }
        if (pass !== $('modal-confirm-pass').value) { setInvalid('modal-confirm-pass', "Passwords do not match."); return $('modal-confirm-pass').focus(); }
        request = api('/updateWeb', { p: pass }, 'POST');
    } else if (currentEditMode === 'phone') {
        const num = $('modal-input').value;
        if (!/^\d{11}$/.test(num)) { setInvalid('modal-input', "Enter the full 11-digit number."); return $('modal-input').focus(); }
        request = api('/savePhone', { num });
    } else if (currentEditMode === 'rfid') {
        request = api('/saveRFID', { uid: $('modal-input').value });
    } else {
        return;
    }

    const done = currentEditMode === 'rfid' ? "Card saved." : MODES[currentEditMode].done;
    setBusy(save, true);
    request.then(res => res.text().then(msg => ({ ok: res.ok, msg })))
        .then(({ ok, msg }) => {
            if (!ok) return showFormError($('modal-error'), msg || "Update failed. Please try again.");
            closeModal();
            toast(done);
            fetchLogs(true);
        })
        .catch(err => { if (err.message !== "Unauthorized") showFormError($('modal-error'), "Could not reach the lock. Please try again."); })
        .finally(() => setBusy(save, false));
}

/* ================= RFID registration ================= */
function openRFIDScanner() {
    currentEditMode = "scan";
    resetModal();
    $('modal-title').textContent = "Register card";
    $('modal-desc').textContent = "Hold the new card on the lock's reader. It replaces the current master card.";
    $('scan-anim').classList.remove('hidden');
    const save = $('modal-save-btn');
    save.textContent = "Waiting for card..."; save.disabled = true;
    openOverlay($('modal-overlay'), $('modal-form').querySelector('.btn.ghost'));

    if (rfidInterval) clearInterval(rfidInterval);
    api('/startScan').then(() => {
        rfidInterval = setInterval(checkRFID, 1000);
    }).catch(err => {
        if (err.message === "Unauthorized") return;
        closeModal();
        toast("Could not start scanning.", "err");
    });
}

function checkRFID() {
    api('/checkScan').then(res => res.json()).then(data => {
        if (data.uid && data.uid.length > 0) {
            clearInterval(rfidInterval);
            currentEditMode = "rfid";
            $('scan-anim').classList.add('hidden');
            $('modal-desc').textContent = "Card detected. Save it as the new master card?";
            $('lbl-input').textContent = "Card UID";
            $('f-input').classList.remove('hidden');
            const input = $('modal-input');
            input.value = data.uid; input.readOnly = true;
            const save = $('modal-save-btn');
            save.textContent = "Save card"; save.disabled = false;
            save.focus();
        }
    }).catch(() => {});
}

/* ================= wiring ================= */
$('login-form').addEventListener('submit', attemptLogin);
$('modal-form').addEventListener('submit', e => { e.preventDefault(); saveModalValue(); });
$('confirm-ok').addEventListener('click', () => resolveConfirm(true));
$('confirm-cancel').addEventListener('click', () => resolveConfirm(false));
$('confirm-overlay').addEventListener('click', e => { if (e.target.id === 'confirm-overlay') resolveConfirm(false); });
$('modal-overlay').addEventListener('click', e => { if (e.target.id === 'modal-overlay') closeModal(); });

// hamburger menu
$('menu-btn').addEventListener('click', openMenu);
$('menu-close').addEventListener('click', closeMenu);
$('menu-overlay').addEventListener('click', e => {
    if (e.target.id === 'menu-overlay' || e.target.closest('a[href^="#"]')) closeMenu();
});
$('menu-logout').addEventListener('click', () => { closeMenu(); logout(); });

$('nav-logout').addEventListener('click', logout);
window.matchMedia('(min-width: 768px)').addEventListener('change', e => {
    if (e.matches && !$('menu-overlay').classList.contains('hidden')) closeMenu();
});

window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

// one visibility toggle per password field (login, new password, PIN)
document.addEventListener('click', e => {
    const btn = e.target.closest('.pw-toggle');
    if (!btn) return;
    const pw = btn.closest('.pw');
    setPwVisible(pw, pw.querySelector('input').type === 'password');
});

// clear a field's error as soon as the user edits it
document.addEventListener('input', e => {
    if (e.target.closest('.field.invalid')) setInvalid(e.target.id, '');
});

// digits only for PIN and phone fields
['modal-new-pin', 'modal-confirm-pin'].forEach(id => {
    $(id).addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 8); });
});
$('modal-input').addEventListener('input', e => {
    if (currentEditMode === 'phone') e.target.value = e.target.value.replace(/\D/g, '').slice(0, 11);
});

// Esc closes the top overlay; Tab stays inside it
document.addEventListener('keydown', e => {
    const open = OVERLAYS.map($).find(o => !o.classList.contains('hidden'));
    if (!open) return;
    if (e.key === 'Escape') {
        if (open.id === 'confirm-overlay') resolveConfirm(false);
        else if (open.id === 'menu-overlay') closeMenu();
        else closeModal();
        return;
    }
    if (e.key !== 'Tab') return;
    const items = [...open.querySelectorAll('button:not([disabled]), input:not([readonly]), a[href]')].filter(el => el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});