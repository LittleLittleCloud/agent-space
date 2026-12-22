// `msc desktop <action json>`: mouse, keyboard and screenshots on the X display inside the work container
// (msc set desktop on), through libX11 and XTest. ContainerComputer runs it with docker exec, one action per
// call, and reads one JSON line back. Linux only; nothing here loads on macOS or Windows.
//
// What it covers follows cua's ComputerService (pointer, keyboard, screenshot), for what msc's computer
// method sends: click (left, right, middle; 1–3 times), move, drag, scroll (both axes), type (any Unicode
// text, through spare keycodes as xdotool does), key (names and combinations like "ctrl+shift+t") and
// screenshots as PNG.
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;

namespace AgentSpace.Msc;

public static partial class X11Desktop
{
    private const string X11 = "libX11.so.6";
    private const string Xtst = "libXtst.so.6";

    [LibraryImport(X11)] private static partial nint XOpenDisplay(nint name);
    [LibraryImport(X11)] private static partial int XCloseDisplay(nint display);
    [LibraryImport(X11)] private static partial nint XDefaultRootWindow(nint display);
    [LibraryImport(X11)] private static partial int XDefaultScreen(nint display);
    [LibraryImport(X11)] private static partial int XDisplayWidth(nint display, int screen);
    [LibraryImport(X11)] private static partial int XDisplayHeight(nint display, int screen);
    [LibraryImport(X11)] private static partial int XSync(nint display, int discard);
    [LibraryImport(X11)] private static partial int XDisplayKeycodes(nint display, out int min, out int max);
    [LibraryImport(X11)] private static partial nint XGetKeyboardMapping(nint display, byte first, int count, out int perKeycode);
    [LibraryImport(X11)] private static partial int XChangeKeyboardMapping(nint display, int first, int perKeycode, nuint[] keysyms, int count);
    [LibraryImport(X11)] private static partial int XFree(nint data);
    [LibraryImport(X11, StringMarshalling = StringMarshalling.Utf8)] private static partial nuint XStringToKeysym(string name);
    [LibraryImport(X11)] private static partial nint XGetImage(nint display, nint drawable, int x, int y, uint width, uint height, nuint planes, int format);
    [LibraryImport(X11)] private static partial int XDestroyImage(nint image);
    [LibraryImport(X11)]
    private static partial int XQueryPointer(nint display, nint window, out nint root, out nint child, out int rootX, out int rootY, out int winX, out int winY, out uint mask);

    [LibraryImport(Xtst)] private static partial int XTestFakeMotionEvent(nint display, int screen, int x, int y, nuint delay);
    [LibraryImport(Xtst)] private static partial int XTestFakeButtonEvent(nint display, uint button, int press, nuint delay);
    [LibraryImport(Xtst)] private static partial int XTestFakeKeyEvent(nint display, uint keycode, int press, nuint delay);

    private const int ZPixmap = 2;

    /// <summary>msc desktop '{"action":"click","x":10,"y":20}': prints one JSON line, exit 0; or {"error":…}, exit 1.</summary>
    public static int Run(string[] args)
    {
        JsonObject result;
        var ok = true;
        try
        {
            var json = args.ElementAtOrDefault(1) is { Length: > 0 } arg ? arg : Console.In.ReadToEnd();
            var p = JsonNode.Parse(json) as JsonObject ?? throw new JobError("invalid_input", "Expected a JSON object.");
            using var x = Open();
            result = Do(x, p);
        }
        catch (Exception error)
        {
            ok = false;
            result = new JsonObject { ["error"] = error.Message };
        }
        Console.Out.Write(result.ToJsonString());
        Console.Out.WriteLine();
        return ok ? 0 : 1;
    }

