using media_service.Models;
using media_service.Services;
using Microsoft.AspNetCore.Mvc;

namespace media_service.Controllers;

[ApiController]
[Route("")]
public class MeetingController : ControllerBase
{
    private readonly MediaService _mediaService;
    private readonly RecordingService _recordingService;
    private readonly ILogger<MeetingController> _logger;

    public MeetingController(MediaService mediaService, RecordingService recordingService, ILogger<MeetingController> logger)
    {
        _mediaService = mediaService;
        _recordingService = recordingService;
        _logger = logger;
    }

    [HttpPost("join-meeting")]
    public async Task<IActionResult> JoinMeeting([FromBody] MeetingRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.MeetingUrl) ||
            string.IsNullOrWhiteSpace(request.TenantId) ||
            string.IsNullOrWhiteSpace(request.OrganizerId))
        {
            return BadRequest(new { message = "meetingUrl, tenantId and organizerId are required." });
        }

        await _mediaService.JoinMeetingAsync(request);

        return Ok(new
        {
            message = "Join meeting request accepted.",
            meetingId = request.MeetingId,
            meetingUrl = request.MeetingUrl
        });
    }

    [HttpPost("recordings/start")]
    public async Task<IActionResult> StartRecording([FromBody] RecordingRequest request, CancellationToken cancellationToken)
    {

        if (string.IsNullOrWhiteSpace(request.MeetingId))
            return BadRequest(new { message = "meetingId is required." });

        try
        {
            var (audioPath, videoPath) = await _recordingService.StartRecordingAsync(
                request.MeetingId, request.CandidateName, request.Provider, cancellationToken);

            return Ok(new
            {
                message = "Recording started.",
                meetingId = request.MeetingId,
                audioFilePath = audioPath,
                videoFilePath = videoPath
            });
        }
        catch (InvalidOperationException ex)
        {
            _logger.LogWarning(ex, "[controller] /recordings/start rejected: {Message}", ex.Message);
            return Conflict(new { message = ex.Message, meetingId = request.MeetingId });
        }
    }

    [HttpPost("recordings/stop")]
    public async Task<IActionResult> StopRecording([FromBody] RecordingStopRequest request, CancellationToken cancellationToken)
    {

        if (string.IsNullOrWhiteSpace(request.MeetingId))
            return BadRequest(new { message = "meetingId is required." });

        // Idempotent: if no active recording exists (e.g. service restarted), return success.
        if (!_recordingService.IsRecording(request.MeetingId))
        {
            _logger.LogWarning(
                "[controller] /recordings/stop: no active recording for {MeetingId} — returning OK (idempotent).",
                request.MeetingId);
            return Ok(new
            {
                message = "No active recording (already stopped or service was restarted).",
                meetingId = request.MeetingId,
                audioFilePath = (string?)null,
                videoFilePath = (string?)null
            });
        }

        try
        {
            var (audioPath, videoPath) = await _recordingService.StopRecordingAsync(request.MeetingId, cancellationToken);
            return Ok(new
            {
                message = "Recording stopped.",
                meetingId = request.MeetingId,
                audioFilePath = audioPath,
                videoFilePath = videoPath
            });
        }
        catch (InvalidOperationException ex)
        {
            _logger.LogWarning(ex, "[controller] /recordings/stop failed: {Message}", ex.Message);
            return Ok(new
            {
                message = "Recording already stopped: " + ex.Message,
                meetingId = request.MeetingId,
                audioFilePath = (string?)null,
                videoFilePath = (string?)null
            });
        }
    }

    [HttpGet("health")]
    public IActionResult Health() => Ok(new { ok = true, service = "media-service" });
}
