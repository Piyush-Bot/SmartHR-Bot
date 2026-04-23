const { google } = require('googleapis');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('@microsoft/microsoft-graph-client');
const { ClientSecretCredential } = require('@azure/identity');
const meetingStore = require('../services/meetingStore');
require('isomorphic-fetch');
const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';

const candidates = [
    {
        id: 1,
        name: 'Pranay',
        email: 'pranay@bellwether.org.in',
        role: 'backend Developer',
        experience: '5 years'
    },
    {
        id: 2,
        name: 'Rajat',
        email: 'rajat@bellwether.org.in',
        role: 'Testing Developer',
        experience: '5 years'
    }
];

function findCandidateByName(name) {
    if (!name) {
        return null;
    }

    const normalized = name.trim().toLowerCase();
    return candidates.find((candidate) => candidate.name.toLowerCase() === normalized) || null;
}

function getGoogleAuth() {
    const credentialsPath = path.join(__dirname, '..', 'credentials.json');
    const tokenPath = path.join(__dirname, '..', 'scripts', 'token.json');

    if (!fs.existsSync(credentialsPath)) {
        return {
            auth: null,
            error: 'Missing credentials.json.'
        };
    }

    const raw = fs.readFileSync(credentialsPath, 'utf8');
    const parsed = JSON.parse(raw);

    // OAuth client credentials path (recommended for auto-inviting attendees).
    if (parsed.installed || parsed.web) {
        if (!fs.existsSync(tokenPath)) {
            return {
                auth: null,
                error:
                    'Missing scripts/token.json for OAuth credentials. Run the OAuth setup script once, then retry.'
            };
        }

        const clientConfig = parsed.installed || parsed.web;
        const { client_id: clientId, client_secret: clientSecret, redirect_uris: redirectUris } = clientConfig;
        const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, redirectUris[0]);
        const tokenRaw = fs.readFileSync(tokenPath, 'utf8');
        oauth2Client.setCredentials(JSON.parse(tokenRaw));

        return {
            auth: oauth2Client,
            error: null,
            authType: 'oauth'
        };
    }

    // Service account fallback.
    if (!parsed.client_email || !parsed.private_key) {
        return { auth: null, error: 'Invalid credentials.json format.', authType: null };
    }

    return {
        auth: new google.auth.GoogleAuth({
            keyFile: credentialsPath,
            scopes: [CALENDAR_SCOPE]
        }),
        error: null,
        authType: 'service_account'
    };
}

function getGraphApplicationClient() {
    const tenantId = process.env.MicrosoftAppTenantId;
    const clientId = process.env.MicrosoftAppId;
    const clientSecret = process.env.MicrosoftAppPassword;
    const schedulerUserId = process.env.GRAPH_SCHEDULER_USER_ID || process.env.GRAPH_SENDER_EMAIL;

    if (!tenantId || !clientId || !clientSecret) {
        return {
            client: null,
            userId: null,
            error: 'Missing Microsoft app credentials in .env (MicrosoftAppTenantId, MicrosoftAppId, MicrosoftAppPassword).'
        };
    }

    if (!schedulerUserId || !String(schedulerUserId).trim()) {
        return {
            client: null,
            userId: null,
            error: 'Missing GRAPH_SCHEDULER_USER_ID (or GRAPH_SENDER_EMAIL) for app-only scheduling mailbox.'
        };
    }

    const credential = new ClientSecretCredential(tenantId, clientId, clientSecret);
    return {
        client: Client.init({
            authProvider: async (done) => {
                try {
                    const token = await credential.getToken('https://graph.microsoft.com/.default');
                    done(null, token && token.token ? token.token : null);
                } catch (err) {
                    done(err, null);
                }
            }
        }),
        userId: String(schedulerUserId).trim(),
        error: null
    };
}