    private sealed class Display(nint handle) : IDisposable
    {
        public nint Handle => handle;
        public nint Root { get; } = XDefaultRootWindow(handle);
        public int Width { get; } = XDisplayWidth(handle, XDefaultScreen(handle));
        public int Height { get; } = XDisplayHeight(handle, XDefaultScreen(handle));
        public void Sync() => XSync(handle, 0);
        public void Dispose() => XCloseDisplay(handle);
    }

    private static Display Open()
    {
        var handle = XOpenDisplay(0);
        if (handle == 0) throw new JobError("computer", $"Can't open the display {Environment.GetEnvironmentVariable("DISPLAY") ?? "(DISPLAY is not set)"}: the desktop isn't running.");
        return new Display(handle);
    }

    private static int Int(JsonObject p, string name) => (int?)p[name] ?? throw new JobError("invalid_input", $"{name} is required.");

    private static JsonObject Do(Display x, JsonObject p)
    {
        switch ((string?)p["action"])
        {
            case "screenshot":
                return Screenshot(x);
            case "screen_size":
                return new JsonObject { ["width"] = x.Width, ["height"] = x.Height };
            case "cursor_position":
            {
                XQueryPointer(x.Handle, x.Root, out _, out _, out var cx, out var cy, out _, out _, out _);
                return new JsonObject { ["x"] = cx, ["y"] = cy };
            }
            case "click":
                Click(x, Int(p, "x"), Int(p, "y"), (string?)p["button"] ?? "left", Math.Clamp((int?)p["count"] ?? 1, 1, 3));
                break;
            case "move":
                Move(x, Int(p, "x"), Int(p, "y"));
                break;
            case "drag":
                Drag(x, Int(p, "x"), Int(p, "y"), Int(p, "toX"), Int(p, "toY"));
                break;
            case "scroll":
                Scroll(x, Int(p, "x"), Int(p, "y"), (int?)p["dx"] ?? 0, (int?)p["dy"] ?? 0);
                break;
            case "type":
                Type(x, (string?)p["text"] ?? throw new JobError("invalid_input", "text is required."));
                break;
            case "key":
                Key(x, (string?)p["keys"] ?? throw new JobError("invalid_input", "keys is required."));
                break;
            default:
                throw new JobError("invalid_input", $"Unknown desktop action \"{(string?)p["action"]}\".");
        }
        x.Sync();
        return new JsonObject { ["ok"] = true };
    }

    // -- Pointer ------------------------------------------------------------------------------------------

    private static void Move(Display x, int px, int py)
    {
        XTestFakeMotionEvent(x.Handle, -1, Math.Clamp(px, 0, x.Width - 1), Math.Clamp(py, 0, x.Height - 1), 0);
        x.Sync();
    }

    private static uint Button(string name) => name switch
    {
        "left" => 1,
        "middle" => 2,
        "right" => 3,
        _ => throw new JobError("invalid_input", $"Unknown button \"{name}\" (left, right or middle)."),
    };

    private static void Press(Display x, uint button)
    {
        XTestFakeButtonEvent(x.Handle, button, 1, 0);
        XTestFakeButtonEvent(x.Handle, button, 0, 0);
        x.Sync();
    }

    private static void Click(Display x, int px, int py, string button, int count)
    {
        var b = Button(button);
        Move(x, px, py);
        for (var i = 0; i < count; i++)
        {
            if (i > 0) Thread.Sleep(40); // well inside any double-click interval
            Press(x, b);
        }
    }

    private static void Drag(Display x, int fromX, int fromY, int toX, int toY)
    {
        Move(x, fromX, fromY);
        XTestFakeButtonEvent(x.Handle, 1, 1, 0);
        x.Sync();
        // In steps, so apps that wait for motion past a threshold see a drag.
        const int steps = 10;
        for (var i = 1; i <= steps; i++)
        {
            Thread.Sleep(15);
            Move(x, fromX + (toX - fromX) * i / steps, fromY + (toY - fromY) * i / steps);
        }
        XTestFakeButtonEvent(x.Handle, 1, 0, 0);
        x.Sync();
    }

