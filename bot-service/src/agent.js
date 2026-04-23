const axios = require('axios');
const tools = require('./tools');
const notificationTools = require('../services/notificationTools');
const meetingStore = require('../services/meetingStore');

function parseTimeTo24Hour(timeText) {
    const match = timeText.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
    if (!match) {
        return null;
    }

    let hour = parseInt(match[1], 10);
    const minute = parseInt(match[2] || '0', 10);
    const meridiem = match[3].toLowerCase();

    if (hour < 1 || hour > 12 || minute < 0 || minute > 59) {
        return null;
    }

    if (meridiem === 'pm' && hour !== 12) {
        hour += 12;
    }
    if (meridiem === 'am' && hour === 12) {
        hour = 0;
    }

    return { hour, minute };
}

function createDateAtTime(timeText, dayOffset = 1) {
    const parsed = parseTimeTo24Hour(timeText);
    if (!parsed) {
        return null;
    }

    const targetDate = new Date();
    targetDate.setDate(targetDate.getDate() + dayOffset);
    targetDate.setHours(parsed.hour, parsed.minute, 0, 0);
    return targetDate;
}

function extractEmail(text) {
    const match = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    return match ? match[0] : null;
}

/** JSON map in .env: TASK_NOTIFY_ALIASES={"rajat":"rajat@bellwether.org.in"} — enables "assign task to rajat : ..." */
function parseTaskNotifyAliases() {
    const raw = process.env.TASK_NOTIFY_ALIASES;
    if (!raw || !String(raw).trim()) {
        return {};
    }
    try {
        const o = JSON.parse(String(raw).trim());
        if (typeof o !== 'object' || o === null) {
            return {};
        }
        const out = {};
        for (const [k, v] of Object.entries(o)) {
            const key = String(k).trim().toLowerCase();
            const val = String(v).trim();
            if (key && val) {
                out[key] = val;
            }
        }
        return out;
    } catch {
        return {};
    }
}

