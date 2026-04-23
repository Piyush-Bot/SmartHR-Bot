namespace media_service.Services;

/// <summary>
/// Abstraction for persisting completed recording files.
/// Swap LocalRecordingStorage for an S3RecordingStorage implementation when ready.
/// </summary>
public interface IRecordingStorage
{
    /// <summary>
    /// Persists the file at <paramref name="localFilePath"/> for the given meeting
    /// and returns the final storage URI/path (local path or remote URL).
    /// </summary>
    Task<string> SaveAsync(string meetingId, string localFilePath, CancellationToken cancellationToken = default);
}
