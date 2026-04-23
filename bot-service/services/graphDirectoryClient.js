const { ClientSecretCredential } = require('@azure/identity');

/**
 * Application-only Microsoft Graph calls for directory lookup (User.Read.All).
 * Same app registration as the bot (MicrosoftAppId / MicrosoftAppPassword) is typical.
 */

function getClientSecretCredential(tenantId) {
    const tid = String(tenantId || '').trim();
    const clientId = String(process.env.MicrosoftAppId || '').trim();
    const clientSecret = String(process.env.MicrosoftAppPassword || '').trim();
    if (!tid || !clientId || !clientSecret) {
        return null;
    }
    return new ClientSecretCredential(tid, clientId, clientSecret);
}

async function getAppOnlyToken(tenantId) {
    const cred = getClientSecretCredential(tenantId);
    if (!cred) {
        return null;
    }
    try {
        const tr = await cred.getToken('https://graph.microsoft.com/.default');
        return tr ? tr.token : null;
    } catch (err) {
        console.warn('Graph directory token failed:', err.message || err);
        return null;
    }
}

function odataEscapeSingleQuotes(s) {
    return String(s).replace(/'/g, "''");
}

/**
 * Resolve work/school user id (object id) from mail or UPN using application permissions.
 */
async function resolveUserIdByEmail(tenantId, email) {
    const token = await getAppOnlyToken(tenantId);
    if (!token) {
        return null;
    }
    const safe = encodeURIComponent(String(email).trim());
    let res = await fetch(`https://graph.microsoft.com/v1.0/users/${ safe }?$select=id`, {
        headers: { Authorization: `Bearer ${ token }` }
    });
    if (res.ok) {
        const j = await res.json();
        return j.id || null;
    }
    const filter = `mail eq '${ odataEscapeSingleQuotes(email) }' or userPrincipalName eq '${ odataEscapeSingleQuotes(email) }'`;
    res = await fetch(
        `https://graph.microsoft.com/v1.0/users?$filter=${ encodeURIComponent(filter) }&$select=id&$top=1`,
        { headers: { Authorization: `Bearer ${ token }` } }
    );
    if (!res.ok) {
        return null;
    }
    const list = await res.json();
    const first = list.value && list.value[0];
    return first ? first.id : null;
}

/**
 * Load mail and UPN for indexing after a user message (optional).
 */
async function getUserMailAndUpn(tenantId, aadObjectId) {
    const token = await getAppOnlyToken(tenantId);
    if (!token) {
        return null;
    }
    const res = await fetch(
        `https://graph.microsoft.com/v1.0/users/${ encodeURIComponent(aadObjectId) }?$select=mail,userPrincipalName`,
        { headers: { Authorization: `Bearer ${ token }` } }
    );
    if (!res.ok) {
        return null;
    }
    return res.json();
}

module.exports = {
    getAppOnlyToken,
    resolveUserIdByEmail,
    getUserMailAndUpn
};