function buildGraphAttendees(candidateEmail, interviewerEmail) {
    const attendees = [];

    if (candidateEmail) {
        attendees.push({
            emailAddress: { address: candidateEmail },
            type: 'required'
        });
    }

    if (interviewerEmail) {
        attendees.push({
            emailAddress: { address: interviewerEmail },
            type: 'required'
        });
    }

    return attendees;
}

async function scheduleInterviewInTeams(name, time, options = {}) {
    const { client, userId, error } = getGraphApplicationClient();
    if (error) {
        return { ok: false, message: error };
    }

    const durationMinutes = options.durationMinutes || 60;
    const timezone = options.timezone || 'Asia/Kolkata';
    const interviewerEmail = options.interviewerEmail || null;
    const endTime = new Date(time.getTime() + durationMinutes * 60 * 1000);

    const candidateName = typeof name === 'object' ? name.name : name;
    const candidateEmail = typeof name === 'object' ? name.email : null;
    const attendees = buildGraphAttendees(candidateEmail, interviewerEmail);

    const eventPayload = {
        subject: `Interview with ${candidateName}`,
        body: {
            contentType: 'text',
            content: 'AI scheduled interview (Teams preferred)'
        },
        start: {
            dateTime: time.toISOString(),
            timeZone: timezone
        },
        end: {
            dateTime: endTime.toISOString(),
            timeZone: timezone
        },
        attendees,
        isOnlineMeeting: true,
        onlineMeetingProvider: 'teamsForBusiness'
    };

    try {
        const response = await client.api(`/users/${encodeURIComponent(userId)}/events`).post(eventPayload);
        const teamsJoinUrl = response?.onlineMeeting?.joinUrl || response?.webLink || null;
        return {
            ok: true,
            message: `Interview scheduled in Microsoft Teams successfully. Meeting link: ${teamsJoinUrl || 'created (join URL not returned)'}`,
            provider: 'teams',
            raw: response
        };
    } catch (error) {
        const msg = error?.message || 'Unknown Teams scheduling error.';
        return {
            ok: false,
            message: `Teams scheduling failed: ${msg}`
        };
    }
}

async function scheduleInterviewInGoogle(name, time, options = {}) {
    const { auth, error, authType } = getGoogleAuth();
    if (error) {
        return { ok: false, message: error };
    }

    const authClient = typeof auth.getClient === 'function'
        ? await auth.getClient()
        : auth;
    const calendar = google.calendar({ version: 'v3', auth: authClient });

    const startTime = new Date(time);
    const durationMinutes = options.durationMinutes || 60;
    const timezone = options.timezone || 'Asia/Kolkata';
    const interviewerEmail = options.interviewerEmail || null;
    const endTime = new Date(startTime.getTime() + durationMinutes * 60 * 1000);

    const candidateName = typeof name === 'object' ? name.name : name;
    const candidateEmail = typeof name === 'object' ? name.email : null;
    const attendees = [];
    if (candidateEmail) {
        attendees.push({ email: candidateEmail });
    }
    if (interviewerEmail) {
        attendees.push({ email: interviewerEmail });
    }

    const event = {
        summary: `Interview with ${candidateName}`,
        description: 'AI scheduled interview',
        start: {
            dateTime: startTime.toISOString(),
            timeZone: timezone
        },
        end: {
            dateTime: endTime.toISOString(),
            timeZone: timezone
        },
        attendees,
        conferenceData: {
            createRequest: {
                requestId: `meet-${Date.now()}`
            }
        }
    };

    try {
        const response = await calendar.events.insert({
            calendarId: 'primary',
            resource: event,
            conferenceDataVersion: 1,
            sendUpdates: 'all'
        });

        const meetLink = response.data.hangoutLink || response.data.htmlLink;
        return {
            ok: true,
            message: `Interview scheduled in Google Calendar successfully. Meeting link: ${meetLink}`,
            provider: 'google',
            raw: response.data
        };
    } catch (insertError) {
        const message = insertError.message || '';
        const attendeeRestriction = message.includes('Service accounts cannot invite attendees');

        if (!attendeeRestriction || authType !== 'service_account') {
            return { ok: false, message: `Google scheduling failed: ${message}` };
        }

        const fallbackEvent = { ...event };
        delete fallbackEvent.attendees;

        const fallbackResponse = await calendar.events.insert({
            calendarId: 'primary',
            resource: fallbackEvent,
            conferenceDataVersion: 1,
            sendUpdates: 'none'
        });

        const meetLink = fallbackResponse.data.hangoutLink || fallbackResponse.data.htmlLink;
        return {
            ok: true,
            message: `Interview scheduled in Google Calendar (without attendee invite due to service-account restriction). Meeting link: ${meetLink}`,
            provider: 'google',
            raw: fallbackResponse.data
        };
    }
}

