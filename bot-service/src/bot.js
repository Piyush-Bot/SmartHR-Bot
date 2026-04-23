const { ActivityHandler, MessageFactory } = require('botbuilder');
const { myAgent } = require('./agent');
const { saveConversationFromContext } = require('../services/proactiveMessagingService');

class EchoBot extends ActivityHandler {
    constructor() {
        super();
        this.processedActivityIds = new Map();
        this.dedupTtlMs = 5 * 60 * 1000; // keep IDs for 5 minutes

        // Message handler
        this.onMessage(async (context, next) => {
            const activityId = context.activity.id;
            const now = Date.now();
            console.log(`[bot] message received: "${context.activity.text}"`);

            // Cleanup old activity IDs to avoid unbounded memory growth.
            for (const [id, timestamp] of this.processedActivityIds.entries()) {
                if (now - timestamp > this.dedupTtlMs) {
                    this.processedActivityIds.delete(id);
                }
            }

            if (activityId && this.processedActivityIds.has(activityId)) {
                await next();
                return;
            }

            if (activityId) {
                this.processedActivityIds.set(activityId, now);
            }

            await saveConversationFromContext(context);

            const userText = context.activity.text;

            const response = await myAgent(userText);

            await context.sendActivity(MessageFactory.text(response, response));

            await next();
        });

        // Welcome message when user joins
        this.onMembersAdded(async (context, next) => {
            const membersAdded = context.activity.membersAdded;
            const welcomeText = 'Hello! I\'m your AI assistant 🤖';

            for (let cnt = 0; cnt < membersAdded.length; cnt++) {
                if (membersAdded[cnt].id !== context.activity.recipient.id) {
                    await context.sendActivity(
                        MessageFactory.text(welcomeText, welcomeText)
                    );
                }
            }

            await next();
        });
    }
}

module.exports.EchoBot = EchoBot;
