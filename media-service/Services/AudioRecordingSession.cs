using System.Runtime.InteropServices;
using Microsoft.Skype.Bots.Media;

namespace media_service.Services;

/// <summary>
/// Captures raw PCM audio from a Teams call via IAudioSocket and writes it as a
/// standard WAV file (PCM, 16 kHz, mono, 16-bit) when stopped.
/// Audio arrives at 50 frames/sec (20 ms each), each frame is 640 bytes of PCM.
/// </summary>
public sealed class AudioRecordingSession : IDisposable
{
    private readonly IAudioSocket _audioSocket;
    private readonly ILogger _logger;
    private readonly MemoryStream _pcmBuffer = new();
    private readonly object _bufferLock = new();
    private bool _disposed;

    public AudioRecordingSession(IAudioSocket audioSocket, ILogger logger)
    {
        _audioSocket = audioSocket;
        _logger = logger;
        _audioSocket.AudioMediaReceived += OnAudioReceived;
        _logger.LogInformation("[AudioRecordingSession] Subscribed to AudioMediaReceived.");
    }

    private void OnAudioReceived(object? sender, AudioMediaReceivedEventArgs e)
    {
        try
        {
            if (_disposed) return;
            // Buffer.Data is a native pointer (nint); copy to managed byte[]
            var data = new byte[e.Buffer.Length];
            Marshal.Copy((IntPtr)e.Buffer.Data, data, 0, (int)e.Buffer.Length);
            lock (_bufferLock)
            {
                _pcmBuffer.Write(data, 0, data.Length);
            }
        }
        finally
        {
            e.Buffer.Dispose();
        }
    }

    /// <summary>
    /// Stops capturing, writes the buffered PCM to a WAV file at <paramref name="outputPath"/>,
    /// and returns the path.
    /// </summary>
    public async Task<string> StopAndSaveAsync(string outputPath, CancellationToken cancellationToken = default)
    {
        _audioSocket.AudioMediaReceived -= OnAudioReceived;

        byte[] pcm;
        lock (_bufferLock)
        {
            pcm = _pcmBuffer.ToArray();
        }

        await WriteWavAsync(outputPath, pcm, sampleRate: 16000, channels: 1, bitsPerSample: 16, cancellationToken);
        return outputPath;
    }

    private static async Task WriteWavAsync(
        string path, byte[] pcm, int sampleRate, int channels, int bitsPerSample, CancellationToken ct)
    {
        int byteRate = sampleRate * channels * bitsPerSample / 8;
        short blockAlign = (short)(channels * bitsPerSample / 8);
        int dataSize = pcm.Length;

        await using var fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None, 65536, useAsync: true);
        using var w = new BinaryWriter(fs, System.Text.Encoding.ASCII, leaveOpen: true);

        // RIFF chunk
        w.Write(new[] { (byte)'R', (byte)'I', (byte)'F', (byte)'F' });
        w.Write(36 + dataSize);                         // ChunkSize
        w.Write(new[] { (byte)'W', (byte)'A', (byte)'V', (byte)'E' });

        // fmt sub-chunk
        w.Write(new[] { (byte)'f', (byte)'m', (byte)'t', (byte)' ' });
        w.Write(16);                                    // SubChunk1Size (PCM)
        w.Write((short)1);                              // AudioFormat (PCM = 1)
        w.Write((short)channels);
        w.Write(sampleRate);
        w.Write(byteRate);
        w.Write(blockAlign);
        w.Write((short)bitsPerSample);

        // data sub-chunk
        w.Write(new[] { (byte)'d', (byte)'a', (byte)'t', (byte)'a' });
        w.Write(dataSize);
        w.Flush();

        await fs.WriteAsync(pcm, ct);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _audioSocket.AudioMediaReceived -= OnAudioReceived;
        _pcmBuffer.Dispose();
    }
}