// ==============================
// Schedule Interview (Teams first, Google fallback)
// ==============================
async function scheduleInterview(name, time, options = {}) {
    const result = await scheduleInterviewWithMetadata(name, time, options);
    return result.message;
}

async function scheduleInterviewWithMetadata(name, time, options = {}) {
    try {
        const teamsResult = await scheduleInterviewInTeams(name, time, options);
        if (teamsResult.ok) {
            const durationMinutes = options.durationMinutes || 60;
            const startTime = new Date(time);
            const endTime = new Date(startTime.getTime() + durationMinutes * 60 * 1000);
            const candidateName = typeof name === 'object' ? name.name : name;
            const candidateEmail = typeof name === 'object' ? name.email : null;
            const meetingId = teamsResult?.raw?.id || `local-${crypto.randomUUID()}`;
            const joinUrl = teamsResult?.raw?.onlineMeeting?.joinUrl || teamsResult?.raw?.webLink || null;

            meetingStore.saveMeeting({
                id: meetingId,
                provider: 'teams',
                subject: `Interview with ${candidateName}`,
                candidateName,
                candidateEmail,
                interviewerEmail: options.interviewerEmail || null,
                startTime: startTime.toISOString(),
                endTime: endTime.toISOString(),
                timezone: options.timezone || 'Asia/Kolkata',
                joinUrl,
                autoJoinBot: true,
                organizerId: process.env.GRAPH_SCHEDULER_USER_ID || process.env.GRAPH_SENDER_EMAIL || null,
                tenantId: process.env.MicrosoftAppTenantId || null,
                status: 'scheduled'
            });

            return {
                ok: true,
                provider: 'teams',
                meetingId,
                joinUrl,
                message: `${teamsResult.message} Auto-join bot is enabled for this meeting. Meeting ID: ${meetingId}`
            };
        }

        const googleResult = await scheduleInterviewInGoogle(name, time, options);
        if (googleResult.ok) {
            return {
                ok: true,
                provider: 'google',
                meetingId: googleResult?.raw?.id || null,
                joinUrl: googleResult?.raw?.hangoutLink || googleResult?.raw?.htmlLink || null,
                message: `${googleResult.message} (Teams unavailable, so Google fallback was used.)`
            };
        }

        return {
            ok: false,
            provider: null,
            meetingId: null,
            joinUrl: null,
            message: `Failed to schedule interview. ${teamsResult.message} | ${googleResult.message}`
        };
    } catch (error) {
        console.error('Calendar error:', error.message);
        return {
            ok: false,
            provider: null,
            meetingId: null,
            joinUrl: null,
            message: 'Failed to schedule interview.'
        };
    }
}

// ==============================
// Send Reminder
// ==============================
async function sendReminder(candidate) {
    return `Reminder sent to ${candidate}`;
}

// ==============================
// Record Meeting
// ==============================
async function recordMeeting() {
    return 'Meeting recording started';
}

// ==============================
// Candidate Details
// ==============================
async function getCandidateDetails(name) {
    return `Candidate ${name} has 5 years experience in React`;
}

// ==============================
// Candidate List
// ==============================
async function getCandidateList() {
    const lines = candidates.map((candidate) =>
        `${candidate.id}. ${candidate.name} | ${candidate.role} | ${candidate.experience} | Gmail: ${candidate.email}`
    );

    return `Candidate list (${candidates.length}):\n${lines.join('\n')}`;
}

