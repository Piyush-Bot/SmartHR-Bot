using media_service.Models;
using Microsoft.Graph.Communications.Calls;
using Microsoft.Graph.Models;

namespace media_service.Services;

public class MediaService
{
    private readonly ILogger<MediaService> _logger;
    private readonly GraphBotClient _graphBotClient;
    private readonly RecordingService _recordingService;

    public MediaService(ILogger<MediaService> logger, GraphBotClient graphBotClient, RecordingService recordingService)
    {
        _logger = logger;
        _graphBotClient = graphBotClient;
        _recordingService = recordingService;
    }

    public async Task JoinMeetingAsync(MeetingRequest meetingDetails)
    {
        if (string.IsNullOrWhiteSpace(meetingDetails.MeetingUrl) ||
            string.IsNullOrWhiteSpace(meetingDetails.TenantId) ||
            string.IsNullOrWhiteSpace(meetingDetails.OrganizerId))
        {
            throw new ArgumentException("meetingUrl, tenantId and organizerId are required.");
        }

        if (!_graphBotClient.IsMediaPlatformReady)
        {
            throw new InvalidOperationException(
                "App-hosted media platform is not initialized. " +
                "The certificate is missing or its private key is inaccessible. " +
                "See the startup logs for the exact PowerShell commands to fix this.");
        }

        _logger.LogInformation("[MediaService] JoinMeeting (app-hosted).");

        var mediaSession = _graphBotClient.CreateMediaSession();
        _recordingService.RegisterMediaSession(
            meetingDetails.MeetingId,
            mediaSession.AudioSocket,
            mediaSession.VideoSocket);

        var chatInfo = new ChatInfo { MessageId = Guid.NewGuid().ToString() };

        var meetingInfo = new OrganizerMeetingInfo
        {
            Organizer = new IdentitySet
            {
                User = new Identity
                {
                    Id = meetingDetails.OrganizerId,
                    AdditionalData = new Dictionary<string, object>
                    {
                        // tenantId on the organizer identity prevents the 403 "tenant mismatch" error.
                        ["tenantId"] = meetingDetails.TenantId
                    }
                }
            },
            AdditionalData = new Dictionary<string, object>
            {
                ["joinWebUrl"] = meetingDetails.MeetingUrl
            }
        };

        var joinParams = new JoinMeetingParameters(
            chatInfo,
            meetingInfo,
            (IMediaSession)mediaSession,
            isInteractiveRosterEnabled: null,
            isParticipantInfoUpdatesEnabled: false,
            optIntoDeltaRoster: false)
        {
            TenantId = meetingDetails.TenantId
        };

        await _graphBotClient.CommunicationsClient.Calls().AddAsync(joinParams);
        _logger.LogInformation("[MediaService] AddAsync succeeded. Audio+Video sockets live.");
    }
}
