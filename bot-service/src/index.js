const axios = require('axios');
const path = require('path');

const dotenv = require('dotenv');
// Import required bot configuration.
const ENV_FILE = path.join(__dirname, '..', '.env');
dotenv.config({ path: ENV_FILE });

const restify = require('restify');

// Import required bot services.
// See https://aka.ms/bot-services to learn more about the different parts of a bot.
const {
    CloudAdapter,
    ConfigurationBotFrameworkAuthentication
} = require('botbuilder');

// This bot's main dialog.
const { EchoBot } = require('./bot');
const { startMeetingOrchestrator } = require('../services/meetingOrchestrator');

// Create HTTP server
const server = restify.createServer();
server.use(restify.plugins.bodyParser());

server.listen(process.env.port || process.env.PORT || 3978, () => {
    console.log(`[bot-service] listening on ${server.url}`);
});
// Bot Framework credentials (used when sending activities to channels like Emulator/WebChat)
const botFrameworkAuthConfig = {
    MicrosoftAppId: process.env.MicrosoftAppId,
    MicrosoftAppPassword: process.env.MicrosoftAppPassword,
    MicrosoftAppTenantId: process.env.MicrosoftAppTenantId,
    MicrosoftAppType: process.env.MicrosoftAppType
};

if (!botFrameworkAuthConfig.MicrosoftAppId || !botFrameworkAuthConfig.MicrosoftAppPassword) {
    console.error('Missing MicrosoftAppId/MicrosoftAppPassword. Check your .env file.');
}

const botFrameworkAuthentication = new ConfigurationBotFrameworkAuthentication(botFrameworkAuthConfig);
const adapter = new CloudAdapter(botFrameworkAuthentication);

const { initProactiveMessaging } = require('../services/proactiveMessagingService');
initProactiveMessaging(adapter, process.env.MicrosoftAppId);
startMeetingOrchestrator();

// Catch-all for errors.
const onTurnErrorHandler = async (context, error) => {
    console.error(`\n [onTurnError] unhandled error: ${ error }`);

    // Send a trace activity, which will be displayed in Bot Framework Emulator
    await context.sendTraceActivity(
        'OnTurnError Trace',
        `${ error }`,
        'https://www.botframework.com/schemas/error',
        'TurnError'
    );

    // Send a message to the user
    await context.sendActivity('The bot encountered an error or bug.');
    await context.sendActivity('To continue to run this bot, please fix the bot source code.');
};

// Set the onTurnError for the singleton CloudAdapter.
adapter.onTurnError = onTurnErrorHandler;

// Create the main dialog.
const myBot = new EchoBot();

// Listen for incoming requests.
server.post('/callback', async (req, res) => {
    try {
        const mediaServiceBaseUrl = process.env.MEDIA_SERVICE_BASE_URL || 'http://127.0.0.1:5001';
        const forwardedHeaders = {
            ...req.headers,
            'Content-Type': 'application/json',
            host: '127.0.0.1:5001'
        };
        delete forwardedHeaders['content-length'];
        const response = await axios.post(`${mediaServiceBaseUrl}/callback`, req.body, {
            headers: forwardedHeaders,
            timeout: 30000
        });

        res.send(response.status, response.data);
    } catch (error) {
        const status = error?.response?.status || 502;
        const payload = error?.response?.data || {
            message: `Failed to proxy callback to media-service: ${error.message || String(error)}`
        };
        console.error('Media callback proxy error:', payload);
        res.send(status, payload);
    }
});

server.post('/api/messages', async (req, res) => {
    await adapter.process(req, res, async (context) => {
        await myBot.run(context);
    });
});

// Listen for Upgrade requests for Streaming.
server.on('upgrade', async (req, socket, head) => {
    // Create an adapter scoped to this WebSocket connection to allow storing session data.
    const streamingAdapter = new CloudAdapter(botFrameworkAuthentication);

    // Set onTurnError for the CloudAdapter created for each connection.
    streamingAdapter.onTurnError = onTurnErrorHandler;

    await streamingAdapter.process(req, socket, head, (context) => myBot.run(context));
});

server.on('error', (err) => {
    console.error('Server error:', err);
});

process.on('uncaughtException', (err) => {
    console.error('Uncaught Exception:', err);
});

process.on('unhandledRejection', (reason) => {
    console.error('Unhandled Rejection:', reason);
});