// ==============================
// Interview Responses
// ==============================
async function getInterviewResponses(candidateName) {
    try {
        const graphResult = await getInterviewResponsesFromTeams(candidateName);
        if (graphResult.ok) {
            return graphResult.message;
        }

        const googleResult = await getInterviewResponsesFromGoogle(candidateName);
        if (googleResult.ok) {
            return `${googleResult.message}\n(Teams response lookup unavailable, using Google fallback.)`;
        }

        return `Failed to fetch interview responses. ${graphResult.message} | ${googleResult.message}`;
    } catch (error) {
        console.error('Calendar responses error:', error.message);
        return 'Failed to fetch interview responses.';
    }
}

async function getInterviewResponsesFromTeams(candidateName) {
    const { client, userId, error } = getGraphApplicationClient();
    if (error) {
        return { ok: false, message: error };
    }

    try {
        const escaped = candidateName.replace(/'/g, "''");
        const response = await client
            .api(`/users/${encodeURIComponent(userId)}/events`)
            .filter(`startswith(subject,'Interview with ${escaped}')`)
            .orderby('start/dateTime desc')
            .top(10)
            .select('id,subject,start,attendees,onlineMeeting,webLink,responseStatus')
            .get();

        const events = response.value || [];
        if (!events.length) {
            return { ok: false, message: `No Teams interview event found for ${candidateName}.` };
        }

        const event = events[events.length - 1];
        const attendees = event.attendees || [];
        if (!attendees.length) {
            return {
                ok: true,
                message: `Teams interview found for ${candidateName}, but no attendees are present on this event.`
            };
        }

        const attendeeLines = attendees.map((attendee) => {
            const status = attendee?.status?.response || attendee?.responseStatus?.response || 'none';
            const email = attendee?.emailAddress?.address || 'unknown';
            return `- ${email}: ${status}`;
        });

        const teamsJoinUrl = event?.onlineMeeting?.joinUrl || event?.webLink || 'N/A';
        return {
            ok: true,
            message: `Teams interview responses for ${candidateName}:\n${attendeeLines.join('\n')}\nMeeting link: ${teamsJoinUrl}`
        };
    } catch (error) {
        return { ok: false, message: `Teams response lookup failed: ${error?.message || 'Unknown error'}` };
    }
}

async function getInterviewResponsesFromGoogle(candidateName) {
    const { auth, error } = getGoogleAuth();
    if (error) {
        return { ok: false, message: error };
    }

    try {
        const authClient = typeof auth.getClient === 'function'
            ? await auth.getClient()
            : auth;
        const calendar = google.calendar({ version: 'v3', auth: authClient });

        const response = await calendar.events.list({
            calendarId: 'primary',
            q: `Interview with ${candidateName}`,
            singleEvents: true,
            orderBy: 'startTime',
            maxResults: 10
        });

        const events = response.data.items || [];
        if (!events.length) {
            return { ok: false, message: `No Google interview event found for ${candidateName}.` };
        }

        const event = events[events.length - 1];
        const attendees = event.attendees || [];
        if (!attendees.length) {
            return {
                ok: true,
                message: `Google interview found for ${candidateName}, but no attendees are present on this event.`
            };
        }

        const attendeeLines = attendees.map((attendee) => {
            const status = attendee.responseStatus || 'needsAction';
            return `- ${attendee.email}: ${status}`;
        });

        return {
            ok: true,
            message: `Google interview responses for ${candidateName}:\n${attendeeLines.join('\n')}`
        };
    } catch (error) {
        return { ok: false, message: `Google response lookup failed: ${error?.message || 'Unknown error'}` };
    }
}

module.exports = {
    scheduleInterview,
    scheduleInterviewWithMetadata,
    sendReminder,
    recordMeeting,
    getCandidateDetails,
    getCandidateList,
    findCandidateByName,
    getInterviewResponses
};