    /// <summary>Wheel clicks: X buttons 4/5 scroll up/down, 6/7 left/right; positive dy scrolls down.</summary>
    private static void Scroll(Display x, int px, int py, int dx, int dy)
    {
        Move(x, px, py);
        for (var i = 0; i < Math.Min(Math.Abs(dy), 50); i++) Press(x, dy > 0 ? 5u : 4u);
        for (var i = 0; i < Math.Min(Math.Abs(dx), 50); i++) Press(x, dx > 0 ? 7u : 6u);
    }

    // -- Keyboard -----------------------------------------------------------------------------------------

    /// <summary>The keyboard map: keysyms per keycode, and keycodes that have none (spare, for any character).</summary>
    private sealed class Keymap
    {
        public int Min, Max, Per;
        public nuint[] Syms = [];
        public List<int> Spare = [];

        public static Keymap Read(Display x)
        {
            var map = new Keymap();
            XDisplayKeycodes(x.Handle, out map.Min, out map.Max);
            var count = map.Max - map.Min + 1;
            var data = XGetKeyboardMapping(x.Handle, (byte)map.Min, count, out map.Per);
            map.Syms = new nuint[count * map.Per];
            for (var i = 0; i < map.Syms.Length; i++) map.Syms[i] = (nuint)Marshal.ReadIntPtr(data, i * IntPtr.Size);
            XFree(data);
            for (var code = map.Max; code >= map.Min; code--)
            {
                var empty = true;
                for (var level = 0; level < map.Per; level++) empty &= map.Syms[(code - map.Min) * map.Per + level] == 0;
                if (empty) map.Spare.Add(code);
            }
            return map;
        }

        /// <summary>The keycode that types this keysym, and whether it needs Shift; null when no key has it.</summary>
        public (int Code, bool Shift)? Find(nuint keysym)
        {
            for (var code = Min; code <= Max; code++)
            {
                var at = (code - Min) * Per;
                if (Syms[at] == keysym) return (code, false);
                if (Per > 1 && Syms[at + 1] == keysym) return (code, true);
            }
            return null;
        }
    }

    /// <summary>Keysyms for the names agents use (as in cua and xdotool); anything else is an X keysym name or one character.</summary>
    internal static readonly Dictionary<string, string> KeyNames = new(StringComparer.OrdinalIgnoreCase)
    {
        ["enter"] = "Return", ["return"] = "Return", ["tab"] = "Tab", ["space"] = "space", ["backspace"] = "BackSpace",
        ["delete"] = "Delete", ["del"] = "Delete", ["escape"] = "Escape", ["esc"] = "Escape", ["insert"] = "Insert",
        ["up"] = "Up", ["down"] = "Down", ["left"] = "Left", ["right"] = "Right",
        ["arrowup"] = "Up", ["arrowdown"] = "Down", ["arrowleft"] = "Left", ["arrowright"] = "Right",
        ["home"] = "Home", ["end"] = "End", ["pageup"] = "Prior", ["page_up"] = "Prior", ["pgup"] = "Prior",
        ["pagedown"] = "Next", ["page_down"] = "Next", ["pgdn"] = "Next",
        ["capslock"] = "Caps_Lock", ["caps_lock"] = "Caps_Lock", ["numlock"] = "Num_Lock", ["printscreen"] = "Print", ["print"] = "Print",
        ["menu"] = "Menu", ["pause"] = "Pause",
        ["ctrl"] = "Control_L", ["control"] = "Control_L", ["shift"] = "Shift_L", ["alt"] = "Alt_L", ["option"] = "Alt_L",
        ["cmd"] = "Super_L", ["command"] = "Super_L", ["super"] = "Super_L", ["meta"] = "Super_L", ["win"] = "Super_L", ["windows"] = "Super_L",
        ["plus"] = "plus", ["minus"] = "minus", ["equal"] = "equal", ["comma"] = "comma", ["period"] = "period", ["slash"] = "slash",
        ["backslash"] = "backslash", ["semicolon"] = "semicolon", ["quote"] = "apostrophe", ["backquote"] = "grave",
        ["bracketleft"] = "bracketleft", ["bracketright"] = "bracketright",
    };

