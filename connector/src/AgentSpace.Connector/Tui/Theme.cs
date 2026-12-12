using Spectre.Console;

namespace AgentSpace.Connector.Tui;

/// <summary>One palette for the whole TUI: flat, quiet surfaces, one accent.</summary>
public static class Theme
{
    public static readonly Color Accent = Color.DeepSkyBlue1;
    public static readonly Color AccentStrong = Color.DeepSkyBlue3;
    public static readonly Color Text = Color.Grey93;
    public static readonly Color Dim = Color.Grey58;
    public static readonly Color Faint = Color.Grey42;
    public static readonly Color Label = Color.Grey50;
    public static readonly Color Rule = Color.Grey23;
    public static readonly Color Surface = Color.Grey15;
    public static readonly Color SurfaceHover = Color.Grey27;
    public static readonly Color Ok = Color.Green3;
    public static readonly Color Warn = Color.Gold1;
    public static readonly Color Error = Color.IndianRed1;

    /// <summary>A thin full-width line: the only separator the UI uses.</summary>
    public static string RuleLine()
    {
        int width;
        try { width = Console.WindowWidth; } catch { width = 100; }
        return new string('─', Math.Clamp(width - 2, 20, 400));
    }
}
