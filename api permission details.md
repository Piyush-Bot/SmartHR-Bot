What you can remove now
Based on your current code/features, you can remove these if you’re not using that feature:

Teamwork.Migrate.All (Application) — not needed, very high privilege
Chat.Create (Application) — not used in your flow
Chat.ReadWrite.All (Application) — not used for your current scheduling path
ChatMessage.Read.All (Application) — not used
Files.Read.All (Application) — not used
Sites.Read.All (Application) — not used
Team.ReadBasic.All (Application) — not used
OnlineMeetings.Read.All (Application) — redundant if OnlineMeetings.ReadWrite.All is present
Chat.ReadWrite.All (Delegated) — can remove if you keep only minimal delegated chat flow
User.Read.All (Delegated) — usually not needed for your current bot flows
Keep these for your current needs
Teams meeting scheduling + responses (app-only):

Calendars.ReadWrite (Application)
OnlineMeetings.ReadWrite.All (Application)
Media bot join meetings (media-service):

Calls.JoinGroupCall.All (Application)
Calls.InitiateGroupCall.All (Application)
Calls.AccessMedia.All (Application) only if/when real media streaming is implemented
If you still use delegated Graph 1:1 messaging fallback:

Chat.Create (Delegated)
Chat.ReadWrite (Delegated)
User.Read (Delegated)
If channel posts via Graph delegated fallback (not webhook):

ChannelMessage.Send (Delegated)
Only if you need recording/transcript read:

OnlineMeetingRecording.Read.All (Application)
OnlineMeetingTranscript.Read.All (Application)
Important security note
Your .env currently contains live secret/token values. Rotate these now:

MicrosoftAppPassword
GRAPH_TOKEN
Then restart the bot with the new values.