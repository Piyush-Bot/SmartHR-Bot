const meetingStore = require('./meetingStore')
const mediaServiceClient = require('./mediaServiceClient')

let schedulerHandle = null

const POLL_MS = Number(process.env.MEETING_ORCHESTRATOR_POLL_MS || 30000)
// Join AT the start time (0 lookahead). Set MEETING_JOIN_LOOKAHEAD_MS env var to override.
const JOIN_LOOKAHEAD_MS = Number(process.env.MEETING_JOIN_LOOKAHEAD_MS || 0)

function isTeamsMeeting(meeting) {
    return String(meeting.provider || '').toLowerCase() === 'teams'
}

async function handleMeetingJoin(meeting, nowMs) {
    const startMs = new Date(meeting.startTime).getTime()
    if (Number.isNaN(startMs)) {
        console.error(`[orchestrator] invalid startTime for meeting ${meeting.id}: ${meeting.startTime}`)
        meetingStore.updateMeeting(meeting.id, {
            status: 'failed',
            lastError: 'Invalid startTime'
        })
        return
    }

    const endMs = new Date(meeting.endTime).getTime()

    // If the meeting is already over, mark it missed instead of joining
    if (!Number.isNaN(endMs) && nowMs > endMs) {
        if (meeting.status === 'scheduled') {
            console.warn(`[orchestrator] meeting ${meeting.id} end time already passed — marking missed`)
            meetingStore.updateMeeting(meeting.id, { status: 'missed', lastError: 'Join skipped: meeting end time already passed' })
        }
        return
    }

    const shouldJoin = meeting.autoJoinBot && meeting.status === 'scheduled' && nowMs >= (startMs - JOIN_LOOKAHEAD_MS)
    if (!shouldJoin || !meeting.joinUrl || !isTeamsMeeting(meeting)) {
        return
    }

    try {
        await mediaServiceClient.joinMeeting({
            meetingId: meeting.id,
            meetingUrl: meeting.joinUrl,
            tenantId: meeting.tenantId,
            organizerId: meeting.organizerId,
            candidateName: meeting.candidateName
        })
        console.log(`[orchestrator] join window reached → called /join-meeting → ACCEPTED`)

        const startRecordingResult = await mediaServiceClient.startRecording({
            meetingId: meeting.id,
            candidateName: meeting.candidateName,
            provider: meeting.provider
        })
        console.log(`[orchestrator] called /recordings/start → ACCEPTED`)
        if (startRecordingResult.audioFilePath) console.log(`Audio file: ${startRecordingResult.audioFilePath}`)
        if (startRecordingResult.videoFilePath) console.log(`Video file: ${startRecordingResult.videoFilePath}`)

        meetingStore.updateMeeting(meeting.id, {
            status: 'recording',
            recordingFilePath: startRecordingResult.audioFilePath || null,
            joinedAt: new Date().toISOString(),
            recordingStartedAt: new Date().toISOString(),
            lastError: null
        })
    } catch (error) {
        const errMsg = error?.response?.data?.message || error?.response?.data || error.message || String(error)
        console.warn(`[orchestrator] join attempt failed (will retry in ${POLL_MS / 1000}s): ${errMsg}`)
        // Keep status as 'scheduled' so the next poll cycle retries automatically.
        // The meeting will be marked missed only when its end time passes.
        meetingStore.updateMeeting(meeting.id, {
            lastError: `Last join attempt failed: ${errMsg}`
        })
    }
}

async function handleMeetingStop(meeting, nowMs) {
    if (meeting.status !== 'recording') {
        return
    }

    const endMs = new Date(meeting.endTime).getTime()
    if (Number.isNaN(endMs) || nowMs < endMs) {
        return
    }

    try {
        const stopResult = await mediaServiceClient.stopRecording({
            meetingId: meeting.id
        })
        console.log(`[orchestrator] called /recordings/stop → ACCEPTED`)
        meetingStore.updateMeeting(meeting.id, {
            status: 'completed',
            recordingStoppedAt: new Date().toISOString(),
            recordingFilePath: stopResult.recordingFilePath || meeting.recordingFilePath || null,
            lastError: null
        })
    } catch (error) {
        console.error(
            `[orchestrator] auto-stop failed for ${meeting.id}:`,
            error?.response?.data || error.message || String(error)
        )
        meetingStore.updateMeeting(meeting.id, {
            status: 'failed',
            lastError: `Auto-stop failed: ${error.message || String(error)}`
        })
    }
}

async function runCycle() {
    const meetings = meetingStore.listMeetings()
    if (!meetings.length) {
        return
    }

    const nowMs = Date.now()
    for (const meeting of meetings) {
        await handleMeetingJoin(meeting, nowMs)
        await handleMeetingStop(meeting, nowMs)
    }
}

function startMeetingOrchestrator() {
    if (schedulerHandle) {
        return
    }
    schedulerHandle = setInterval(() => {
        runCycle().catch((error) => {
            console.error('Meeting orchestrator cycle failed:', error.message || String(error))
        })
    }, POLL_MS)

    runCycle().catch((error) => {
        console.error('Meeting orchestrator initial run failed:', error.message || String(error))
    })
}

module.exports = {
    startMeetingOrchestrator
}
