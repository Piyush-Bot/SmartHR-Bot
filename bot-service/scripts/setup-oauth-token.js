const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { google } = require('googleapis');

const CREDENTIALS_PATH = path.join(__dirname, '..', 'credentials.json');
const TOKEN_PATH = path.join(__dirname, 'token.json');
const SCOPES = ['https://www.googleapis.com/auth/calendar'];

function askQuestion(promptText) {
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });

    return new Promise((resolve) => {
        rl.question(promptText, (answer) => {
            rl.close();
            resolve(answer.trim());
        });
    });
}

async function main() {
    if (!fs.existsSync(CREDENTIALS_PATH)) {
        throw new Error('credentials.json not found.');
    }

    const raw = fs.readFileSync(CREDENTIALS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    const config = parsed.installed || parsed.web;

    if (!config) {
        throw new Error('credentials.json must be OAuth client format (installed/web).');
    }

    const oauth2Client = new google.auth.OAuth2(
        config.client_id,
        config.client_secret,
        config.redirect_uris[0]
    );

    const authUrl = oauth2Client.generateAuthUrl({
        access_type: 'offline',
        scope: SCOPES,
        prompt: 'consent'
    });

    console.log('\nOpen this URL in browser and grant access:\n');
    console.log(authUrl);

    const code = await askQuestion('\nPaste the code from browser here: ');
    const tokenResponse = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokenResponse.tokens);
    fs.writeFileSync(TOKEN_PATH, JSON.stringify(tokenResponse.tokens, null, 2));
    console.log('\nOAuth token saved to scripts/token.json');
}

main().catch((error) => {
    console.error('OAuth setup failed:', error.message);
    process.exit(1);
});
