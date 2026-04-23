namespace media_service.Models;

public class MeetingRequest
{
    public string MeetingId { get; set; } = string.Empty;
    public string MeetingUrl { get; set; } = string.Empty;
    public string TenantId { get; set; } = string.Empty;
    public string OrganizerId { get; set; } = string.Empty;
    public string CandidateName { get; set; } = string.Empty;
}
