// Agent Space connector: shares this computer with a machine space.
// Commands run in an execution backend (a hardened Docker container by default) that sees only ~/AgentSpace/<name>.
using AgentSpace.Msc;

Proc.RefreshPath(); // find docker where Docker Desktop put it, and programs installed since logon, from the start
var interactive = !Console.IsInputRedirected && !Console.IsOutputRedirected;
if (args.Length == 0 && interactive) return await AgentSpace.Msc.Tui.TuiHost.Run();
if (args is ["tui"]) return await AgentSpace.Msc.Tui.TuiHost.Run();
return await Cli.Run(args);
