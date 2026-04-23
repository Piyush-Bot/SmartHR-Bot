using System.Text.Json;
using media_service.Services;
using Microsoft.AspNetCore.Mvc;

namespace media_service.Controllers;

[ApiController]
[Route("")]
public class CallbackController : ControllerBase
{
    private readonly GraphBotClient _graphBotClient;

    public CallbackController(GraphBotClient graphBotClient)
    {
        _graphBotClient = graphBotClient;
    }

    [HttpPost("callback")]
    public async Task<IActionResult> Callback([FromBody] JsonElement requestBody)
    {
        await _graphBotClient.ProcessNotificationAsync(requestBody);
        return Ok(new { message = "Callback processed." });
    }
}