    /// <summary>The keysym for one character: Latin-1 is its code point, the rest 0x01000000 + code point.</summary>
    internal static nuint CharKeysym(int codePoint) => codePoint switch
    {
        '\n' or '\r' => 0xff0d, // Return
        '\t' => 0xff09,         // Tab
        < 0x100 => (nuint)codePoint,
        _ => (nuint)(0x01000000 + codePoint),
    };

    /// <summary>The keysym for a key name in key(): a known name, a single character, F1–F24, or an X keysym name.</summary>
    internal static nuint NameKeysym(string name)
    {
        if (KeyNames.TryGetValue(name, out var x)) name = x;
        else if (name.EnumerateRunes().Count() == 1)
        {
            // A letter names its key: "ctrl+A" is ctrl+a.
            var rune = name.EnumerateRunes().First().Value;
            return CharKeysym(rune is >= 'A' and <= 'Z' ? rune + 32 : rune);
        }
        else if (name.Length is 2 or 3 && (name[0] is 'f' or 'F') && int.TryParse(name[1..], out var n) && n is >= 1 and <= 24) name = $"F{n}";
        var keysym = XStringToKeysym(name);
        if (keysym == 0) throw new JobError("invalid_input", $"Unknown key \"{name}\". Use names like enter, tab, escape, backspace, up, pagedown, f5, ctrl, shift, alt, cmd, or one character.");
        return keysym;
    }

    /// <summary>
    /// Keys that no key on the map has go on spare keycodes for the time of one call (as xdotool does), a
    /// different one per character so a client that is still reading the last one isn't confused; the map is
    /// put back at the end.
    /// </summary>
    private sealed class Typist(Display x) : IDisposable
    {
        private readonly Keymap map = Keymap.Read(x);
        private readonly Dictionary<nuint, int> borrowed = [];
        private int nextSpare;

        public (int Code, bool Shift) Code(nuint keysym)
        {
            if (map.Find(keysym) is { } found) return found;
            if (borrowed.TryGetValue(keysym, out var code)) return (code, false);
            if (map.Spare.Count == 0) throw new JobError("computer", "The keyboard map has no spare keycodes to type this character.");
            code = map.Spare[nextSpare++ % map.Spare.Count];
            foreach (var (sym, c) in borrowed.Where(b => b.Value == code).ToList()) borrowed.Remove(sym);
            var syms = new nuint[map.Per];
            syms[0] = keysym;
            if (map.Per > 1) syms[1] = keysym;
            XChangeKeyboardMapping(x.Handle, code, map.Per, syms, 1);
            x.Sync();
            // Clients reload the map on MappingNotify; give them a moment before the key arrives.
            Thread.Sleep(20);
            borrowed[keysym] = code;
            return (code, false);
        }

        public void Tap(nuint keysym)
        {
            var (code, shift) = Code(keysym);
            var shiftCode = shift ? Code(0xffe1).Code : 0; // Shift_L
            if (shift) XTestFakeKeyEvent(x.Handle, (uint)shiftCode, 1, 0);
            XTestFakeKeyEvent(x.Handle, (uint)code, 1, 0);
            XTestFakeKeyEvent(x.Handle, (uint)code, 0, 0);
            if (shift) XTestFakeKeyEvent(x.Handle, (uint)shiftCode, 0, 0);
            x.Sync();
        }

        public void Dispose()
        {
            if (borrowed.Count == 0) return;
            Thread.Sleep(50);
            var empty = new nuint[map.Per];
            foreach (var code in borrowed.Values.Distinct()) XChangeKeyboardMapping(x.Handle, code, map.Per, empty, 1);
            x.Sync();
        }
    }

