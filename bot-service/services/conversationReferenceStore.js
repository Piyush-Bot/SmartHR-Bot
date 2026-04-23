const fs = require('fs');
const path = require('path');

const defaultPath = path.join(__dirname, '..', 'data', 'conversationReferences.json');
const storePath = process.env.CONVERSATION_STORE_PATH || defaultPath;

/**
 * @typedef {{ conversationReference: object, tenantId?: string }} StoredUser
 * File shape: { users: Record<string, StoredUser>, emailToAad: Record<string, string> }
 */

function emptyStore() {
    return { users: {}, emailToAad: {} };
}

function loadRaw() {
    try {
        if (!fs.existsSync(storePath)) {
            return emptyStore();
        }
        const raw = JSON.parse(fs.readFileSync(storePath, 'utf8'));
        if (!raw || typeof raw !== 'object') {
            return emptyStore();
        }
        if (!raw.users) {
            raw.users = {};
        }
        if (!raw.emailToAad) {
            raw.emailToAad = {};
        }
        return raw;
    } catch {
        return emptyStore();
    }
}

function persist(data) {
    const dir = path.dirname(storePath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(storePath, JSON.stringify(data, null, 2), 'utf8');
}

function normalizeEmail(email) {
    return String(email).trim().toLowerCase();
}

function putUser(aadObjectId, entry, emailKeys = []) {
    const data = loadRaw();
    data.users[aadObjectId] = entry;
    for (const e of emailKeys) {
        const k = normalizeEmail(e);
        if (k) {
            data.emailToAad[k] = aadObjectId;
        }
    }
    persist(data);
}

function getByAad(aadObjectId) {
    const data = loadRaw();
    return data.users[aadObjectId] || null;
}

function getByEmail(email) {
    const data = loadRaw();
    const k = normalizeEmail(email);
    const aad = data.emailToAad[k];
    if (!aad) {
        return null;
    }
    return data.users[aad] || null;
}

function reindexEmailsForUser(aadObjectId, emails) {
    const data = loadRaw();
    if (!data.users[aadObjectId]) {
        return;
    }
    for (const e of emails) {
        const k = normalizeEmail(e);
        if (k) {
            data.emailToAad[k] = aadObjectId;
        }
    }
    persist(data);
}

module.exports = {
    storePath,
    putUser,
    getByAad,
    getByEmail,
    reindexEmailsForUser,
    normalizeEmail
};
