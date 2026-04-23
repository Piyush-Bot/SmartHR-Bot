using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using media_service.Models;
using Microsoft.Extensions.Options;
using Microsoft.Graph;
using Microsoft.Graph.Communications.Calls.Media;
using Microsoft.Graph.Communications.Client;
using Microsoft.Graph.Communications.Client.Authentication;
using Microsoft.Graph.Communications.Common.Telemetry;
using Microsoft.Identity.Client;
using Microsoft.Skype.Bots.Media;

namespace media_service.Services;

public class GraphBotClient
{
    private readonly BotSettings _settings;
    private readonly ILogger<GraphBotClient> _logger;
    private readonly CallHandler _callHandler;
    private readonly IConfidentialClientApplication _msalApp;

    /// <summary>
    /// True when MediaPlatform.Initialize() succeeded and audio/video sockets can be created.
    /// False means the certificate was missing/inaccessible — the bot falls back to
    /// service-hosted media (joins the call without capturing raw frames).
    /// </summary>
    public bool IsMediaPlatformReady { get; private set; }

    public GraphBotClient(
        IOptions<BotSettings> options,
        ILogger<GraphBotClient> logger,
        CallHandler callHandler)
    {
        _settings = options.Value;
        _logger = logger;
        _callHandler = callHandler;

        _msalApp = ConfidentialClientApplicationBuilder
            .Create(_settings.ClientId)
            .WithTenantId(_settings.TenantId)
            .WithClientSecret(_settings.ClientSecret)
            .Build();

        var graphScopes = new[] { "https://graph.microsoft.com/.default" };
        GraphClient = new GraphServiceClient(new MsalTokenCredential(_msalApp, graphScopes), graphScopes);

        var graphLogger = new GraphLogger(_settings.BotName, Array.Empty<object>(), false, null);

        var builder = new CommunicationsClientBuilder(_settings.BotName, _settings.ClientId, graphLogger)
            .SetAuthenticationProvider(new BotRequestAuthenticationProvider(
                _settings.ClientId,
                _settings.ClientSecret,
                _settings.TenantId,
                _logger))
            .SetNotificationUrl(new Uri(_settings.CallbackUrl))
            .SetServiceBaseUrl(new Uri("https://graph.microsoft.com/v1.0"));

        // Attempt app-hosted media setup. This requires a valid certificate in the
        // Windows certificate store with an accessible private key.
        // If it fails we fall back to service-hosted (signaling-only) mode.
        TryInitializeMediaPlatform(builder);

        CommunicationsClient = builder.Build();

        _logger.LogInformation(
            "GraphBotClient ready. BotName={BotName}, MediaPlatformReady={MediaReady}",
            _settings.BotName, IsMediaPlatformReady);
    }

    public GraphServiceClient GraphClient { get; }

    public ICommunicationsClient CommunicationsClient { get; }

    /// <summary>
    /// Creates an app-hosted media session (audio + video sockets, receive-only).
    /// Only valid when <see cref="IsMediaPlatformReady"/> is true.
    /// </summary>
    public ILocalMediaSession CreateMediaSession()
    {
        if (!IsMediaPlatformReady)
            throw new InvalidOperationException(
                "App-hosted media platform is not initialized. " +
                "Fix: run the PowerShell cert commands (see README/logs) then restart the service.");

        var audioSettings = new AudioSocketSettings
        {
            StreamDirections = StreamDirection.Recvonly,
            SupportedAudioFormat = AudioFormat.Pcm16K
        };

        var videoSettings = new VideoSocketSettings
        {
            StreamDirections = StreamDirection.Recvonly,
            ReceiveColorFormat = VideoColorFormat.NV12
        };

        return CommunicationsClient.CreateMediaSession(audioSettings, videoSettings);
    }

    public async Task<string> GetAppOnlyTokenAsync(CancellationToken cancellationToken = default)
    {
        var authResult = await _msalApp.AcquireTokenForClient(["https://graph.microsoft.com/.default"])
            .ExecuteAsync(cancellationToken);
        return authResult.AccessToken;
    }

