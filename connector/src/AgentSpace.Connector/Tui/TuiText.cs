namespace AgentSpace.Connector.Tui;

public static class TuiText
{
    /// <summary>Shortens text to `max` characters by cutting its middle: paths keep their start and their name.</summary>
    public static string Middle(string text, int max)
    {
        if (text.Length <= max) return text;
        var keep = max - 1;
        return text[..(keep / 2)] + "…" + text[^(keep - keep / 2)..];
    }
}