    private static void Type(Display x, string text)
    {
        using var typist = new Typist(x);
        foreach (var rune in text.Replace("\r\n", "\n").EnumerateRunes())
        {
            typist.Tap(CharKeysym(rune.Value));
            Thread.Sleep(4);
        }
    }

    /// <summary>One key or a combination: modifiers down in order, the last key tapped, modifiers up in reverse.</summary>
    private static void Key(Display x, string keys)
    {
        var parts = keys.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        // "ctrl++" means ctrl and plus.
        if (keys.EndsWith("++", StringComparison.Ordinal)) parts = [.. parts, "plus"];
        if (parts.Length == 0) throw new JobError("invalid_input", "keys is empty.");
        var syms = parts.Select(NameKeysym).ToArray();
        using var typist = new Typist(x);
        var held = new List<uint>();
        try
        {
            foreach (var sym in syms[..^1])
            {
                var code = (uint)typist.Code(sym).Code;
                XTestFakeKeyEvent(x.Handle, code, 1, 0);
                held.Add(code);
            }
            var (last, shift) = typist.Code(syms[^1]);
            // A shifted character in a combination ("ctrl+?") needs Shift too, unless it is held already.
            var addShift = shift && !syms[..^1].Any(s => s is 0xffe1 or 0xffe2);
            var shiftCode = addShift ? (uint)typist.Code(0xffe1).Code : 0;
            if (addShift) XTestFakeKeyEvent(x.Handle, shiftCode, 1, 0);
            XTestFakeKeyEvent(x.Handle, (uint)last, 1, 0);
            XTestFakeKeyEvent(x.Handle, (uint)last, 0, 0);
            if (addShift) XTestFakeKeyEvent(x.Handle, shiftCode, 0, 0);
        }
        finally
        {
            for (var i = held.Count - 1; i >= 0; i--) XTestFakeKeyEvent(x.Handle, held[i], 0, 0);
            x.Sync();
        }
    }

    // -- Screen -------------------------------------------------------------------------------------------

    private static JsonObject Screenshot(Display x)
    {
        var image = XGetImage(x.Handle, x.Root, 0, 0, (uint)x.Width, (uint)x.Height, nuint.MaxValue, ZPixmap);
        if (image == 0) throw new JobError("computer", "Couldn't read the screen (XGetImage failed).");
        try
        {
            // XImage: int width, height, xoffset, format; char *data; int byte_order, bitmap_unit, bitmap_bit_order,
            // bitmap_pad, depth, bytes_per_line, bits_per_pixel; unsigned long red_mask, green_mask, blue_mask.
            var width = Marshal.ReadInt32(image, 0);
            var height = Marshal.ReadInt32(image, 4);
            var data = Marshal.ReadIntPtr(image, 16);
            var byteOrder = Marshal.ReadInt32(image, 24);
            var bytesPerLine = Marshal.ReadInt32(image, 44);
            var bitsPerPixel = Marshal.ReadInt32(image, 48);
            var red = (ulong)Marshal.ReadInt64(image, 56);
            var green = (ulong)Marshal.ReadInt64(image, 64);
            var blue = (ulong)Marshal.ReadInt64(image, 72);
            if (bitsPerPixel != 32 || byteOrder != 0) throw new JobError("computer", $"Unsupported screen format ({bitsPerPixel} bits per pixel, byte order {byteOrder}).");
            var rgb = new byte[width * height * 3];
            var row = new byte[bytesPerLine];
            int Shift(ulong mask) => System.Numerics.BitOperations.TrailingZeroCount(mask);
            int rs = Shift(red), gs = Shift(green), bs = Shift(blue);
            for (var y = 0; y < height; y++)
            {
                Marshal.Copy(data + y * bytesPerLine, row, 0, bytesPerLine);
                for (var px = 0; px < width; px++)
                {
                    var v = BitConverter.ToUInt32(row, px * 4);
                    var o = (y * width + px) * 3;
                    rgb[o] = (byte)(v >> rs);
                    rgb[o + 1] = (byte)(v >> gs);
                    rgb[o + 2] = (byte)(v >> bs);
                }
            }
            var png = Png.Encode(rgb, width, height);
            return new JsonObject { ["image"] = Convert.ToBase64String(png), ["mimeType"] = "image/png", ["width"] = width, ["height"] = height };
        }
        finally
        {
            XDestroyImage(image);
        }
    }
}

