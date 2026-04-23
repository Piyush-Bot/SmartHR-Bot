namespace media_service.Services;

/// <summary>
/// Local-filesystem implementation of IRecordingStorage.
/// Files are already on disk; this just returns the local path unchanged.
/// Replace with S3RecordingStorage to upload to AWS S3.
/// </summary>
public class LocalRecordingStorage : IRecordingStorage
{
    public Task<string> SaveAsync(string meetingId, string localFilePath, CancellationToken cancellationToken = default)
        => Task.FromResult(localFilePath);
}
