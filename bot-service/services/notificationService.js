const { Client } = require("@microsoft/microsoft-graph-client");
require("isomorphic-fetch");

function assertDelegatedAccessToken(accessToken) {
    const parts = accessToken.split(".");
    if (parts.length < 2) {
        return;
    }
    let b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const pad = b64.length % 4;
    if (pad) {
        b64 += "=".repeat(4 - pad);
    }
    let payload;
    try {
        payload = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
    } catch {
        return;
    }
    if (payload.idtyp === "app") {
        throw new Error(
            "GRAPH_TOKEN is an application token (client credentials). Teams DMs need a delegated user token: run npm run setup:graph, put the printed GRAPH_TOKEN in .env, restart npm start."
        );
    }
}

function getGraphAccessToken() {
    const raw = process.env.GRAPH_TOKEN;
    if (!raw || !String(raw).trim()) {
        throw new Error(
            "GRAPH_TOKEN is missing or empty. Add a Microsoft Graph access token to .env (Azure AD app with Teams/Graph permissions)."
        );
    }
    const token = String(raw).trim().replace(/^Bearer\s+/i, "");
    assertDelegatedAccessToken(token);
    return token;
}

const client = Client.init({
    authProvider: (done) => {
        try {
            done(null, getGraphAccessToken());
        } catch (err) {
            done(err, null);
        }
    }
});

function userODataBind(upnOrId) {
    const safe = String(upnOrId).replace(/'/g, "''");
    return `https://graph.microsoft.com/v1.0/users('${safe}')`;
}

/**
 * Teams 1:1 chats must list two users: you (sender) and the other person.
 * Set GRAPH_SENDER_EMAIL to your work UPN (e.g. piyush@bellwether.org.in) — same account as GRAPH_TOKEN.
 * In chat you only pass the other person's email (assign task to them@...).
 */
async function resolveChatInitiatorUpn() {
    const fromEnv =
        process.env.GRAPH_SENDER_EMAIL ||
        process.env.GRAPH_INITIATOR_EMAIL ||
        process.env.GRAPH_ME_EMAIL;
    if (fromEnv && String(fromEnv).trim()) {
        return String(fromEnv).trim();
    }
    try {
        const me = await client.api("/me").select("id,userPrincipalName").get();
        return me.userPrincipalName || me.id;
    } catch {
        throw new Error(
            "Set GRAPH_SENDER_EMAIL in .env to your UPN (same account as GRAPH_TOKEN), or use a delegated token so /me works."
        );
    }
}

// 1️⃣ Send message to user
async function sendUserMessage(email, message) {
    const initiator = await resolveChatInitiatorUpn();
    const recipient = String(email).trim();

    if (initiator.toLowerCase() === recipient.toLowerCase()) {
        throw new Error("Recipient must be a different user than the chat initiator (token user).");
    }

    const chat = await client.api('/chats').post({
        chatType: "oneOnOne",
        members: [
            {
                "@odata.type": "#microsoft.graph.aadUserConversationMember",
                roles: ["owner"],
                "user@odata.bind": userODataBind(initiator)
            },
            {
                "@odata.type": "#microsoft.graph.aadUserConversationMember",
                roles: ["owner"],
                "user@odata.bind": userODataBind(recipient)
            }
        ]
    });

    await client.api(`/chats/${chat.id}/messages`).post({
        body: { content: message }
    });

    return "Message sent to user";
}

// 2️⃣ Send message to group
async function sendGroupMessage(emails, message) {
    const initiator = await resolveChatInitiatorUpn();
    const seen = new Set();
    const addrs = [];
    for (const raw of [initiator, ...emails.map((e) => String(e).trim())]) {
        if (!raw) {
            continue;
        }
        const k = raw.toLowerCase();
        if (!seen.has(k)) {
            seen.add(k);
            addrs.push(raw);
        }
    }

    const members = addrs.map((email) => ({
        "@odata.type": "#microsoft.graph.aadUserConversationMember",
        roles: ["owner"],
        "user@odata.bind": userODataBind(email)
    }));

    const chat = await client.api('/chats').post({
        chatType: "group",
        members
    });

    await client.api(`/chats/${chat.id}/messages`).post({
        body: { content: message }
    });

    return "Message sent to group";
}

// 3️⃣ Send message to channel
async function sendChannelMessage(teamId, channelId, message) {

    await client.api(`/teams/${teamId}/channels/${channelId}/messages`).post({
        body: {
            content: message
        }
    });

    return "Message sent to channel";
}

module.exports = {
    sendUserMessage,
    sendGroupMessage,
    sendChannelMessage,
    getGraphAccessToken
};