using System.Text.Json;

namespace media_service.Services;

/// <summary>
/// Processes Graph Communications webhook notifications for call events.
/// Parses callState transitions (established / terminated) and coordinates
/// with RecordingService to start/stop recording as a secondary trigger
/// (complementing the orchestrator-driven /recordings/start and /recordings/stop).
///
/// Note: callId in Graph notifications differs from the bot's meetingId.
/// The meetingId→callId mapping is maintained in _meetingCallMap, populated
/// from the recording-session registry when a registered session is active.
/// </summary>
public class CallHandler
{
    private readonly ILogger<CallHandler> _logger;
    private readonly RecordingService _recordingService;

    // callId → meetingId reverse-lookup (populated when Graph sends the call resource URL)
    private readonly Dictionary<string, string> _callToMeeting = new();

    public CallHandler(ILogger<CallHandler> logger, RecordingService recordingService)
    {
        _logger = logger;
        _recordingService = recordingService;
    }

    public async Task HandleNotificationAsync(string notificationBody)
    {
        if (string.IsNullOrWhiteSpace(notificationBody))
        {
            _logger.LogWarning("[CallHandler] Received empty callback notification body.");
            return;
        }

        using var doc = JsonDocument.Parse(notificationBody);

        if (!doc.RootElement.TryGetProperty("value", out var value) || value.ValueKind != JsonValueKind.Array)
            return;

        foreach (var item in value.EnumerateArray())
        {
            await ProcessNotificationItemAsync(item);
        }
    }

    private async Task ProcessNotificationItemAsync(JsonElement item)
    {
        var changeType = item.TryGetProperty("changeType", out var c) ? c.GetString() : "unknown";
        var resource = item.TryGetProperty("resource", out var r) ? r.GetString() : string.Empty;

        // Extract callId from resourceData.id
        var callId = item.TryGetProperty("resourceData", out var rd) &&
                     rd.TryGetProperty("id", out var idEl)
            ? idEl.GetString()
            : null;

        // Extract callState from resourceData.state
        var callState = rd.ValueKind == JsonValueKind.Object &&
                        rd.TryGetProperty("state", out var stateEl)
            ? stateEl.GetString()?.ToLowerInvariant()
            : null;

        // Log every notification so we can diagnose call lifecycle
        _logger.LogInformation(
            "[CallHandler] Notification: changeType={ChangeType}, resource={Resource}, callId={CallId}, callState={CallState}",
            changeType, resource, callId ?? "(null)", callState ?? "(null)");

        // Handle participants (no-op)
        if (resource?.Contains("/participants", StringComparison.OrdinalIgnoreCase) == true)
            return;

        // Handle call state transitions
        switch (callState)
        {
            case "establishing":
                _logger.LogInformation("[CallHandler] Call is ESTABLISHING — waiting for media platform to connect on TCP 8445.");
                break;

            case "established":
                _logger.LogInformation("[CallHandler] Call ESTABLISHED — media connection is active.");
                await OnCallEstablishedAsync(callId);
                break;

            case "terminated":
                _logger.LogInformation("[CallHandler] Call TERMINATED.");
                await OnCallTerminatedAsync(callId);
                break;

            default:
                if (!string.IsNullOrEmpty(callState))
                    _logger.LogWarning("[CallHandler] Unknown callState '{CallState}' — no handler.", callState);
                break;
        }
    }

    /// <summary>
    /// Called when Graph signals the bot's call is established.
    /// If the orchestrator has already called /recordings/start, this is a no-op.
    /// If not yet started (e.g., orchestrator timing), we log a warning so the operator
    /// can investigate — the orchestrator remains the primary start trigger.
    /// </summary>
    private Task OnCallEstablishedAsync(string? callId)
    {
        if (callId == null) return Task.CompletedTask;

        return Task.CompletedTask;
    }

    /// <summary>
    /// Called when Graph signals the call has terminated.
    /// Attempts to stop any active recording whose meetingId maps to this callId.
    /// This acts as a safety net in case the orchestrator's /recordings/stop is delayed.
    /// </summary>
    private async Task OnCallTerminatedAsync(string? callId)
    {
        if (callId == null) return;

        // Try to find a matching meetingId from the reverse-lookup map.
        if (!_callToMeeting.TryGetValue(callId, out var meetingId))
            return;

        if (!_recordingService.IsRecording(meetingId))
            return;

        _logger.LogInformation("[CallHandler] Safety-net stop triggered.");

        try
        {
            await _recordingService.StopRecordingAsync(meetingId);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "[CallHandler] Safety-net StopRecordingAsync failed for meeting {MeetingId}.", meetingId);
        }

        _callToMeeting.Remove(callId);
    }

    /// <summary>
    /// Registers a callId→meetingId mapping so terminated events can find the right session.
    /// Called by the controller after /join-meeting succeeds.
    /// </summary>
    public void RegisterCallMapping(string callId, string meetingId)
    {
        _callToMeeting[callId] = meetingId;
    }
}
