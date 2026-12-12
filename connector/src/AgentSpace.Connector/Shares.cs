// Shared folders: existing folders on this computer that the work container also sees, at
// /shares/<name>. Chosen only here, on the computer (agent-space-connector share or the TUI), never
// from the server: being at the machine is what decides what it exposes. Read-only unless --write.
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace AgentSpace.Connector;

public static partial class Shares
{
    public const int Max = 20;

    [GeneratedRegex("[^a-z0-9._-]+")]
    private static partial Regex Unsafe();

    [GeneratedRegex("^[-.]+|[-.]+$")]
    private static partial Regex Edges();

    /// <summary>A share's name in the container: lowercase letters, digits, dot, dash, underscore.</summary>
    public static string Name(string value)
    {
        var decomposed = value.Normalize(NormalizationForm.FormKD);
        var ascii = new StringBuilder();
        foreach (var c in decomposed)
        {
            if (CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark) ascii.Append(c);
        }
        var name = Edges().Replace(Unsafe().Replace(ascii.ToString().ToLowerInvariant(), "-"), "");
        return name.Length > 40 ? name[..40] : name;
    }

    private static bool Same(string a, string b) => string.Equals(a, b, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);

    private static bool Inside(string child, string parent)
    {
        var rel = Path.GetRelativePath(parent, child);
        return rel == "." || (!rel.StartsWith("..") && !Path.IsPathRooted(rel));
    }

    /// <summary>Real path when it exists (symlinks resolved, like macOS /var → /private/var), else just absolute.</summary>
    internal static string RealOrResolved(string path)
    {
        var full = Path.GetFullPath(path);
        try
        {
            return Real(full);
        }
        catch
        {
            return full.TrimEnd(Path.DirectorySeparatorChar) is { Length: > 0 } t ? t : full;
        }
    }

    /// <summary>Resolves every symlink along the path; throws when it doesn't exist.</summary>
    private static string Real(string full)
    {
        if (!Path.Exists(full)) throw new FileNotFoundException(full);
        var root = Path.GetPathRoot(full)!;
        var current = root;
        foreach (var part in full[root.Length..].Split(Path.DirectorySeparatorChar, StringSplitOptions.RemoveEmptyEntries))
        {
            current = Path.Combine(current, part);
            var info = new DirectoryInfo(current);
            FileSystemInfo entry = info.Exists ? info : new FileInfo(current);
            if (entry.LinkTarget is not null)
            {
                var target = entry.ResolveLinkTarget(returnFinalTarget: true);
                if (target is not null) current = Real(target.FullName);
            }
        }
        return current;
    }

    /// <summary>Checks a folder before sharing it; returns its real absolute path or throws with the reason.</summary>
    public static string CheckShareable(string input, string? homeDir = null)
    {
        var home = RealOrResolved(homeDir ?? Paths.UserHome);
        var resolved = Path.GetFullPath(input);
        string real;
        try
        {
            real = Real(resolved);
        }
        catch
        {
            throw new UserError($"{resolved} does not exist.");
        }
        if (!Directory.Exists(real)) throw new UserError($"{real} is not a folder.");
        if (Same(real.TrimEnd(Path.DirectorySeparatorChar), Path.GetPathRoot(real)!.TrimEnd(Path.DirectorySeparatorChar)))
            throw new UserError($"Refusing to share a whole drive ({real}). Share a folder inside it.");
        if (Same(real, home)) throw new UserError("Refusing to share your whole home folder. Share a folder inside it.");
        if (Inside(home, real)) throw new UserError($"{real} contains your home folder. Share a folder inside it.");
        string[] secrets = [Paths.Home, Path.Combine(home, ".ssh"), Path.Combine(home, ".aws"), Path.Combine(home, ".config"), Path.Combine(home, ".docker")];
        foreach (var secret in secrets.Select(RealOrResolved))
        {
            if (Inside(real, secret) || Inside(secret, real)) throw new UserError($"{real} holds credentials ({secret}); it can't be shared.");
        }
        return real;
    }

    /// <summary>Returns the new share list with one added (or replaced, when the name exists), and that share.</summary>
    public static (List<Share> Shares, Share Added) Add(IReadOnlyList<Share> shares, string folder, string? name, bool write)
    {
        var real = CheckShareable(folder);
        var finalName = Name(string.IsNullOrWhiteSpace(name) ? Path.GetFileName(real) : name);
        if (finalName.Length == 0) throw new UserError("Give the share a name with --name (letters, digits, dot, dash, underscore).");
        var rest = shares.Where(s => s.Name != finalName).ToList();
        if (rest.Any(s => Same(s.Path, real))) throw new UserError($"{real} is already shared under another name.");
        if (rest.Count >= Max) throw new UserError($"At most {Max} shared folders.");
        var share = new Share { Name = finalName, Path = real, Write = write };
        rest.Add(share);
        rest.Sort((a, b) => string.CompareOrdinal(a.Name, b.Name));
        return (rest, share);
    }

    public static List<Share> Remove(IReadOnlyList<Share> shares, string name)
    {
        if (!shares.Any(s => s.Name == name)) throw new UserError($"No shared folder named {name}.");
        return shares.Where(s => s.Name != name).ToList();
    }

    /// <summary>docker run -v arguments for the shares.</summary>
    public static IEnumerable<string> Mounts(IEnumerable<Share>? shares) =>
        (shares ?? []).SelectMany(s => new[] { "-v", $"{s.Path}:/shares/{s.Name}{(s.Write ? "" : ":ro")}" });
}
