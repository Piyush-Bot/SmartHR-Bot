const { TurnContext, MessageFactory } = require('botbuilder');
const store = require('./conversationReferenceStore');
const graphDirectory = require('./graphDirectoryClient');

let adapterInstance = null;
let botAppId = '';

function initProactiveMessaging(adapter, appId) {
    adapterInstance = adapter;
    botAppId = String(appId || '').trim();
}

function assertReady() {
    if (!adapterInstance || !botAppId) {
        throw new Error(
            'Proactive messaging not initialized. Set MicrosoftAppId and MicrosoftAppPassword in .env.'
        );
    }
}

function tenantFromContext(context) {
    const fromActivity =
        context.activity.channelData && context.activity.channelData.tenant
            ? context.activity.channelData.tenant.id
            : null;
    return (
        fromActivity ||
        String(process.env.MicrosoftAppTenantId || '').trim() ||
        String(process.env.DEFAULT_GRAPH_TENANT_ID || '').trim() ||
        ''
    );
}

/**
 * Call on each inbound message so we can send proactive DMs later (Bot Framework, not Graph chat).
 */
async function saveConversationFromContext(context) {
    const aadObjectId = context.activity.from && context.activity.from.aadObjectId;
    if (!aadObjectId) {
        return;
    }
    const tenantId = tenantFromContext(context);
    const ref = TurnContext.getConversationReference(context.activity);
    store.putUser(
        aadObjectId,
        { conversationReference: ref, tenantId },
        []
    );

    setImmediate(async () => {
        try {
            if (!tenantId) {
                return;
            }
            const profile = await graphDirectory.getUserMailAndUpn(tenantId, aadObjectId);
            if (!profile) {
                return;
            }
            const emails = [profile.mail, profile.userPrincipalName].filter(Boolean);
            store.reindexEmailsForUser(aadObjectId, emails);
        } catch (err) {
            console.warn('Proactive: could not enrich user directory fields:', err.message || err);
        }
    });
}

async function resolveTenantForEmailLookup() {
    const t =
        String(process.env.MicrosoftAppTenantId || '').trim() ||
        String(process.env.DEFAULT_GRAPH_TENANT_ID || '').trim();
    return t || null;
}

async function findStoredEntryForEmail(email) {
    const entry = store.getByEmail(email);
    if (entry) {
        return entry;
    }
    const tenantId = await resolveTenantForEmailLookup();
    if (!tenantId) {
        return null;
    }
    const userId = await graphDirectory.resolveUserIdByEmail(tenantId, email);
    if (!userId) {
        return null;
    }
    return store.getByAad(userId);
}

async function sendProactiveMessage(entry, text) {
    assertReady();
    const ref = entry && entry.conversationReference;
    if (!ref || !ref.conversation) {
        throw new Error('Invalid stored conversation reference.');
    }
    await adapterInstance.continueConversationAsync(botAppId, ref, async (ctx) => {
        await ctx.sendActivity(MessageFactory.text(text, text));
    });
}

/**
 * @param {string} email
 * @param {string} messageText full message body (notificationTools may already prefix task text)
 */
async function sendToUserByEmail(email, messageText) {
    const entry = await findStoredEntryForEmail(email);
    if (!entry) {
        throw new Error(
            `No Teams 1:1 bot conversation for ${ email }. The user must open the bot in Teams personal chat and send any message once. ` +
                'Optional: grant this app Application permission User.Read.All (admin consent) so email can be matched to that conversation.'
        );
    }
    await sendProactiveMessage(entry, messageText);
    return 'Message sent to user (proactive bot)';
}

async function sendToUsersByEmails(emails, messageText) {
    const unique = [...new Set(emails.map((e) => String(e).trim()).filter(Boolean))];
    const errors = [];
    for (const e of unique) {
        try {
            await sendToUserByEmail(e, messageText);
        } catch (err) {
            errors.push(`${ e }: ${ err.message || err }`);
        }
    }
    if (errors.length === unique.length) {
        throw new Error(errors.join('; '));
    }
    if (errors.length) {
        return `Proactive messages sent with some failures — ${ errors.join('; ') }`;
    }
    return 'Message sent to group (proactive bot, separate DMs)';
}

module.exports = {
    initProactiveMessaging,
    saveConversationFromContext,
    sendToUserByEmail,
    sendToUsersByEmails
};