    public async Task ProcessNotificationAsync(JsonElement requestBody, CancellationToken cancellationToken = default)
    {
        var json = JsonSerializer.Serialize(requestBody);
        await _callHandler.HandleNotificationAsync(json);

        using var message = new HttpRequestMessage(HttpMethod.Post, _settings.CallbackUrl)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json")
        };

        try
        {
            await CommunicationsClient.ProcessNotificationAsync(message);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Graph communications notification processing failed; logged callback payload only.");
        }
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private void TryInitializeMediaPlatform(ICommunicationsClientBuilder builder)
    {
        var thumbprint = _settings.CertificateThumbprint;
        if (string.IsNullOrWhiteSpace(thumbprint))
        {
            _logger.LogWarning(
                "[MediaPlatform] CertificateThumbprint is empty in appsettings.json. " +
                "App-hosted media disabled — bot will join in service-hosted mode.");
            return;
        }

        // Verify the certificate exists and its private key is accessible
        // BEFORE passing the thumbprint to SetMediaPlatformSettings, which would
        // silently succeed even when the key is missing, causing a cryptic
        // MediaApiNotInitializedException later.
        var cert = FindCertificateWithAccessibleKey(thumbprint);
        if (cert is null)
        {
            _logger.LogError(
                "[MediaPlatform] Certificate with thumbprint '{Thumbprint}' was not found or its " +
                "private key is inaccessible. App-hosted media DISABLED. " +
                "To fix, run in an admin PowerShell:\n" +
                "  $c = New-SelfSignedCertificate -Subject 'CN=MediaBot' " +
                "-CertStoreLocation 'Cert:\\LocalMachine\\My' -KeySpec KeyExchange " +
                "-KeyLength 2048 -NotAfter (Get-Date).AddYears(2)\n" +
                "  $c.Thumbprint   # paste this into appsettings.json Bot.CertificateThumbprint\n" +
                "  # Grant read on the private key file to Users:\n" +
                "  $rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]" +
                "::GetRSAPrivateKey($c)\n" +
                "  $kp = \"$env:ProgramData\\Microsoft\\Crypto\\Keys\\$($rsa.Key.UniqueName)\"\n" +
                "  $acl = Get-Acl $kp\n" +
                "  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule" +
                "('BUILTIN\\Users','Read','Allow')))\n" +
                "  Set-Acl $kp $acl",
                thumbprint);
            return;
        }

        try
        {
            var mediaPlatformSettings = BuildMediaPlatformSettings();
            builder.SetMediaPlatformSettings(mediaPlatformSettings);
            IsMediaPlatformReady = true;
            _logger.LogInformation("[MediaPlatform] Initialized successfully. App-hosted media ENABLED.");
        }
        catch (Exception ex)
        {
            _logger.LogError(ex,
                "[MediaPlatform] SetMediaPlatformSettings threw an exception. " +
                "App-hosted media DISABLED. Check UDP port {Port} is free and reachable.",
                _settings.MediaIngressPort);
        }
    }

