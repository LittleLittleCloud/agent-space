// Agent Space connector: shares this computer with a machine space.
// Commands run in an execution backend (a hardened Docker container by default) that sees only ~/AgentSpace/<name>.
using AgentSpace.Connector;

var interactive = !Console.IsInputRedirected && !Console.IsOutputRedirected;
if (args.Length == 0 && interactive) return await AgentSpace.Connector.Tui.TuiHost.Run();
if (args is ["tui"]) return await AgentSpace.Connector.Tui.TuiHost.Run();
return await Cli.Run(args);
