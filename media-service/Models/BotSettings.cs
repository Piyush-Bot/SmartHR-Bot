namespace media_service.Models;

public class BotSettings
{
    public string ClientId { get; set; } = string.Empty;
    public string TenantId { get; set; } = string.Empty;
    public string ClientSecret { get; set; } = string.Empty;
    public string BotName { get; set; } = "Media Bot";
    public string CallbackUrl { get; set; } = string.Empty;
    public string CertificateThumbprint { get; set; } = string.Empty;

    /// <summary>
    /// Public FQDN or IP address of this machine, reachable from the internet for media transport.
    /// For local dev: set to your machine's public IP and configure router UDP port-forward for MediaIngressPort.
    /// For Azure VM: set to the VM's public FQDN or IP.
    /// </summary>
    public string ServiceFqdn { get; set; } = "127.0.0.1";

    /// <summary>TCP port for the media platform control channel. Must be publicly reachable.</summary>
    public int MediaIngressPort { get; set; } = 8445;

    /// <summary>TCP port exposed publicly (usually same as MediaIngressPort).</summary>
    public int MediaEgressPort { get; set; } = 8445;

    /// <summary>
    /// Start of the UDP port range for SRTP media streams.
    /// Router must forward ALL ports in MediaUdpPortStart..MediaUdpPortEnd UDP → this machine.
    /// </summary>
    public int MediaUdpPortStart { get; set; } = 49000;

    /// <summary>End of the UDP port range for SRTP media streams (inclusive).</summary>
    public int MediaUdpPortEnd { get; set; } = 50000;
}
