namespace AgentSpace.Connector.Tests;

/// <summary>
/// Against the real ego lite: opens example.com in the test machine's own Space, reads it, takes a
/// screenshot, evaluates an expression and finishes the Space. Opt-in (needs ego lite installed and
/// onboarded): MSC_REAL_EGO=1 dotnet test.
/// </summary>
[Collection("agent-space home")]
public class RealEgoTests
{
    [Fact]
    public async Task ClicksAndFillsGitHubSearch()
    {
        if (Environment.GetEnvironmentVariable("MSC_REAL_EGO") != "1") return;
        Environment.SetEnvironmentVariable("MSC_EGO_BROWSER", null);
        var browser = new EgoBrowser("msc-real-ego-test-gh", "msc test gh");
        try
        {
            await browser.Open("https://github.com/");

            // The header's search button opens the search dialog; type into it, never submit.
            var clicked = await browser.Click("button[aria-label^='Search or jump to']");
            Console.WriteLine($"click: {clicked.ToJsonString()}");
            await browser.Wait("input[placeholder=\"Search or jump to...\"]", 10_000);

            var filled = await browser.Fill("input[placeholder=\"Search or jump to...\"]", "agent space");
            Console.WriteLine($"fill: {filled.ToJsonString()}");
            var value = await browser.Evaluate("document.querySelector('input[placeholder=\"Search or jump to...\"]').value");
            Assert.Equal("agent space", (string?)value["value"]);
            Assert.StartsWith("https://github.com/", (string?)value["url"]);
        }
        finally
        {
            try { Console.WriteLine($"finish: {(await browser.Finish()).ToJsonString()}"); }
            catch (Exception e) { Console.WriteLine($"finish failed: {e.Message}"); }
        }
    }

    [Fact]
    public async Task OpensReadsAndFinishesExampleCom()
    {
        if (Environment.GetEnvironmentVariable("MSC_REAL_EGO") != "1") return;
        Environment.SetEnvironmentVariable("MSC_EGO_BROWSER", null);
        var browser = new EgoBrowser("msc-real-ego-test", "msc test");
        try
        {
            var checks = await browser.Diagnose();
            Assert.Contains(checks, c => c.Id == "browser" && c.Status == CheckStatus.Ok);

            var opened = await browser.Open("https://example.com/");
            Console.WriteLine($"open: {opened.ToJsonString()}");
            Assert.Contains("example.com", (string?)opened["url"]);

            var snapshot = await browser.Snapshot(false);
            var text = (string?)snapshot["snapshot"] ?? "";
            Console.WriteLine($"snapshot ({text.Length} chars): {(text.Length > 400 ? text[..400] : text)}");
            Assert.Contains("Example Domain", text);

            var value = await browser.Evaluate("document.title");
            Console.WriteLine($"evaluate: {value.ToJsonString()}");
            Assert.Equal("Example Domain", (string?)value["value"]);

            await browser.Wait("p", 10_000); // example.com no longer has an h1

            var shot = await browser.Screenshot();
            Console.WriteLine($"screenshot: {shot.MimeType} {shot.Width}x{shot.Height}, {shot.Base64.Length * 3 / 4 / 1024} KB");
            Assert.Equal("image/png", shot.MimeType);
            Assert.True(shot.Width > 0 && shot.Height > 0);
        }
        finally
        {
            try { Console.WriteLine($"finish: {(await browser.Finish()).ToJsonString()}"); }
            catch (Exception e) { Console.WriteLine($"finish failed: {e.Message}"); }
        }
    }
}
