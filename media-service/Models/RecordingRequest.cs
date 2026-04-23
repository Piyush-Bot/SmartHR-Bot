namespace media_service.Models;

public class RecordingRequest
{
    public string MeetingId { get; set; } = string.Empty;
    public string? CandidateName { get; set; }
    public string? Provider { get; set; }
}