    /// <summary>
    /// Searches LocalMachine\My then CurrentUser\My for a certificate whose thumbprint
    /// matches and whose private key can actually be loaded (not just listed).
    /// Returns null if not found or key is inaccessible.
    /// </summary>
    private CertResult? FindCertificateWithAccessibleKey(string thumbprint)
    {
        var locations = new[]
        {
            (StoreLocation.LocalMachine, "LocalMachine\\My"),
            (StoreLocation.CurrentUser,  "CurrentUser\\My")
        };

        foreach (var (location, label) in locations)
        {
            try
            {
                using var store = new X509Store(StoreName.My, location);
                store.Open(OpenFlags.ReadOnly);
                var matches = store.Certificates.Find(X509FindType.FindByThumbprint, thumbprint, false);
                if (matches.Count == 0) continue;

                var cert = matches[0];
                if (!cert.HasPrivateKey) continue;

                // Actually try loading the private key — HasPrivateKey can be true even
                // when the key file is missing ("Keyset does not exist").
                try
                {
                    using var rsa = cert.GetRSAPrivateKey();
                    if (rsa is null) continue;

                    // Force a key operation to ensure it's really accessible.
                    _ = rsa.ExportParameters(false);
                    return new CertResult(cert.Subject, cert.Thumbprint, label, cert.NotAfter);
                }
                catch (Exception keyEx)
                {
                    _logger.LogWarning(
                        "[MediaPlatform] Cert found in {Store} but private key inaccessible: {Error}",
                        label, keyEx.Message);
                }
            }
            catch (Exception storeEx)
            {
                _logger.LogDebug("[MediaPlatform] Could not open store {Store}: {Error}", label, storeEx.Message);
            }
        }

        return null;
    }

    private MediaPlatformSettings BuildMediaPlatformSettings()
    {
        IPAddress publicIp;
        if (!IPAddress.TryParse(_settings.ServiceFqdn, out publicIp!))
        {
            try
            {
                publicIp = Dns.GetHostAddresses(_settings.ServiceFqdn)
                    .FirstOrDefault(a => a.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork)
                    ?? IPAddress.Loopback;
            }
            catch
            {
                _logger.LogWarning("Could not resolve ServiceFqdn '{Fqdn}'; falling back to loopback.", _settings.ServiceFqdn);
                publicIp = IPAddress.Loopback;
            }
        }

        var portRange = new PortRange((uint)_settings.MediaUdpPortStart, (uint)_settings.MediaUdpPortEnd);

        _logger.LogInformation(
            "[MediaPlatform] UDP media port range: {Start}-{End} (forward ALL of these UDP ports on your router to {LocalIp})",
            _settings.MediaUdpPortStart, _settings.MediaUdpPortEnd, publicIp);

        return new MediaPlatformSettings
        {
            ApplicationId = _settings.ClientId,
            MediaPlatformInstanceSettings = new MediaPlatformInstanceSettings
            {
                ServiceFqdn = _settings.ServiceFqdn,
                CertificateThumbprint = _settings.CertificateThumbprint,
                InstanceInternalPort = (ushort)_settings.MediaIngressPort,
                InstancePublicPort = (ushort)_settings.MediaEgressPort,
                InstancePublicIPAddress = publicIp,
                MediaPortRange = portRange
            }
        };
    }

    private sealed record CertResult(string Subject, string Thumbprint, string StoreLocation, DateTime NotAfter);

    // -------------------------------------------------------------------------
    // Inner auth provider
    // -------------------------------------------------------------------------

    private sealed class BotRequestAuthenticationProvider : IRequestAuthenticationProvider
    {
        private readonly string _clientId;
        private readonly string _clientSecret;
        private readonly string _tenantId;
        private readonly ILogger<GraphBotClient> _logger;

        public BotRequestAuthenticationProvider(string clientId, string clientSecret, string tenantId, ILogger<GraphBotClient> logger)
        {
            _clientId = clientId;
            _clientSecret = clientSecret;
            _tenantId = tenantId;
            _logger = logger;
        }

        public async Task AuthenticateOutboundRequestAsync(HttpRequestMessage request, string tenant)
        {
            var effectiveTenant = string.IsNullOrWhiteSpace(tenant) ? _tenantId : tenant;
            var app = ConfidentialClientApplicationBuilder
                .Create(_clientId)
                .WithTenantId(effectiveTenant)
                .WithClientSecret(_clientSecret)
                .Build();
            var result = await app.AcquireTokenForClient(["https://graph.microsoft.com/.default"]).ExecuteAsync();
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", result.AccessToken);
        }

        public Task<RequestValidationResult> ValidateInboundRequestAsync(HttpRequestMessage request)
        {
            return Task.FromResult(new RequestValidationResult { IsValid = true, TenantId = _tenantId });
        }
    }
}
