using System.Collections.Concurrent;
using Microsoft.Skype.Bots.Media;

namespace media_service.Services;

/// <summary>
/// Manages per-meeting recording sessions.
///
/// Lifecycle:
///   1. MediaService calls RegisterMediaSession() right after joining the call.
///   2. The orchestrator calls StartRecordingAsync() via POST /recordings/start.
///      This creates AudioRecordingSession + VideoRecordingSession from the registered sockets.
///   3. The orchestrator calls StopRecordingAsync() via POST /recordings/stop.
///      This stops capture, writes WAV + MP4, then delegates to IRecordingStorage.
/// </summary>
public class RecordingService
{
    private readonly ILogger<RecordingService> _logger;
    private readonly IRecordingStorage _storage;
    private readonly string _recordingsDirectory;

    // Sockets registered by MediaService (before recording starts)
    private readonly ConcurrentDictionary<string, RegisteredSockets> _registered = new();

    // Active recording sessions (while recording is in progress)
    private readonly ConcurrentDictionary<string, ActiveRecording> _active = new();

    private sealed record RegisteredSockets(IAudioSocket AudioSocket, IVideoSocket? VideoSocket);

    private sealed record ActiveRecording(
        AudioRecordingSession AudioSession,
        VideoRecordingSession? VideoSession,
        string AudioPath,
        string VideoPath);

    public RecordingService(ILogger<RecordingService> logger, IWebHostEnvironment env, IRecordingStorage storage)
    {
        _logger = logger;
        _storage = storage;
        _recordingsDirectory = Path.Combine(env.ContentRootPath, "recordings");
        Directory.CreateDirectory(_recordingsDirectory);
    }

    /// <summary>
    /// Called by MediaService immediately after creating the ILocalMediaSession.
    /// Stores the audio/video sockets so StartRecordingAsync can attach to them.
    /// </summary>
    public void RegisterMediaSession(string meetingId, IAudioSocket audioSocket, IVideoSocket? videoSocket)
    {
        _registered[meetingId] = new RegisteredSockets(audioSocket, videoSocket);
        _logger.LogInformation("[RecordingService] Media session registered.");
    }

    /// <summary>
    /// Begins capturing audio and video for the given meeting.
    /// Returns (audioPath, videoPath) — the final file paths that will be written on stop.
    /// </summary>
    public Task<(string AudioPath, string VideoPath)> StartRecordingAsync(
        string meetingId, string? candidateName, string? provider, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(meetingId))
            throw new ArgumentException("meetingId is required.", nameof(meetingId));

        if (!_registered.TryRemove(meetingId, out var sockets))
            throw new InvalidOperationException(
                $"No media session registered for meetingId '{meetingId}'. Ensure /join-meeting succeeded first.");

        var ts = DateTime.UtcNow.ToString("yyyyMMdd-HHmmss");
        var safeId = Sanitize(meetingId);
        var audioPath = Path.Combine(_recordingsDirectory, $"{safeId}-{ts}.wav");
        var videoPath = Path.Combine(_recordingsDirectory, $"{safeId}-{ts}.mp4");
        var rawPath = Path.Combine(_recordingsDirectory, $"{safeId}-{ts}.raw");

        var audioSession = new AudioRecordingSession(sockets.AudioSocket, _logger);
        VideoRecordingSession? videoSession = sockets.VideoSocket is not null
            ? new VideoRecordingSession(sockets.VideoSocket, _logger, rawPath)
            : null;

        _active[meetingId] = new ActiveRecording(audioSession, videoSession, audioPath, videoPath);

        _logger.LogInformation("[RecordingService] Recording started → .wav + .mp4");

        return Task.FromResult((audioPath, videoPath));
    }

    /// <summary>
    /// Stops capture, writes WAV + MP4, persists via IRecordingStorage,
    /// and returns the final storage paths.
    /// </summary>
    public async Task<(string AudioPath, string VideoPath)> StopRecordingAsync(
        string meetingId, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(meetingId))
            throw new ArgumentException("meetingId is required.", nameof(meetingId));

        if (!_active.TryRemove(meetingId, out var rec))
            throw new InvalidOperationException($"No active recording for meetingId '{meetingId}'.");

        // Stop audio capture and write WAV.
        await rec.AudioSession.StopAndSaveAsync(rec.AudioPath, cancellationToken);
        rec.AudioSession.Dispose();

        // Stop video capture and encode MP4 (may take a few seconds for FFMpeg).
        var finalVideoPath = rec.VideoPath;
        if (rec.VideoSession is not null)
        {
            await rec.VideoSession.StopAndSaveAsync(rec.VideoPath, cancellationToken);
            rec.VideoSession.Dispose();
        }

        // Persist (local → file path returned; S3 → returns S3 URI).
        var savedAudio = await _storage.SaveAsync(meetingId, rec.AudioPath, cancellationToken);
        var savedVideo = rec.VideoSession is not null
            ? await _storage.SaveAsync(meetingId, finalVideoPath, cancellationToken)
            : string.Empty;

        _logger.LogInformation("[RecordingService] Recording stopped.");

        return (savedAudio, savedVideo);
    }

    /// <summary>Returns true if a media session is registered (between join and start).</summary>
    public bool HasRegisteredSession(string meetingId) => _registered.ContainsKey(meetingId);

    /// <summary>Returns true if recording is currently active for the meeting.</summary>
    public bool IsRecording(string meetingId) => _active.ContainsKey(meetingId);

    private static string Sanitize(string value)
    {
        var invalid = Path.GetInvalidFileNameChars();
        return new string(value.Select(ch => invalid.Contains(ch) ? '_' : ch).ToArray());
    }
}
