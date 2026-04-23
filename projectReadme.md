# LLM Bot — Project Documentation
## Overview
This project is a **Microsoft Teams AI bot** built with two cooperating services:
| Service | Technology | Port |
|---------|-----------|------|
| **bot-service** | Node.js · Bot Framework · Restify | 3978 |
| **media-service** | ASP.NET Core 8 · Graph Communications SDK | 5001 |
The bot allows HR / scheduling teams to interact via Teams chat to schedule interviews, manage candidates, send notifications, join meetings automatically, and record audio/video from those meetings.
---
## Architecture Diagram
Teams User │ ▼ [Bot Framework Service] ──► POST /api/messages │ bot-service (Node) ┌────┴────────────────────┐ │ EchoBot (bot.js) │ │ Agent router (agent.js) │ │ Tools (tools.js) │ └────┬────────────────────┘ │ ┌───────────────┼────────────────┐ ▼ ▼ ▼ Graph API Ollama LLM media-service (Calendar/Teams) (deepseek-r1) (.NET 8, port 5001) │ Graph Communications SDK │ ┌─────────┴──────────┐ │ Join Teams Call │ │ Record Audio/Video │ └────────────────────┘

---
## 1. bot-service (Node.js)
### Entry Point — `src/index.js`
- Starts a **Restify** HTTP server on port **3978**.
- Configures **Bot Framework authentication** using:
  - `MicrosoftAppId`, `MicrosoftAppPassword`, `MicrosoftAppTenantId`, `MicrosoftAppType`
- Initialises **proactive messaging** and the **meeting orchestrator** on startup.
- **Routes:**
  - `POST /api/messages` — handles all Teams bot messages.
  - `POST /callback` — reverse-proxies Graph Communications callbacks to media-service (`http://127.0.0.1:5001/callback`).
  - WebSocket `upgrade` — streaming adapter for Bot Framework.
### Bot Handler — `src/bot.js`
- `EchoBot` extends `ActivityHandler`.
- **Deduplicates** incoming messages by `activity.id` (5-minute TTL).
- On every message:
  1. Saves conversation reference for proactive messaging.
  2. Calls the **agent router** with the user's text.
  3. Sends the agent's reply back to the user.
- On `onMembersAdded` — sends a welcome message.
### Agent / AI Router — `src/agent.js`
The agent parses the user's message and routes to the appropriate handler:
| Trigger phrase | Action |
|----------------|--------|
| `assign task` | Notify user or group via proactive message |
| `post channel` / `notify channel` | Post to a Teams channel (webhook or Graph) |
| `schedule interview` | Create a calendar event (Teams or Google), save meeting metadata |
| `meeting status` / `show meetings` | List meetings from the store |
| Response queries (e.g. `responses for Pranay`) | Fetch interview response/RSVP from Graph/Google |
| `send reminder` | Send reminder notification |
| `record meeting` | Stub — real recording is orchestrator-driven |
| `candidate details` / `candidate list` | Return candidate info |
| **Anything else** | **Ollama LLM fallback** (`deepseek-r1:1.5b` at `http://127.0.0.1:11434`) |
### Tools — `src/tools.js`
Provides the concrete implementations called by the agent:
- **Teams scheduling**: Uses `ClientSecretCredential` + Graph API to create online meeting events on a scheduler mailbox.
- **Google Calendar fallback**: OAuth2 or service-account credentials; creates event with Google Meet link.
- **`scheduleInterviewWithMetadata`**: After a successful schedule, saves meeting to `meetings.json` with `autoJoinBot: true`, join URL, organizer ID, tenant ID.
- **`getInterviewResponses`**: Queries attendee statuses from Graph (Teams) or Google Calendar.
- **Stubs**: `sendReminder`, `recordMeeting` (returns `"Meeting recording started"` — real recording is done by the orchestrator).
---
## 2. Services (bot-service/services/)
### `conversationReferenceStore.js`
Persists Bot Framework conversation references to `data/conversationReferences.json`.  
Indexes users by Azure AD ID and email for proactive messaging lookup.
### `proactiveMessagingService.js`
Saves a conversation reference each time the bot sees a message.  
`continueConversationAsync` lets the bot DM a user by email without them initiating.  
Requires the bot to have had a prior 1:1 conversation with the user.
### `graphDirectoryClient.js`
App-only Microsoft Graph client.  
Resolves users by email to get `mail` / `userPrincipalName` for the conversation store index.
### `notificationTools.js`
- `notifyUser` — sends a proactive DM to a user.
- `notifyGroup` — sends proactive DMs to a list of users.
- `notifyChannel` — posts to a Teams channel via Incoming Webhook or Graph API.
### `notificationService.js`
Graph client using a **delegated** `GRAPH_TOKEN`.  
Provides `sendUserMessage`, `sendGroupMessage`, `sendChannelMessage`.  
Currently not used by the `notifyUser` path (proactive messaging is used instead).
### `meetingStore.js`
Reads/writes `data/meetings.json`.  
Methods: `saveMeeting`, `listMeetings`, `updateMeeting`.
### `meetingOrchestrator.js`
Polls `meetings.json` every **30 seconds** (configurable via `MEETING_ORCHESTRATOR_POLL_MS`).  
For each meeting with `autoJoinBot: true` that is within the join window (default **2 minutes** before start):
1. Calls `media-service` → `POST /join-meeting`
2. Calls `media-service` → `POST /recordings/start`
3. After meeting end → `POST /recordings/stop`
4. Updates meeting status: `scheduled` → `recording` → `completed` / `failed`
### `mediaServiceClient.js`
Thin Axios wrapper that sends HTTP requests to media-service:  
`joinMeeting`, `startRecording`, `stopRecording`.  
Default base URL: `http://127.0.0.1:5001`.
---
## 3. media-service (ASP.NET Core 8)
### What it does
The media-service is a **real-time media bot** that uses the **Microsoft Graph Communications SDK** to:
- Join a Teams meeting as a bot participant.
- Capture raw **PCM audio** (16 kHz mono) and **NV12 video** frames.
- Write output files: **WAV** (audio) and **MP4** (video via FFmpeg).
### Endpoints
| Method | Route | Description |
|--------|-------|-------------|
| `POST` | `/join-meeting` | Bot joins the Teams call using join URL + organizer identity |
| `POST` | `/callback` | Receives Graph Communications notification events |
| `POST` | `/recordings/start` | Begins audio + video capture |
| `POST` | `/recordings/stop` | Stops capture, writes files |
| `GET` | `/health` | Returns `{ ok: true, service: "media-service" }` |
### Key Services
**`GraphBotClient`**  
- MSAL confidential client for Graph authentication.
- Builds the `CommunicationsClient` with:
  - App-hosted media platform (PCM audio recv-only, NV12 video recv-only).
  - Callback URL (public ngrok/FQDN that Teams can reach).
  - Custom `BotRequestAuthenticationProvider` for outbound Bearer tokens.
