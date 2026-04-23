const axios = require('axios')

function getBaseUrl() {
    return process.env.MEDIA_SERVICE_BASE_URL || 'http://127.0.0.1:5001'
}

async function joinMeeting(payload) {
    const response = await axios.post(`${getBaseUrl()}/join-meeting`, payload, { timeout: 30000 })
    return response.data
}

async function startRecording(payload) {
    const response = await axios.post(`${getBaseUrl()}/recordings/start`, payload, { timeout: 30000 })
    return response.data
}

async function stopRecording(payload) {
    const response = await axios.post(`${getBaseUrl()}/recordings/stop`, payload, { timeout: 30000 })
    return response.data
}

module.exports = {
    joinMeeting,
    startRecording,
    stopRecording
}
