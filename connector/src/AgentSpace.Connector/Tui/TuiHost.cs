using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using RazorConsole.Core;

namespace AgentSpace.Connector.Tui;

/// <summary>The terminal UI: RazorConsole with mouse input (click buttons and tabs, wheel to scroll the log).</summary>
public static class TuiHost
{
    public static async Task<int> Run()
    {
        Log.Quiet();
        var builder = Host.CreateApplicationBuilder();
        builder.Logging.ClearProviders();
        builder.Services.AddSingleton<TuiModel>();
        builder.UseRazorConsole<App>(configure: app =>
        {
            app.Services.Configure<ConsoleAppOptions>(options =>
            {
                options.AutoClearConsole = true;
                options.EnableTerminalResizing = true;
                options.ConsoleLiveDisplayOptions.EnableMouseEvents = true;
                options.ConsoleLiveDisplayOptions.EnableSynchronizedUpdates = true;
            });
        });
        using var host = builder.Build();
        await host.RunAsync();
        return 0;
    }
}
