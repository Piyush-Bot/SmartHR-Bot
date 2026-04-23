const fs = require('fs')
const path = require('path')

const dataDir = path.join(__dirname, '..', 'data')
const storePath = path.join(dataDir, 'meetings.json')

function ensureStore() {
    if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true })
    }
    if (!fs.existsSync(storePath)) {
        fs.writeFileSync(storePath, JSON.stringify({ meetings: [] }, null, 2))
    }
}

function readStore() {
    ensureStore()
    try {
        const raw = fs.readFileSync(storePath, 'utf8')
        const parsed = JSON.parse(raw)
        if (!parsed || !Array.isArray(parsed.meetings)) {
            return { meetings: [] }
        }
        return parsed
    } catch {
        return { meetings: [] }
    }
}

function writeStore(data) {
    ensureStore()
    fs.writeFileSync(storePath, JSON.stringify(data, null, 2))
}

function saveMeeting(meeting) {
    const store = readStore()
    const existingIndex = store.meetings.findIndex((item) => item.id === meeting.id)

    if (existingIndex >= 0) {
        store.meetings[existingIndex] = {
            ...store.meetings[existingIndex],
            ...meeting,
            updatedAt: new Date().toISOString()
        }
    } else {
        store.meetings.push({
            ...meeting,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        })
    }

    writeStore(store)
}

function listMeetings() {
    return readStore().meetings
}

function updateMeeting(id, patch) {
    const store = readStore()
    const idx = store.meetings.findIndex((m) => m.id === id)
    if (idx < 0) {
        return null
    }
    store.meetings[idx] = {
        ...store.meetings[idx],
        ...patch,
        updatedAt: new Date().toISOString()
    }
    writeStore(store)
    return store.meetings[idx]
}

module.exports = {
    saveMeeting,
    listMeetings,
    updateMeeting
}