/// <summary>A minimal PNG writer (8-bit RGB): each row filtered with whichever of None, Sub and Up compresses best.</summary>
public static class Png
{
    private static readonly uint[] CrcTable = Enumerable.Range(0, 256).Select(n =>
    {
        var c = (uint)n;
        for (var k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xedb88320 ^ (c >> 1) : c >> 1;
        return c;
    }).ToArray();

    private static uint Crc(ReadOnlySpan<byte> type, ReadOnlySpan<byte> data)
    {
        var c = 0xffffffffu;
        foreach (var b in type) c = CrcTable[(c ^ b) & 0xff] ^ (c >> 8);
        foreach (var b in data) c = CrcTable[(c ^ b) & 0xff] ^ (c >> 8);
        return c ^ 0xffffffffu;
    }

    private static void Chunk(Stream output, string type, ReadOnlySpan<byte> data)
    {
        Span<byte> head = stackalloc byte[8];
        System.Buffers.Binary.BinaryPrimitives.WriteInt32BigEndian(head, data.Length);
        var name = System.Text.Encoding.ASCII.GetBytes(type);
        name.CopyTo(head[4..]);
        output.Write(head);
        output.Write(data);
        Span<byte> crc = stackalloc byte[4];
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(crc, Crc(name, data));
        output.Write(crc);
    }

    public static byte[] Encode(byte[] rgb, int width, int height)
    {
        using var output = new MemoryStream();
        output.Write([0x89, (byte)'P', (byte)'N', (byte)'G', 0x0d, 0x0a, 0x1a, 0x0a]);
        var header = new byte[13];
        System.Buffers.Binary.BinaryPrimitives.WriteInt32BigEndian(header, width);
        System.Buffers.Binary.BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(4), height);
        header[8] = 8; // bit depth
        header[9] = 2; // RGB
        Chunk(output, "IHDR", header);

        using var compressed = new MemoryStream();
        using (var z = new ZLibStream(compressed, CompressionLevel.Optimal, leaveOpen: true))
        {
            var stride = width * 3;
            var none = new byte[stride + 1];
            var sub = new byte[stride + 1];
            var up = new byte[stride + 1];
            for (var y = 0; y < height; y++)
            {
                var at = y * stride;
                none[0] = 0; sub[0] = 1; up[0] = 2;
                long sNone = 0, sSub = 0, sUp = 0;
                for (var i = 0; i < stride; i++)
                {
                    var v = rgb[at + i];
                    var left = i >= 3 ? rgb[at + i - 3] : (byte)0;
                    var above = y > 0 ? rgb[at - stride + i] : (byte)0;
                    none[i + 1] = v;
                    sub[i + 1] = (byte)(v - left);
                    up[i + 1] = (byte)(v - above);
                    sNone += (sbyte)none[i + 1] is var a && a < 0 ? -a : a;
                    sSub += (sbyte)sub[i + 1] is var b && b < 0 ? -b : b;
                    sUp += (sbyte)up[i + 1] is var c && c < 0 ? -c : c;
                }
                z.Write(sSub <= sUp && sSub <= sNone ? sub : sUp <= sNone ? up : none);
            }
        }
        Chunk(output, "IDAT", compressed.ToArray());
        Chunk(output, "IEND", []);
        return output.ToArray();
    }
}
