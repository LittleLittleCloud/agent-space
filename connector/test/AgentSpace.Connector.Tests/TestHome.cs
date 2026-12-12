using System.Runtime.CompilerServices;


namespace AgentSpace.Connector.Tests;

/// <summary>Every test runs against a throwaway ~/.agent-space.</summary>
internal static class TestHome
{
    public static readonly string Dir = Directory.CreateTempSubdirectory("agent-space-").FullName;

    [ModuleInitializer]
    internal static void Init() => Environment.SetEnvironmentVariable("AGENT_SPACE_HOME", Dir);
}
