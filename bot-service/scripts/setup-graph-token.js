/**
 * Obtain a delegated (user) Microsoft Graph access token via device code sign-in.
 * Notifications use Microsoft Graph — app-only (client secret) tokens cannot send normal Teams chat messages.
 *
 * Azure Portal (same app as MicrosoftAppId):
 *   Authentication → Allow public client flows → Yes
 *   API permissions → Microsoft Graph → Delegated (match scopes below exactly):
 *     User.Read, User.Read.All, Chat.Create, Chat.ReadWrite (and/or ChatMessage.Send)
 *   Do NOT request scopes that are not listed on the app — that triggers "Need admin approval".
 *   For Teams channel posts via Graph, add delegated ChannelMessage.Send separately, then
 *   set GRAPH_DEVICE_CODE_EXTRA_SCOPES=https://graph.microsoft.com/ChannelMessage.Send
 *   Grant admin consent for the tenant after adding permissions.
 *
 * Run: npm run setup:graph
 * Paste GRAPH_TOKEN into .env and restart the bot.
 * Tokens expire (~1h); run this script again or implement MSAL token refresh for production.
 */

const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { DeviceCodeCredential } = require('@azure/identity');

async function main() {
    const tenantId = process.env.MicrosoftAppTenantId;
    const clientId = process.env.MicrosoftAppId;

    if (!tenantId || !clientId) {
        console.error('Missing MicrosoftAppTenantId or MicrosoftAppId in .env.');
        process.exit(1);
    }

    const credential = new DeviceCodeCredential({
        tenantId,
        clientId,
        userPromptCallback: (info) => {
            console.log(info.message);
        }
    });

    const baseScopes = [
        'https://graph.microsoft.com/User.Read',
        'https://graph.microsoft.com/User.Read.All',
        'https://graph.microsoft.com/Chat.Create',
        'https://graph.microsoft.com/Chat.ReadWrite'
    ];

    const extra = process.env.GRAPH_DEVICE_CODE_EXTRA_SCOPES;
    const scopes = extra
        ? baseScopes.concat(
            String(extra)
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
        )
        : baseScopes;

    const token = await credential.getToken(scopes);

    console.log('\n--- Add or update in .env (token expires in about an hour) ---\n');
    console.log(`GRAPH_TOKEN=${token.token}`);
    console.log('\n# Channel via Graph: add delegated ChannelMessage.Send in Azure, grant admin consent, then:');
    console.log('# GRAPH_DEVICE_CODE_EXTRA_SCOPES=https://graph.microsoft.com/ChannelMessage.Send');
    console.log('# GRAPH_SENDER_EMAIL optional (/me is used if omitted)\n');
}

main().catch((err) => {
    const msg = err.message || String(err);
    console.error(msg);
    if (/invalid_client/i.test(msg)) {
        console.error(`
invalid_client after browser success usually means Azure rejected the token request for this client:

1) Microsoft Entra ID → App registrations → your app (same Application (client) ID as MicrosoftAppId in .env)
   → Authentication → Advanced settings → Allow public client flows → Yes → Save

2) Confirm .env MicrosoftAppId is the app's Application (client) ID (GUID), not a secret or wrong app.

3) Single-tenant: MicrosoftAppTenantId must be that app's Directory (tenant) ID.

Then run: npm run setup:graph again
`);
    }
    process.exit(1);
});
