Short answer: yes, you need changes on both sides, but for different purposes.

What to change where
manifest.json (Teams app package) is needed only for Teams app capabilities/config.
bot-service is needed for scheduling logic, meeting metadata storage, orchestration.
media-service is needed for actual meeting join + recording pipeline (your README says it’s still just reserved).
Current state in your code
bot-service/src/tools.js can schedule interview events, but it only adds candidate/interviewer attendees.
recordMeeting() in bot-service/src/tools.js is currently a stub ("Meeting recording started"), so real recording is not implemented yet.
Your existing manifest at c:\react\GoDezkWeb\LLM_bot-file\manifest.json has:
supportsCalling: false
supportsVideo: false So it is not configured as a calling/media bot app right now.
About “add bot at scheduling by default”
For Teams, app bots are not typically “added as attendee email” like a person.
The production pattern is:

schedule meeting (candidate + interviewer),
store meeting id/join URL,
at meeting start time (or trigger), your media bot joins programmatically,
then recording/transcription starts.
So practically: this is mostly bot-service + media-service orchestration, not just manifest.

Suggested implementation flow
Scheduling time (bot-service)

Create Teams meeting.
Save meetingId, joinUrl, start/end time, candidate/interviewer in DB/file.
Mark autoJoinBot=true.
Meeting start trigger (bot-service or worker)

Poll upcoming meetings (or use subscriptions/webhooks if you want later).
When meeting is near start, call media-service to join.
Join and record (media-service)

Join call via Graph communications/calling APIs.
Capture media/recording stream.
Save locally first (e.g., recordings/<meetingId>.mp4/.wav).
Add uploader abstraction:
now: local
later: S3/GDrive/Azure Blob by config flag.
Finalize

On meeting end, stop recording.
Persist file path/status in DB.
Send notification back in Teams/chat.
Manifest changes you likely need
If this same Teams app is intended to be calling/media capable:

set calling/video capabilities as required (instead of false),
ensure app IDs and domain(s) used by bot/media endpoint are correct,
repack and re-upload Teams app package.
If you keep chat bot and media bot separate, then create/update a separate manifest/app for media bot.

End-to-end test checklist
Schedule command creates meeting and stores metadata.
Candidate/interviewer get invite and can join.
At start time, bot auto-joins (verify bot participant visible).
Recording starts automatically.
File appears in local storage with expected meeting id.
Stop/end meeting closes recording cleanly.
Re-run with failure cases:
bot join failure
no permissions
meeting canceled/rescheduled
storage write failure
If you want, I can next give you a concrete task-by-task implementation plan for this repo (bot-service + initial media-service skeleton), including exact env vars and endpoints to add