function escapeRegex(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseScheduleCommand(inputText) {
    const lower = inputText.toLowerCase();
    if (!lower.includes('schedule') || !lower.includes('interview')) {
        return null;
    }

    const durationMatch = lower.match(/(\d+)\s*minute/);
    const durationMinutes = durationMatch ? parseInt(durationMatch[1], 10) : 60;

    const timeMatch = inputText.match(/at\s+(\d{1,2}(?::\d{2})?\s*(?:AM|PM|am|pm))/);
    const timeText = timeMatch ? timeMatch[1] : null;
    if (!timeText) {
        return { error: 'Missing time. Example: at 5:00 PM' };
    }

    const timezoneMatch = inputText.match(/\b([A-Za-z_]+\/[A-Za-z_]+)\b/);
    const timezone = timezoneMatch ? timezoneMatch[1] : 'Asia/Kolkata';
    const dayOffset = /\btoday\b/i.test(inputText) ? 0 : 1;

    const candidateMatch = inputText.match(
        /\b(?:with\s+(?:candidate\s+)?|candidate\s+)([A-Za-z]+(?:\s+[A-Za-z]+){0,3})(?=\s+(?:at|on|for|and|interviewer)\b|$)/i
    );
    const candidateName = candidateMatch ? candidateMatch[1].trim() : null;
    if (!candidateName) {
        return { error: 'Missing candidate name. Example: schedule interview with Pranay today at 2 PM' };
    }

    const interviewerPartMatch = inputText.match(/interviewer\s+(.+)$/i);
    const interviewerEmail = interviewerPartMatch ? extractEmail(interviewerPartMatch[1]) : null;

    return {
        durationMinutes,
        timeText,
        timezone,
        dayOffset,
        candidateName,
        interviewerEmail
    };
}

function parseResponseQuery(inputText) {
    const cleanedInput = inputText
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const lower = cleanedInput.toLowerCase();

    if (!lower.includes('response') && !lower.includes('accepted') && !lower.includes('rejected')) {
        return null;
    }
    if (!lower.includes('interview') && !lower.includes('meeting')) {
        return null;
    }

    const candidateMatch = cleanedInput.match(/candidate\s+([A-Za-z]+(?:\s+[A-Za-z]+){0,2})/i) ||
        cleanedInput.match(/for\s+([A-Za-z]+(?:\s+[A-Za-z]+){0,2})/i);
    if (!candidateMatch) {
        return { error: 'Please provide candidate name. Example: interview response for candidate Aarav Sharma' };
    }

    return { candidateName: candidateMatch[1].trim() };
}

async function extractTaskDetails(inputText) {
    const emailRegex = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
    const found = inputText.match(emailRegex) || [];
    let emails = [...new Set(found)];
    const aliases = parseTaskNotifyAliases();
    let aliasName = null;
    if (emails.length === 0 && Object.keys(aliases).length > 0) {
        const m = inputText.match(/assign\s+task\s+to\s+([^\s:@]+)/i);
        if (m) {
            const rawName = m[1].trim();
            const mapped = aliases[rawName.toLowerCase()];
            if (mapped) {
                emails = [mapped];
                aliasName = rawName;
            }
        }
    }

    let task = inputText.replace(/assign\s+task/gi, ' ').trim();
    if (aliasName) {
        task = task.replace(new RegExp(`^to\\s+${escapeRegex(aliasName)}\\b`, 'i'), '').trim();
    }
    for (const e of emails) {
        task = task.split(e).join(' ');
    }
    task = task
        .replace(/\s+/g, ' ')
        .replace(/^[\s:,\-–—]+|[\s:,\-–—]+$/g, '')
        .trim();
    if (!task) {
        task = 'Task notification';
    }
    return { emails, task };
}

async function myAgent(userInput) {
    const requestTimeoutMs = 90000;
    const text = userInput.toLowerCase();

    try {
        // ==========================
        // TOOL ROUTING
        // ==========================
        if (text.includes('assign task')) {
            const details = await extractTaskDetails(userInput);

            if (details.emails.length === 0) {
                return 'LLMBot: Use a full work email (e.g. assign task to rajat@bellwether.org.in: reminder about standup), or set TASK_NOTIFY_ALIASES in .env as JSON like {"rajat":"rajat@bellwether.org.in"} to use a short name.';
            }

            if (details.emails.length === 1) {
                return await notificationTools.notifyUser(details.emails[0], details.task);
            }

            return await notificationTools.notifyGroup(details.emails, details.task);
        }

        if (text.includes('post channel') || text.includes('notify channel')) {
            const hasWebhook =
                process.env.TEAMS_CHANNEL_WEBHOOK_URL &&
                String(process.env.TEAMS_CHANNEL_WEBHOOK_URL).trim();
            const teamId = process.env.TEAMS_TEAM_ID;
            const channelId = process.env.TEAMS_CHANNEL_ID;
            if (!hasWebhook && (!teamId || !channelId)) {
                return 'LLMBot: Set TEAMS_CHANNEL_WEBHOOK_URL, or TEAMS_TEAM_ID + TEAMS_CHANNEL_ID (Graph channel post; delegated token + ChannelMessage.Send).';
            }
            let channelMessage = userInput
                .replace(/\bpost\s+channel\b/gi, '')
                .replace(/\bnotify\s+channel\b/gi, '')
                .trim();
            channelMessage = channelMessage.replace(/^[\s:—\-]+/, '').trim() || 'Notification';
            return await notificationTools.notifyChannel(teamId, channelId, channelMessage);
        }

        const scheduleDetails = parseScheduleCommand(userInput);

        if (scheduleDetails) {
            if (scheduleDetails.error) {
                return `LLMBot: ${scheduleDetails.error}`;
            }

            const durationMinutes = scheduleDetails.durationMinutes;
            const timeText = scheduleDetails.timeText;
            const candidateName = scheduleDetails.candidateName;
            const interviewerEmail = scheduleDetails.interviewerEmail;
            const startTime = createDateAtTime(timeText, scheduleDetails.dayOffset);

            if (!startTime) {
                return 'LLMBot: Invalid time format. Example: 5:00 PM';
            }

            const candidate = tools.findCandidateByName(candidateName);
            if (!candidate) {
                return `LLMBot: Candidate '${candidateName}' not found. Ask 'candidate list' to see available names.`;
            }

            const result = await tools.scheduleInterview(candidate, startTime, {
                durationMinutes,
                timezone: scheduleDetails.timezone,
                interviewerEmail
            });

            return `LLMBot: ${result}`;
        }

        if (text.includes('meeting status') || text.includes('show meetings')) {
            const meetings = meetingStore.listMeetings();
            if (!meetings.length) {
                return 'LLMBot: No meetings found in local orchestration store yet.';
            }

            const lines = meetings
                .slice(-10)
                .reverse()
                .map((meeting) => `- ${meeting.id} | ${meeting.candidateName || 'unknown'} | ${meeting.provider || 'n/a'} | ${meeting.status || 'unknown'} | start=${meeting.startTime}`);
            return `LLMBot: Latest meetings:\n${lines.join('\n')}`;
        }

        const responseQuery = parseResponseQuery(userInput);
        if (responseQuery) {
            if (responseQuery.error) {
                return `LLMBot: ${responseQuery.error}`;
            }

            const result = await tools.getInterviewResponses(responseQuery.candidateName);
            return `LLMBot: ${result}`;
        }

        if (text.includes('schedule interview')) {
            const time = new Date(Date.now() + 24 * 60 * 60 * 1000); // tomorrow
            const result = await tools.scheduleInterview(
                { name: 'Aarav Sharma', email: 'aarav.sharma.hr.demo@gmail.com' },
                time,
                { durationMinutes: 60, timezone: 'Asia/Kolkata' }
            );

            return `LLMBot: ${result}`;
        }

        if (text.includes('send reminder')) {
            const result = await tools.sendReminder('candidate');
            return `LLMBot: ${result}`;
        }

        if (text.includes('record meeting')) {
            const result = await tools.recordMeeting();
            return `LLMBot: ${result}`;
        }

        if (text.includes('candidate details')) {
            const result = await tools.getCandidateDetails('candidate');
            return `LLMBot: ${result}`;
        }

        if (text.includes('candidate list')) {
            const result = await tools.getCandidateList();
            return `LLMBot: ${result}`;
        }

        // ==========================
        // LLM FALLBACK (OLLAMA)
        // ==========================
        const response = await axios.post(
            'http://127.0.0.1:11434/api/generate',
            {
                model: 'deepseek-r1:1.5b',
                prompt: userInput,
                stream: false
            },
            { timeout: requestTimeoutMs }
        );

        return `LLMBot: ${response.data.response}`;
    } catch (error) {
        if (error.code === 'ECONNABORTED') {
            console.error(
                `Ollama timeout after ${requestTimeoutMs}ms (code: ${error.code}): ${error.message}`
            );

            return `LLMBot: Sorry, Ollama took too long to respond (>${requestTimeoutMs / 1000}s). Please try again.`;
        }

        const msg = error.message || String(error);
        if (/GRAPH_TOKEN|Access token is undefined|valid token/i.test(msg)) {
            console.error('Microsoft Graph:', msg);
            return 'LLMBot: Microsoft Graph token missing or invalid. Set GRAPH_TOKEN in .env for channel posts (or use TEAMS_CHANNEL_WEBHOOK_URL).';
        }
        if (/No Teams 1:1 bot conversation|Proactive messaging not initialized/i.test(msg)) {
            console.error('Proactive notify:', msg);
            return `LLMBot: ${msg}`;
        }

        console.error('Agent error:', msg);
        return 'LLMBot: Sorry, something went wrong. Check the server log for details.';
    }
}

module.exports = { myAgent };
