using media_service.Models;
using media_service.Services;

var builder = WebApplication.CreateBuilder(args);

builder.WebHost.UseUrls("http://0.0.0.0:5001");

builder.Services
    .AddControllers()
    .AddJsonOptions(_ => { });

builder.Services.Configure<BotSettings>(builder.Configuration.GetSection("Bot"));

// Storage abstraction: swap LocalRecordingStorage → S3RecordingStorage when ready.
builder.Services.AddSingleton<IRecordingStorage, LocalRecordingStorage>();

// RecordingService must be singleton to hold state across HTTP requests.
builder.Services.AddSingleton<RecordingService>();

// CallHandler depends on RecordingService (safety-net stop on call termination).
builder.Services.AddSingleton<CallHandler>();

// GraphBotClient is singleton: holds the ICommunicationsClient + media platform.
builder.Services.AddSingleton<GraphBotClient>();

// MediaService is scoped (stateless per request; depends on singleton services).
builder.Services.AddScoped<MediaService>();

var app = builder.Build();

// Eagerly resolve GraphBotClient so certificate/media-platform errors surface
// immediately at startup rather than on the first /join-meeting request.
app.Services.GetRequiredService<GraphBotClient>();

app.MapControllers();

app.Run();
