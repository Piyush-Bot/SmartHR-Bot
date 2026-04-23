using Azure.Core;
using Microsoft.Identity.Client;

namespace media_service.Services;

public sealed class MsalTokenCredential : TokenCredential
{
    private readonly IConfidentialClientApplication _confidentialClient;
    private readonly string[] _scopes;

    public MsalTokenCredential(IConfidentialClientApplication confidentialClient, string[] scopes)
    {
        _confidentialClient = confidentialClient;
        _scopes = scopes;
    }

    public override AccessToken GetToken(TokenRequestContext requestContext, CancellationToken cancellationToken)
    {
        var result = _confidentialClient.AcquireTokenForClient(_scopes)
            .ExecuteAsync(cancellationToken)
            .GetAwaiter()
            .GetResult();

        return new AccessToken(result.AccessToken, result.ExpiresOn);
    }

    public override async ValueTask<AccessToken> GetTokenAsync(
        TokenRequestContext requestContext,
        CancellationToken cancellationToken)
    {
        var result = await _confidentialClient
            .AcquireTokenForClient(_scopes)
            .ExecuteAsync(cancellationToken);

        return new AccessToken(result.AccessToken, result.ExpiresOn);
    }
}