**`MediaService`**  
- Validates the join request.
- Creates the media session (audio + video sockets).
- Registers the session with `RecordingService`.
- Builds `JoinMeetingParameters` with organizer identity + join URL.
- Calls `Calls().AddAsync` to have the bot join the call.
**`RecordingService`**  
- Manages active recording sessions keyed by `meetingId`.
- `StartRecordingAsync`: creates `AudioRecordingSession` and optionally `VideoRecordingSession`.
- `StopRecordingAsync`: flushes buffers, writes WAV/MP4, calls `IRecordingStorage.SaveAsync`.
**`AudioRecordingSession`**  
- Subscribes to `AudioMediaReceived` events.
- Buffers PCM samples.
- Writes a standard **WAV** file (16 kHz, 16-bit, mono).
**`VideoRecordingSession`**  
- Receives NV12 frames via bounded channel.
- On stop, uses **FFMpegCore** to encode an **H.264 MP4**.
- Requires **FFmpeg** installed on the host.
**`CallHandler`**  
- Parses Graph notification JSON for call state changes (`established`, `terminated`).
- On `terminated`, attempts a safety-net `StopRecording` if a mapping exists.
**`LocalRecordingStorage`**  
- Current implementation: returns local file path as-is.
- Placeholder for future cloud storage (Azure Blob, S3, etc.).
---
## 4. Configuration
### bot-service — `.env` (not committed)
MicrosoftAppId= MicrosoftAppPassword= MicrosoftAppTenantId= MicrosoftAppType=MultiTenant

SCHEDULER_USER_ID= # AAD Object ID of the scheduler mailbox GRAPH_CLIENT_ID= GRAPH_CLIENT_SECRET= GRAPH_TENANT_ID=

GRAPH_TOKEN= # Delegated token (for channel notifications)

MEDIA_SERVICE_BASE_URL=http://127.0.0.1:5001 MEETING_ORCHESTRATOR_POLL_MS=30000 MEETING_JOIN_LOOKAHEAD_MS=120000

TASK_NOTIFY_ALIASES= # JSON mapping of alias → email list

