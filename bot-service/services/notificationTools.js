const axios = require('axios');
const graphNotify = require('./notificationService');
const proactive = require('./proactiveMessagingService');

async function notifyUser(email, task) {
    return proactive.sendToUserByEmail(email, `Task Assigned: ${task}`);
}

async function notifyGroup(emails, task) {
    return proactive.sendToUsersByEmails(emails, `Team Task: ${task}`);
}

/**
 * Channel: Incoming Webhook if TEAMS_CHANNEL_WEBHOOK_URL is set; otherwise Microsoft Graph (delegated GRAPH_TOKEN).
 */
async function notifyChannel(teamId, channelId, task) {
    const text = `Channel Alert: ${task}`;
    const wh = process.env.TEAMS_CHANNEL_WEBHOOK_URL;
    if (wh && String(wh).trim()) {
        await axios.post(
            String(wh).trim(),
            { text },
            { headers: { 'Content-Type': 'application/json' }, timeout: 20000 }
        );
        return 'Message sent to channel (incoming webhook)';
    }
    if (!teamId || !channelId) {
        throw new Error('Set TEAMS_CHANNEL_WEBHOOK_URL or both TEAMS_TEAM_ID and TEAMS_CHANNEL_ID.');
    }
    return graphNotify.sendChannelMessage(teamId, channelId, text);
}

module.exports = {
    notifyUser,
    notifyGroup,
    notifyChannel
};
