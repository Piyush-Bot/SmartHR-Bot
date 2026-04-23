using System.Runtime.InteropServices;
using System.Threading.Channels;
using FFMpegCore;
using Microsoft.Skype.Bots.Media;

namespace media_service.Services;

/// <summary>
/// Captures raw NV12 video frames from a Teams call via IVideoSocket.
/// Frames are streamed to a temporary raw file via a background Channel drain task.
/// On stop, FFMpegCore encodes the raw NV12 file to H.264 MP4.
///
/// NV12 frame sizes (W×H×1.5 bytes):
///   1920×1080 → 3,110,400 bytes/frame @ 30fps ≈ 89 MB/s  (write straight to disk)
///   1280×720  → 1,382,400 bytes/frame @ 30fps ≈ 40 MB/s
///
/// Requires FFmpeg installed on the host:  winget install Gyan.FFmpeg
/// </summary>
public sealed class VideoRecordingSession : IDisposable
{
    private readonly IVideoSocket _videoSocket;
    private readonly ILogger _logger;
    private readonly string _rawFilePath;
    private readonly int _width;
    private readonly int _height;
    private const int FrameRate = 30;

    // Bounded channel: if encoding/disk falls behind, oldest frames are dropped to avoid OOM.
    private readonly Channel<byte[]> _frameChannel;
    private readonly Task _drainTask;
    private int _frameCount;
    private bool _disposed;

    public VideoRecordingSession(IVideoSocket videoSocket, ILogger logger, string rawFilePath, int width = 1920, int height = 1080)
    {
        _videoSocket = videoSocket;
        _logger = logger;
        _rawFilePath = rawFilePath;
        _width = width;
        _height = height;

        _frameChannel = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(300)
        {
            FullMode = BoundedChannelFullMode.DropOldest,
            SingleReader = true,
            SingleWriter = false
        });

        _drainTask = DrainToFileAsync(_rawFilePath);
        _videoSocket.VideoMediaReceived += OnVideoReceived;
        _logger.LogInformation("[VideoRecordingSession] Subscribed to VideoMediaReceived.");
    }

    private void OnVideoReceived(object? sender, VideoMediaReceivedEventArgs e)
    {
        try
        {
            if (_disposed) return;
            // Buffer.Data is a native pointer (nint); copy to managed byte[]
            var data = new byte[e.Buffer.Length];
            Marshal.Copy((IntPtr)e.Buffer.Data, data, 0, (int)e.Buffer.Length);
            _frameChannel.Writer.TryWrite(data);
        }
        finally
        {
            e.Buffer.Dispose();
        }
    }

    private async Task DrainToFileAsync(string rawPath)
    {
        await using var stream = new FileStream(
            rawPath, FileMode.Create, FileAccess.Write, FileShare.None, bufferSize: 1 << 20, useAsync: true);

        await foreach (var frame in _frameChannel.Reader.ReadAllAsync())
        {
            await stream.WriteAsync(frame);
            Interlocked.Increment(ref _frameCount);
        }

        await stream.FlushAsync();
    }

    /// <summary>
    /// Stops video capture, waits for the raw file drain to complete, then encodes
    /// the raw NV12 data to H.264 MP4 at <paramref name="mp4OutputPath"/>.
    /// </summary>
    public async Task<string> StopAndSaveAsync(string mp4OutputPath, CancellationToken cancellationToken = default)
    {
        _videoSocket.VideoMediaReceived -= OnVideoReceived;
        _frameChannel.Writer.Complete();

        // Wait for drain task to flush all frames to disk.
        await _drainTask;

        int frames = _frameCount;

        if (frames == 0)
        {
            _logger.LogWarning("[VideoRecordingSession] No frames captured; skipping MP4 encoding.");
            return mp4OutputPath;
        }

        var (width, height) = DetectResolution(frames);

        await FFMpegArguments
            .FromFileInput(_rawFilePath, verifyExists: false, opts => opts
                .ForceFormat("rawvideo")
                .WithCustomArgument($"-pix_fmt nv12 -s {width}x{height} -r {FrameRate}"))
            .OutputToFile(mp4OutputPath, overwrite: true, opts => opts
                .WithVideoCodec("libx264")
                .ForcePixelFormat("yuv420p")
                .WithFramerate(FrameRate)
                .WithCustomArgument("-preset fast -crf 23"))
            .ProcessAsynchronously(throwOnError: true);

        // Clean up the temporary raw file.
        try { File.Delete(_rawFilePath); }
        catch (Exception ex) { _logger.LogWarning(ex, "Could not delete raw temp file {Path}", _rawFilePath); }

        return mp4OutputPath;
    }

    /// <summary>
    /// Attempts to infer resolution from raw file size and frame count.
    /// Falls back to the configured width/height if not determinable.
    /// </summary>
    private (int Width, int Height) DetectResolution(int frames)
    {
        if (frames <= 0) return (_width, _height);

        try
        {
            var fileSize = new FileInfo(_rawFilePath).Length;
            long bytesPerFrame = fileSize / frames;

            // NV12 = W * H * 3 / 2  → H = bytesPerFrame / (W * 3 / 2)
            // Try known resolutions from highest to lowest.
            foreach (var (w, h) in new[] { (1920, 1080), (1280, 720), (960, 540), (640, 360) })
            {
                long expected = (long)w * h * 3 / 2;
                if (Math.Abs(bytesPerFrame - expected) < 100)
                    return (w, h);
            }
        }
        catch { /* ignore; use configured values */ }

        return (_width, _height);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _videoSocket.VideoMediaReceived -= OnVideoReceived;
        _frameChannel.Writer.TryComplete();
    }
}