### media-service — `appsettings.json`
```json
{
  "Bot": {
    "ClientId": "",
    "TenantId": "",
    "ClientSecret": "",
    "BotName": "",
    "CallbackUrl": "",      // Public URL Teams calls for notifications (ngrok in dev)
    "ServiceFqdn": "",      // Public IP/DNS for media UDP traffic
    "MediaIngressPort": 8445,
    "MediaEgressPort": 8445
  }
}
Security: Never commit appsettings.json or .env with real secrets. Use Azure Key Vault or environment variables in production.

5. Required Microsoft Graph Permissions
Application Permissions (App-only)
Permission	Purpose
Calendars.ReadWrite	Create/read calendar events for scheduling
OnlineMeetings.ReadWrite.All	Create Teams online meetings
Calls.JoinGroupCall.All	Bot joins group calls
Calls.InitiateGroupCall.All	Bot can initiate calls
Calls.AccessMedia.All	Access real-time media streams
User.Read.All	Resolve users by email for proactive messaging
Delegated Permissions (for channel notifications)
Permission	Purpose
ChannelMessage.Send	Post messages to channels
Chat.ReadWrite	Send DMs
6. End-to-End Flow
Interview Scheduling Flow
User: "schedule interview with Pranay on Monday at 2pm"
    │
    ▼
agent.js → parseScheduleCommand()
    │
    ▼
tools.scheduleInterviewWithMetadata()
    ├── Try: Graph API → Teams online meeting event on scheduler mailbox
    └── Fallback: Google Calendar with Meet link
    │
    ▼
meetingStore.saveMeeting({
    autoJoinBot: true,
    joinUrl: "...",
    organizerId: "...",
    startTime, endTime
})
    │
    ▼
Bot replies: "Interview scheduled with join link"
Auto-Join & Recording Flow
meetingOrchestrator (every 30s)
    │
    ▼
Reads meetings.json → finds meetings starting within 2 min
    │
    ▼
mediaServiceClient.joinMeeting(meetingId, joinUrl, organizerId, tenantId)
    → POST http://localhost:5001/join-meeting
        │
        ▼
    GraphBotClient.JoinMeetingAsync()
        → CommunicationsClient.Calls().AddAsync()  [Bot joins call]
    │
    ▼
mediaServiceClient.startRecording(meetingId)
    → POST http://localhost:5001/recordings/start
        │
        ▼
    AudioRecordingSession starts (PCM → WAV)
    VideoRecordingSession starts (NV12 → MP4)
    │
    ▼
[Meeting ends — orchestrator detects past endTime]
    │
    ▼
mediaServiceClient.stopRecording(meetingId)
    → POST http://localhost:5001/recordings/stop
        │
        ▼
    WAV + MP4 written to recordings/ folder
    meetingStore.updateMeeting(id, { status: "completed" })
Callback Proxy Flow
Teams/Graph  →  POST https://<ngrok>/callback
                    │
                bot-service (index.js /callback route)
                    │  [axios reverse proxy]
                    ▼
                media-service POST /callback
                    │
                CallbackController → GraphBotClient.ProcessNotificationAsync()
                    │
                CommunicationsClient handles SDK-level events
7. Development Setup
Prerequisites
Node.js 16 or 18 (Restify has issues on Node 20+)
.NET 8 SDK
FFmpeg installed on host (for video recording)
Ollama running locally with deepseek-r1:1.5b model pulled
ngrok for public tunneling in development
Azure AD App Registration with the permissions above
Run bot-service
cd bot-service
npm install
cp .env.example .env   # fill in values
npm start
Run media-service
cd media-service
dotnet run
ngrok tunnel (for local dev)
ngrok http 3978
# Set CallbackUrl in appsettings.json to the ngrok HTTPS URL + /callback
# Register the ngrok URL as the bot's messaging endpoint in Azure Bot Service
8. Known Limitations / TODOs
Area	Issue
recordMeeting in tools.js	Still a stub — does not call media-service directly; recording is orchestrator-driven
recordingFilePath mismatch	Orchestrator stores recordingFilePath but media-service returns audioFilePath/videoFilePath; needs alignment
CallHandler.RegisterCallMapping	Defined but never called — terminate safety-net may not work
Inbound signature validation	ValidateInboundRequestAsync in GraphBotClient always returns valid (TODO for production)
node-cron	Listed in package.json but not used; orchestrator uses setInterval
Video recording	Requires FFmpeg on host; no cloud upload yet (LocalRecordingStorage is a placeholder)
Delegated GRAPH_TOKEN	Must be refreshed manually; not automated
9. Project File Structure
llm-bot/
├── bot-service/
│   ├── src/
│   │   ├── index.js          # Server entry point, routes
│   │   ├── bot.js            # EchoBot message handler
│   │   ├── agent.js          # Intent routing + Ollama fallback
│   │   └── tools.js          # Calendar scheduling, Graph queries
│   ├── services/
│   │   ├── conversationReferenceStore.js
│   │   ├── proactiveMessagingService.js
│   │   ├── graphDirectoryClient.js
│   │   ├── notificationTools.js
│   │   ├── notificationService.js
│   │   ├── meetingStore.js
│   │   ├── meetingOrchestrator.js
│   │   └── mediaServiceClient.js
│   ├── scripts/
│   │   ├── setup-graph-token.js
│   │   └── setup-oauth-token.js
│   ├── deploymentTemplates/   # ARM templates for Azure deployment
│   └── package.json
├── media-service/
│   ├── Controllers/
│   │   ├── MeetingController.cs
│   │   └── CallbackController.cs
│   ├── Services/
│   │   ├── GraphBotClient.cs
│   │   ├── MediaService.cs
│   │   ├── RecordingService.cs
│   │   ├── AudioRecordingSession.cs
│   │   ├── VideoRecordingSession.cs
│   │   ├── CallHandler.cs
│   │   └── LocalRecordingStorage.cs
│   ├── Models/
│   │   ├── BotSettings.cs
│   │   ├── MeetingRequest.cs
│   │   ├── RecordingRequest.cs
│   │   └── RecordingStopRequest.cs
│   ├── Program.cs
│   └── appsettings.json
├── end to end.md
├── api permission details.md
└── README.md
---
This document covers the full picture — architecture, flows, configuration, permissions, known gaps, and file structure. You can paste it directly into Claude to generate a polished version or publish it as-is.
