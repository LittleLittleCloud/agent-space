// Which processes hold a file open, asked from Windows' Restart Manager (what installers use to say "close this
// program first"). The service holds supervise.lock and run.lock for as long as it runs, so this finds it whatever its
// program file is called by now (msc update renames the running one) and whether or not its pid file is there.
using System.Runtime.InteropServices;
using System.Runtime.Versioning;

namespace AgentSpace.Msc;

[SupportedOSPlatform("windows")]
internal static unsafe partial class LockHolders
{
    private const int MaxHolders = 16;

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        public uint Pid;
        public uint StartLow;
        public uint StartHigh;
        public fixed ushort AppName[256];
        public fixed ushort ServiceShortName[64];
        public uint ApplicationType;
        public uint AppStatus;
        public uint SessionId;
        public int Restartable;
    }

    [LibraryImport("rstrtmgr.dll")]
    private static partial int RmStartSession(uint* session, uint flags, char* key);

    [LibraryImport("rstrtmgr.dll")]
    private static partial int RmRegisterResources(uint session, uint files, char** names, uint applications, void* apps, uint services, void* serviceNames);

    [LibraryImport("rstrtmgr.dll")]
    private static partial int RmGetList(uint session, uint* needed, uint* count, ProcessInfo* found, uint* rebootReasons);

    [LibraryImport("rstrtmgr.dll")]
    private static partial int RmEndSession(uint session);

    /// <summary>The ids of the processes that have the file open; empty when there are none or Windows doesn't say.</summary>
    public static List<int> Of(string path)
    {
        if (!File.Exists(path)) return [];
        uint session;
        var key = stackalloc char[33]; // CCH_RM_SESSION_KEY + 1
        if (RmStartSession(&session, 0, key) != 0) return [];
        try
        {
            fixed (char* name = Path.GetFullPath(path))
            {
                var names = name;
                if (RmRegisterResources(session, 1, &names, 0, null, 0, null) != 0) return [];
            }
            var found = new ProcessInfo[MaxHolders];
            uint needed = 0, count = MaxHolders, reasons = 0;
            fixed (ProcessInfo* list = found)
            {
                if (RmGetList(session, &needed, &count, list, &reasons) != 0) return [];
            }
            return found.Take((int)count).Select(p => (int)p.Pid).ToList();
        }
        finally
        {
            RmEndSession(session);
        }
    }
}
